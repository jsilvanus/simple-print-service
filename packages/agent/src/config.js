import { ippToHttpUrl } from "./ipp/client.js";

export const DEFAULT_MAX_PDF_BYTES = 20 * 1024 * 1024;

/**
 * Reads the agent configuration from the environment and refuses to start on anything unsafe.
 * The printer URL must be ipp:// or ipps://; the server URL must be http(s).
 * @param {Record<string, string | undefined>} env
 * @returns {{ printerUrl: string, serverUrl: URL, deviceToken: string, maxPdfBytes: number, agentName: string }}
 */
export function loadConfig(env) {
  const printerUrl = env.SIPSI_PRINTER_URL ?? "";
  if (!printerUrl) throw new ConfigError("SIPSI_PRINTER_URL is not set");
  try {
    ippToHttpUrl(printerUrl);
  } catch (error) {
    throw new ConfigError(error instanceof Error ? error.message : "SIPSI_PRINTER_URL is not usable");
  }

  const serverRaw = env.SIPSI_SERVER_URL ?? "";
  if (!serverRaw) throw new ConfigError("SIPSI_SERVER_URL is not set");
  let serverUrl;
  try {
    serverUrl = new URL(serverRaw);
  } catch {
    throw new ConfigError("SIPSI_SERVER_URL is not a valid URL");
  }
  if (serverUrl.protocol !== "https:" && serverUrl.protocol !== "http:") {
    throw new ConfigError("SIPSI_SERVER_URL must be http:// or https://");
  }

  const deviceToken = env.SIPSI_DEVICE_TOKEN ?? "";
  if (deviceToken.length < 16) throw new ConfigError("SIPSI_DEVICE_TOKEN is missing or too short");

  const maxPdfBytes = env.SIPSI_MAX_PDF_BYTES ? Number(env.SIPSI_MAX_PDF_BYTES) : DEFAULT_MAX_PDF_BYTES;
  if (!Number.isInteger(maxPdfBytes) || maxPdfBytes <= 0) throw new ConfigError("SIPSI_MAX_PDF_BYTES must be a positive integer");

  return {
    printerUrl,
    serverUrl,
    deviceToken,
    maxPdfBytes,
    agentName: env.SIPSI_AGENT_NAME?.slice(0, 64) || "sipsi-agent",
  };
}

export class ConfigError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = "ConfigError";
  }
}
