import health from "./health.js";
import leaflets from "./leaflets.js";
import jobs from "./jobs.js";
import supplies from "./supplies.js";
import devices from "./devices.js";
import vouchers from "./vouchers.js";
import limits from "./limits.js";
import sticker from "./sticker.js";
import generators from "./generators.js";

/**
 * @typedef {object} Command
 * @property {string[]} path                 words that select the command, e.g. ["leaflets", "list"]
 * @property {string} usage                  shown in help, e.g. "leaflets list [--all]"
 * @property {string} summary
 * @property {{ name: string, optional?: boolean }[]} [args]   positional arguments, in order
 * @property {Record<string, { type: "string" | "boolean", multiple?: boolean }>} [options]
 * @property {(client: ReturnType<import("../client.js").createClient>, input: { opts: Record<string, any>, args: Record<string, string | undefined> }) => Promise<unknown>} run
 * @property {(data: any) => string} render  human output (the --json output is the run() result)
 */

/** @type {Command[]} */
export const commands = [...health, ...leaflets, ...jobs, ...supplies, ...devices, ...vouchers, ...limits, ...sticker, ...generators];
