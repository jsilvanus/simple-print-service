import { signLeafletLink } from "./signing.js";

/**
 * Server side of the agent socket (see docs/AGENT.md for the messages).
 *
 * A device connects, says hello with its token, and then gets QUEUED jobs one at a time.
 * A job is only sent to a device once; if the device disconnects before it reports
 * "printing", the job goes back to the queue. The device may only change jobs that were
 * sent to it.
 *
 * @param {object} deps
 * @param {{ nextQueued: (exclude: Set<string>) => Promise<Array<{ id: string, leafletId: string, copies: number, color: boolean }>>, setStatus: (id: string, status: string, error?: string | null) => Promise<unknown> }} deps.jobs
 * @param {{ verify: (token: string) => Promise<{ id: string } | null>, touch: (id: string) => Promise<void>, saveSupplies: (id: string, report: object) => Promise<boolean> }} deps.devices
 * @param {string | null} deps.linkSecret signed PDF links; without it no job can be sent
 * @param {number} [deps.linkTtlSeconds]
 * @param {() => number} [deps.now] Unix milliseconds
 * @param {(message: string) => void} [deps.log]
 * @param {number} [deps.helloTimeoutMs]
 */
export function createAgentHub({
  jobs,
  devices,
  linkSecret,
  linkTtlSeconds = 600,
  now = Date.now,
  log = () => {},
  helloTimeoutMs = 10_000,
}) {
  /** @type {Set<{ device: { id: string }, socket: any, inFlight: Set<string> }>} */
  const connections = new Set();
  /** job id -> connection it was sent to */
  const sent = new Map();
  // Dispatch reads the queue and marks jobs as sent. Runs are chained so that two runs never pick the same job.
  let dispatching = Promise.resolve();

  /** Starts a dispatch run; the returned promise settles when that run is done. Never rejects. */
  function dispatch() {
    dispatching = dispatching.then(dispatchOnce).catch((error) => log(`agent: dispatch failed: ${error.message}`));
    return dispatching;
  }

  async function dispatchOnce() {
    if (!linkSecret) return;
    for (const conn of connections) {
      if (conn.inFlight.size > 0) continue;
      const [next] = await jobs.nextQueued(new Set(sent.keys()));
      if (!next) return;
      const expires = Math.floor(now() / 1000) + linkTtlSeconds;
      const sig = signLeafletLink(linkSecret, next.leafletId, expires);
      sendTo(conn, {
        type: "job",
        jobId: next.id,
        pdfUrl: `/api/v1/signed/leaflets/${next.leafletId}?exp=${expires}&sig=${sig}`,
        copies: next.copies,
        color: next.color,
        duplex: Boolean(next.sides && next.sides !== "one-sided"),
        sides: next.sides || "one-sided",
      });
      conn.inFlight.add(next.id);
      sent.set(next.id, conn);
    }
  }

  /** @param {{ socket: any }} conn @param {object} message */
  function sendTo(conn, message) {
    try {
      conn.socket.send(JSON.stringify(message));
    } catch {
      // the close handler releases the job
    }
  }

  /** @param {any} conn @param {any} msg */
  async function onAgentMessage(conn, msg) {
    if (msg?.type === "supplies") {
      await devices.saveSupplies(conn.device.id, { printer: msg.printer ?? null, markers: msg.markers ?? [] });
      return;
    }
    if (msg?.type !== "job.status") return;
    const jobId = msg.jobId;
    if (typeof jobId !== "string" || !conn.inFlight.has(jobId)) {
      log("agent: status for a job that was not sent to this device, ignored");
      return;
    }
    if (msg.status === "printing") {
      await jobs.setStatus(jobId, "PRINTING");
    } else if (msg.status === "done" || msg.status === "failed") {
      // The status is stored before the job leaves `sent`, so that it is never queued again as QUEUED.
      await jobs.setStatus(jobId, msg.status === "done" ? "DONE" : "FAILED", msg.status === "failed" ? String(msg.error ?? "failed").slice(0, 200) : null);
      conn.inFlight.delete(jobId);
      sent.delete(jobId);
      await dispatch();
    }
  }

  /**
   * Handles one accepted WebSocket connection.
   * @param {any} socket
   */
  function handle(socket) {
    /** @type {{ device: { id: string }, socket: any, inFlight: Set<string> } | null} */
    let conn = null;
    let helloPending = false;
    /** Messages that arrive while the hello is being verified; replayed in order once it succeeds. */
    const early = [];
    let closed = false;
    const timer = setTimeout(() => {
      if (!conn) socket.close(4408, "hello expected");
    }, helloTimeoutMs);

    /** @param {any} msg */
    async function onHello(msg) {
      helloPending = true;
      const device = await devices.verify(msg.token);
      helloPending = false;
      if (closed) return;
      if (!device) return socket.close(4401, "unknown device");
      clearTimeout(timer);
      conn = { device, socket, inFlight: new Set() };
      connections.add(conn);
      for (const msg of early.splice(0)) {
        onAgentMessage(conn, msg).catch((error) => log(`agent: message failed: ${error.message}`));
      }
      await devices.touch(device.id);
      log(`agent: device ${device.id} connected`);
      await dispatch();
    }

    socket.on("message", (data) => {
      let msg;
      try {
        msg = JSON.parse(String(data));
      } catch {
        return;
      }
      if (!conn) {
        if (helloPending) {
          early.push(msg);
          return;
        }
        if (msg?.type !== "hello") return socket.close(4400, "hello first");
        onHello(msg).catch((error) => log(`agent: hello failed: ${error.message}`));
        return;
      }
      onAgentMessage(conn, msg).catch((error) => log(`agent: message failed: ${error.message}`));
    });

    socket.on("close", () => {
      closed = true;
      clearTimeout(timer);
      if (!conn) return;
      connections.delete(conn);
      for (const jobId of conn.inFlight) sent.delete(jobId);
      conn.inFlight.clear();
      dispatch();
    });
  }

  return {
    handle,
    dispatch,
    connectedCount: () => connections.size,
    /** True while a job has been handed to an agent and not yet finished or released. */
    isSent: (jobId) => sent.has(jobId),
    /** True while the device has an open, authenticated socket. */
    isConnected: (deviceId) => [...connections].some((conn) => conn.device.id === deviceId),
  };
}
