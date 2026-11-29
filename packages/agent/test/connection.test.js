import { test } from "node:test";
import assert from "node:assert/strict";
import { createAgentConnection } from "../src/connection.js";

class FakeSocket {
  static instances = [];
  constructor(url) {
    this.url = url;
    this.sent = [];
    this.closed = false;
    FakeSocket.instances.push(this);
  }
  send(data) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.closed = true;
  }
  open() {
    this.onopen?.();
  }
  message(data) {
    this.onmessage?.({ data });
  }
  drop() {
    this.onclose?.();
  }
}

function timers() {
  const pending = [];
  return {
    setTimeoutImpl: (fn, ms) => {
      pending.push({ fn, ms });
      return pending.length;
    },
    clearTimeoutImpl: () => {},
    pending,
  };
}

test("connects to a ws URL without the token, and says hello with the token", () => {
  FakeSocket.instances = [];
  const t = timers();
  const conn = createAgentConnection({
    url: new URL("https://sipsi.example.invalid"),
    token: "0123456789abcdef0123",
    agentName: "kirkonpi",
    onMessage: () => {},
    WebSocketImpl: FakeSocket,
    ...t,
  });
  conn.start();
  const socket = FakeSocket.instances[0];
  assert.equal(socket.url, "wss://sipsi.example.invalid/api/v1/agent/socket");
  assert.ok(!socket.url.includes("0123456789"));
  socket.open();
  assert.deepEqual(socket.sent[0], { type: "hello", token: "0123456789abcdef0123", agent: "kirkonpi" });
  assert.equal(conn.isOpen(), true);
  conn.stop();
});

test("reconnects after a drop with a delay that grows, and stops when asked", () => {
  FakeSocket.instances = [];
  const t = timers();
  const conn = createAgentConnection({
    url: new URL("http://127.0.0.1:3000"),
    token: "0123456789abcdef0123",
    agentName: "pi-zero",
    onMessage: () => {},
    WebSocketImpl: FakeSocket,
    random: () => 1,
    minDelayMs: 1000,
    maxDelayMs: 8000,
    ...t,
  });
  conn.start();
  FakeSocket.instances[0].open();
  FakeSocket.instances[0].drop();
  assert.equal(t.pending.at(-1).ms, 1000);
  t.pending.at(-1).fn();
  assert.equal(FakeSocket.instances.length, 2);
  FakeSocket.instances[1].drop();
  assert.equal(t.pending.at(-1).ms, 2000);
  t.pending.at(-1).fn();
  FakeSocket.instances[2].drop();
  assert.equal(t.pending.at(-1).ms, 4000);
  t.pending.at(-1).fn();
  conn.stop();
  const count = FakeSocket.instances.length;
  FakeSocket.instances[count - 1].drop();
  assert.equal(FakeSocket.instances.length, count, "no reconnect after stop");
});

test("passes parsed server messages on and drops invalid JSON", async () => {
  FakeSocket.instances = [];
  const got = [];
  const conn = createAgentConnection({
    url: new URL("https://sipsi.example.invalid"),
    token: "0123456789abcdef0123",
    agentName: "a",
    onMessage: (m) => got.push(m),
    WebSocketImpl: FakeSocket,
    ...timers(),
  });
  conn.start();
  const socket = FakeSocket.instances[0];
  socket.open();
  socket.message("not json");
  socket.message(JSON.stringify({ type: "job", jobId: 3 }));
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(got, [{ type: "job", jobId: 3 }]);
  conn.stop();
});
