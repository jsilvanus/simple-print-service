import { createServer } from "node:http";

/**
 * A local JSON source for the generator tests (node:http on 127.0.0.1, random port). No network.
 * `respond(req, res, url)` writes the answer; every request is recorded in `requests`.
 * @param {(req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse, url: URL) => void} respond
 */
export async function startFakeSource(respond) {
  const requests = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    requests.push({ path: url.pathname, query: Object.fromEntries(url.searchParams), auth: req.headers.authorization ?? null });
    respond(req, res, url);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    base: `http://127.0.0.1:${port}`,
    requests,
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

/** Writes a JSON answer with the given status. */
export function sendJson(res, body, status = 200) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}
