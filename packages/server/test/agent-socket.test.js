import { test } from "node:test";
import assert from "node:assert/strict";
import { makeTestApp, multipartFile, fakePdf } from "./helpers.js";

const SECRET = "s".repeat(40);

/** Starts the app on a random local port and returns helpers for the socket. */
async function start() {
  const { app } = await makeTestApp({ linkSecret: SECRET });
  await app.listen({ port: 0, host: "127.0.0.1" });
  const { port } = app.server.address();
  const base = `ws://127.0.0.1:${port}/api/v1/agent/socket`;

  const created = await app.inject({ method: "POST", url: "/api/v1/leaflets", payload: { title: "Kirkkokahvi" } });
  const leafletId = created.json().id;
  const upload = multipartFile("file", fakePdf(200));
  await app.inject({ method: "PUT", url: `/api/v1/leaflets/${leafletId}/pdf`, ...upload });

  return { app, base, leafletId, close: () => app.close() };
}

/** Opens a socket and collects its messages. */
function connect(url) {
  const ws = new WebSocket(url);
  const messages = [];
  const waiters = [];
  ws.onmessage = (e) => {
    const msg = JSON.parse(String(e.data));
    messages.push(msg);
    for (const w of waiters.splice(0)) w();
  };
  const opened = new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  const closed = new Promise((resolve) => (ws.onclose = resolve));
  async function next(predicate, timeoutMs = 3000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const found = messages.find(predicate);
      if (found) return found;
      if (Date.now() > deadline) throw new Error("timed out waiting for a message");
      await new Promise((r) => {
        waiters.push(r);
        setTimeout(r, 50);
      });
    }
  }
  return { ws, opened, closed, messages, next };
}

test("a device with a valid token gets the queued job and reports it", async () => {
  const env = await start();
  try {
    const { token } = await env.app.sipsi.devices.create("kirkonpi");
    const job = await env.app.sipsi.jobs.create("phone:test", { leafletId: env.leafletId, copies: 2 });

    const agent = connect(env.base);
    await agent.opened;
    agent.ws.send(JSON.stringify({ type: "hello", token, agent: "kirkonpi" }));
    const order = await agent.next((m) => m.type === "job");
    assert.equal(order.jobId, job.id);
    assert.equal(order.copies, 2);
    assert.match(order.pdfUrl, /^\/api\/v1\/signed\/leaflets\/.+\?exp=\d+&sig=[0-9a-f]{64}$/);

    const pdf = await env.app.inject({ method: "GET", url: order.pdfUrl });
    assert.equal(pdf.statusCode, 200);

    agent.ws.send(JSON.stringify({ type: "job.status", jobId: job.id, status: "printing", printerJobId: 9 }));
    agent.ws.send(JSON.stringify({ type: "job.status", jobId: job.id, status: "done", printerJobId: 9 }));
    await new Promise((r) => setTimeout(r, 100));
    assert.equal((await env.app.sipsi.jobs.getForScope(job.id, "phone:test")).status, "DONE");
    agent.ws.close();
  } finally {
    await env.close();
  }
});

test("a wrong token is refused with close code 4401", async () => {
  const env = await start();
  try {
    const agent = connect(env.base);
    await agent.opened;
    agent.ws.send(JSON.stringify({ type: "hello", token: "not-a-real-token-value" }));
    const closed = await agent.closed;
    assert.equal(closed.code, 4401);
  } finally {
    await env.close();
  }
});

test("messages before hello are refused", async () => {
  const env = await start();
  try {
    const agent = connect(env.base);
    await agent.opened;
    agent.ws.send(JSON.stringify({ type: "job.status", jobId: "x", status: "done" }));
    assert.equal((await agent.closed).code, 4400);
  } finally {
    await env.close();
  }
});

test("a job reported by a device it was not sent to is ignored", async () => {
  const env = await start();
  try {
    const owner = await env.app.sipsi.devices.create("a");
    const other = await env.app.sipsi.devices.create("b");
    const job = await env.app.sipsi.jobs.create("phone:test", { leafletId: env.leafletId });

    const holder = connect(env.base);
    await holder.opened;
    holder.ws.send(JSON.stringify({ type: "hello", token: owner.token }));
    await holder.next((m) => m.type === "job");

    const intruder = connect(env.base);
    await intruder.opened;
    intruder.ws.send(JSON.stringify({ type: "hello", token: other.token }));
    await new Promise((r) => setTimeout(r, 50));
    intruder.ws.send(JSON.stringify({ type: "job.status", jobId: job.id, status: "done" }));
    await new Promise((r) => setTimeout(r, 100));
    assert.notEqual((await env.app.sipsi.jobs.getForScope(job.id, "phone:test")).status, "DONE");
    intruder.ws.close();
    holder.ws.close();
  } finally {
    await env.close();
  }
});

test("a job in flight returns to the queue when its device disconnects", async () => {
  const env = await start();
  try {
    const { token } = await env.app.sipsi.devices.create("kirkonpi");
    const job = await env.app.sipsi.jobs.create("phone:test", { leafletId: env.leafletId });

    const first = connect(env.base);
    await first.opened;
    first.ws.send(JSON.stringify({ type: "hello", token }));
    await first.next((m) => m.type === "job");
    first.ws.close();
    await first.closed;
    await new Promise((r) => setTimeout(r, 50));

    const second = connect(env.base);
    await second.opened;
    second.ws.send(JSON.stringify({ type: "hello", token }));
    const again = await second.next((m) => m.type === "job");
    assert.equal(again.jobId, job.id);
    second.ws.close();
  } finally {
    await env.close();
  }
});

test("supplies are stored on the device, and a revoked token cannot connect", async () => {
  const env = await start();
  try {
    const { device, token } = await env.app.sipsi.devices.create("kirkonpi");
    const agent = connect(env.base);
    await agent.opened;
    agent.ws.send(JSON.stringify({ type: "hello", token }));
    agent.ws.send(
      JSON.stringify({ type: "supplies", printer: { state: "idle" }, markers: [{ name: "Black", level: 62 }] }),
    );
    // The report is stored asynchronously after it arrives: poll for it (up to 3 s).
    let stored;
    for (let i = 0; i < 60 && !stored?.supplies; i += 1) {
      await new Promise((r) => setTimeout(r, 50));
      stored = (await env.app.sipsi.devices.list()).find((d) => d.id === device.id);
    }
    assert.equal(stored.supplies.markers[0].level, 62);
    agent.ws.close();

    await env.app.sipsi.devices.revoke(device.id);
    const again = connect(env.base);
    await again.opened;
    again.ws.send(JSON.stringify({ type: "hello", token }));
    assert.equal((await again.closed).code, 4401);
  } finally {
    await env.close();
  }
});
