import { createIppClient } from "./ipp/client.js";
import { createAgentConnection } from "./connection.js";
import { createJobRunner } from "./job-runner.js";
import { loadConfig, ConfigError } from "./config.js";
import { suppliesMessage } from "./supplies.js";

const SUPPLIES_EVERY_MS = 5 * 60_000;

/**
 * Starts the agent: one outbound connection to the server, jobs printed through
 * the IPP printer, supplies reported every few minutes. Returns a stop function.
 * @param {Record<string, string | undefined>} env
 * @param {{ log?: (message: string) => void }} [options]
 */
export function startAgent(env, { log = (m) => console.log(m) } = {}) {
  const config = loadConfig(env);
  const ipp = createIppClient({ printerUrl: config.printerUrl, userName: config.agentName });

  /** @type {ReturnType<typeof createAgentConnection> | null} */
  let connection = null;
  const runner = createJobRunner({
    ipp,
    serverUrl: config.serverUrl,
    maxPdfBytes: config.maxPdfBytes,
    report: (message) => connection?.send(message),
    log,
  });

  async function reportSupplies() {
    if (!connection?.isOpen()) return;
    try {
      connection.send(suppliesMessage(await ipp.getPrinterAttributes()));
    } catch {
      log("agent: printer did not answer for supplies");
    }
  }

  connection = createAgentConnection({
    url: config.serverUrl,
    token: config.deviceToken,
    agentName: config.agentName,
    log,
    onMessage: (message) => runner.handle(message),
    onOpen: () => {
      void reportSupplies();
    },
  });

  const timer = setInterval(() => void reportSupplies(), SUPPLIES_EVERY_MS);
  connection.start();
  log("agent: started");

  return () => {
    clearInterval(timer);
    connection?.stop();
  };
}

// Run directly: `node src/index.js` with the environment set.
if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    startAgent(process.env);
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(`agent: ${error.message}`);
      process.exit(2);
    }
    throw error;
  }
}
