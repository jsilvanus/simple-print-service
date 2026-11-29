/**
 * Outbound WebSocket to the server with reconnect and exponential backoff.
 * The device token is sent in the first message (hello), never in the URL,
 * so it does not reach access logs. The agent never listens on a port.
 *
 * Messages (JSON):
 *   agent -> server  { type: "hello", token, agent }
 *   server -> agent  { type: "job", jobId, pdfUrl, jobName, copies, color, duplex }
 *   agent -> server  { type: "job.status", jobId, status, printerJobId?, error? }
 *   agent -> server  { type: "supplies", printer, markers }
 */

/**
 * @typedef {{ send: (data: string) => void, close: () => void }} Socket
 * @typedef {{
 *   url: URL,
 *   token: string,
 *   agentName: string,
 *   onMessage: (message: any) => void | Promise<void>,
 *   onOpen?: (connection: { send: (message: object) => boolean }) => void,
 *   WebSocketImpl?: new (url: string) => any,
 *   random?: () => number,
 *   setTimeoutImpl?: typeof setTimeout,
 *   clearTimeoutImpl?: typeof clearTimeout,
 *   log?: (message: string) => void,
 *   minDelayMs?: number,
 *   maxDelayMs?: number,
 * }} ConnectionOptions
 */

/**
 * @param {ConnectionOptions} options
 * @returns {{ start: () => void, stop: () => void, send: (message: object) => boolean, isOpen: () => boolean }}
 */
export function createAgentConnection(options) {
  const {
    url,
    token,
    agentName,
    onMessage,
    onOpen,
    WebSocketImpl = globalThis.WebSocket,
    random = Math.random,
    setTimeoutImpl = setTimeout,
    clearTimeoutImpl = clearTimeout,
    log = () => {},
    minDelayMs = 1_000,
    maxDelayMs = 60_000,
  } = options;

  const socketUrl = new URL("/api/v1/agent/socket", url);
  socketUrl.protocol = socketUrl.protocol === "https:" ? "wss:" : "ws:";

  let socket = null;
  let open = false;
  let stopped = true;
  let attempt = 0;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let timer = null;

  function delayFor(n) {
    const ceiling = Math.min(maxDelayMs, minDelayMs * 2 ** n);
    // full jitter: between half and the full ceiling
    return Math.round(ceiling / 2 + random() * (ceiling / 2));
  }

  function scheduleReconnect() {
    if (stopped || timer) return;
    const delay = delayFor(attempt);
    attempt += 1;
    log(`agent: reconnecting in ${Math.round(delay / 1000)} s`);
    timer = setTimeoutImpl(() => {
      timer = null;
      connect();
    }, delay);
  }

  function connect() {
    if (stopped) return;
    let ws;
    try {
      ws = new WebSocketImpl(socketUrl.toString());
    } catch {
      scheduleReconnect();
      return;
    }
    socket = ws;

    ws.onopen = () => {
      open = true;
      attempt = 0;
      rawSend({ type: "hello", token, agent: agentName });
      onOpen?.({ send });
    };
    ws.onmessage = (event) => {
      let message;
      try {
        message = JSON.parse(String(event.data));
      } catch {
        log("agent: dropped a message that is not JSON");
        return;
      }
      Promise.resolve(onMessage(message)).catch(() => log("agent: message handler failed"));
    };
    ws.onclose = () => {
      open = false;
      socket = null;
      scheduleReconnect();
    };
    ws.onerror = () => {
      // onclose follows and schedules the retry
    };
  }

  /** @param {object} message */
  function rawSend(message) {
    if (!socket || !open) return false;
    try {
      socket.send(JSON.stringify(message));
      return true;
    } catch {
      return false;
    }
  }

  /** @param {object} message */
  function send(message) {
    return rawSend(message);
  }

  return {
    start() {
      if (!stopped) return;
      stopped = false;
      connect();
    },
    stop() {
      stopped = true;
      if (timer) clearTimeoutImpl(timer);
      timer = null;
      if (socket) socket.close();
      socket = null;
      open = false;
    },
    send,
    isOpen: () => open,
  };
}
