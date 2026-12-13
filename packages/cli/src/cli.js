import { parseArgs } from "node:util";
import { createClient, readConfig } from "./client.js";
import { ApiError, ConfigError, UsageError } from "./errors.js";
import { commands } from "./commands/index.js";

/**
 * Argument parsing and dispatch. main() never calls process.exit: it returns the exit code,
 * so tests can drive it. The bin script (src/bin.js) sets process.exitCode from it.
 *
 * Exit codes: 0 success, 1 the server or the network failed, 2 bad usage or configuration.
 */

export const EXIT_OK = 0;
export const EXIT_FAILURE = 1;
export const EXIT_USAGE = 2;

/**
 * Finds the command whose path (one or two words) is the start of argv.
 * @param {string[]} argv
 */
export function findCommand(argv) {
  let best = null;
  for (const command of commands) {
    const matches = command.path.every((word, index) => argv[index] === word);
    if (matches && (!best || command.path.length > best.path.length)) best = command;
  }
  return best;
}

/**
 * Parses the options and positional arguments of one command. `--json` is accepted by every command.
 * @param {import("./commands/index.js").Command} command
 * @param {string[]} argv the whole argv (the command's path words are skipped)
 * @returns {{ opts: Record<string, any>, args: Record<string, string | undefined> }}
 */
export function parseCommandArgs(command, argv) {
  const options = { json: { type: "boolean" }, ...(command.options ?? {}) };
  let parsed;
  try {
    parsed = parseArgs({
      args: argv.slice(command.path.length),
      options,
      allowPositionals: true,
      strict: true,
    });
  } catch (error) {
    throw new UsageError(error.message);
  }
  const specs = command.args ?? [];
  const required = specs.filter((spec) => !spec.optional).length;
  if (parsed.positionals.length < required) {
    const missing = specs[parsed.positionals.length];
    throw new UsageError(`missing argument <${missing.name}>`);
  }
  if (parsed.positionals.length > specs.length) {
    throw new UsageError(`unexpected argument: ${parsed.positionals[specs.length]}`);
  }
  /** @type {Record<string, string | undefined>} */
  const args = {};
  specs.forEach((spec, index) => {
    args[spec.name] = parsed.positionals[index];
  });
  return { opts: parsed.values, args };
}

/** The usage text, built from the command table. */
function usageText() {
  const width = Math.max(...commands.map((command) => command.usage.length));
  const lines = commands.map((command) => `  sipsi ${command.usage.padEnd(width)}  ${command.summary}`);
  return [
    "sipsi: command line client for the SiPSi API",
    "",
    "Usage: sipsi <command> [options]   (every command accepts --json)",
    "",
    "Environment:",
    "  SIPSI_URL     base URL of the SiPSi server, for example https://sipsi.example (required)",
    "  SIPSI_TOKEN   Tunnus bearer token; sent to the leaflet routes",
    "  SIPSI_COOKIE  admin session cookie (name=value); sent to the other admin routes",
    "",
    "Commands:",
    ...lines,
    "",
  ].join("\n");
}

/** @param {string} text */
function oneLine(text) {
  return String(text).replace(/\s+/g, " ").trim();
}

/**
 * Runs the CLI.
 * @param {string[]} argv         process.argv without node and the script
 * @param {object} [io]
 * @param {Record<string, string | undefined>} [io.env]
 * @param {{ write: (text: string) => unknown }} [io.stdout]
 * @param {{ write: (text: string) => unknown }} [io.stderr]
 * @param {typeof fetch} [io.fetchImpl]
 * @returns {Promise<number>} the exit code
 */
export async function main(argv, { env = process.env, stdout = process.stdout, stderr = process.stderr, fetchImpl } = {}) {
  const json = argv.includes("--json");
  if (argv.length === 0 || argv[0] === "help" || argv[0] === "--help" || argv[0] === "-h") {
    stdout.write(usageText());
    return EXIT_OK;
  }
  try {
    const command = findCommand(argv);
    if (!command) throw new UsageError(`unknown command: ${argv.slice(0, 2).filter((word) => !word.startsWith("-")).join(" ")}`);
    if (argv.includes("--help") || argv.includes("-h")) {
      stdout.write(`sipsi ${command.usage}\n  ${command.summary}\n`);
      return EXIT_OK;
    }
    const input = parseCommandArgs(command, argv);
    const config = readConfig(env);
    const client = createClient({ ...config, fetchImpl: fetchImpl ?? globalThis.fetch });
    const data = await command.run(client, input);
    if (input.opts.json) {
      stdout.write(`${JSON.stringify(data ?? null, null, 2)}\n`);
    } else {
      const text = command.render(data);
      stdout.write(text.endsWith("\n") ? text : `${text}\n`);
    }
    return EXIT_OK;
  } catch (error) {
    const message = oneLine(error?.message ?? error);
    const usage = error instanceof UsageError || error instanceof ConfigError;
    const status = error instanceof ApiError ? error.status : null;
    const code = usage ? EXIT_USAGE : EXIT_FAILURE;
    const label = status === null ? "" : `${status} `;
    stderr.write(`sipsi: ${label}${message}\n`);
    if (json) stdout.write(`${JSON.stringify({ error: message, status })}\n`);
    return code;
  }
}
