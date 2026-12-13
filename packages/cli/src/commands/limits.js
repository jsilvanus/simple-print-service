import { UsageError } from "../errors.js";
import { keyValue } from "../output.js";
import { wholeNumber } from "../validate.js";

/** @param {any} limits */
function renderLimits(limits) {
  return keyValue([
    ["phone per hour", limits.phonePerHour],
    ["device per hour", limits.devicePerHour],
    ["global per hour", limits.globalPerHour],
  ]);
}

const RANGE = { min: 0, max: 10000 };

/** @type {import("./index.js").Command[]} */
export default [
  {
    path: ["limits", "get"],
    usage: "limits get",
    summary: "hourly sheet limits (admin)",
    run: (client) => client.get("/api/v1/admin/limits"),
    render: renderLimits,
  },
  {
    path: ["limits", "set"],
    usage: "limits set [--phone N] [--device N] [--global N]",
    summary: "change one or more hourly sheet limits (admin)",
    options: {
      phone: { type: "string" },
      device: { type: "string" },
      global: { type: "string" },
    },
    run: (client, { opts }) => {
      const body = {};
      const phone = wholeNumber(opts.phone, "phone", RANGE);
      const device = wholeNumber(opts.device, "device", RANGE);
      const global = wholeNumber(opts.global, "global", RANGE);
      if (phone !== undefined) body.phonePerHour = phone;
      if (device !== undefined) body.devicePerHour = device;
      if (global !== undefined) body.globalPerHour = global;
      if (Object.keys(body).length === 0) throw new UsageError("give at least one of --phone, --device, --global");
      return client.put("/api/v1/admin/limits", body);
    },
    render: renderLimits,
  },
];
