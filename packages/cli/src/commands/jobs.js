import { table, cell } from "../output.js";
import { UsageError } from "../errors.js";
import { wholeNumber } from "../validate.js";

const STATUSES = ["QUEUED", "PRINTING", "DONE", "FAILED", "CANCELLED"];

/** @type {import("./index.js").Command[]} */
export default [
  {
    path: ["jobs", "list"],
    usage: "jobs list [--status S] [--limit N] [--before CURSOR]",
    summary: "print job log, newest first (admin)",
    options: {
      status: { type: "string" },
      limit: { type: "string" },
      before: { type: "string" },
    },
    run: (client, { opts }) => {
      if (opts.status !== undefined && !STATUSES.includes(opts.status)) {
        throw new UsageError(`--status must be one of ${STATUSES.join(", ")}`);
      }
      const limit = wholeNumber(opts.limit, "limit", { min: 1, max: 200 });
      return client.get("/api/v1/admin/jobs", { status: opts.status, limit, before: opts.before });
    },
    render: (data) => {
      const text = data.items.length
        ? table(
            ["ID", "CREATED", "STATUS", "LEAFLET", "COPIES", "SHEETS"],
            data.items.map((job) => [job.id, job.createdAt, job.status, job.leafletTitle, job.copies, job.sheets]),
          )
        : "no jobs";
      return data.nextBefore ? `${text}\nnext page: --before ${cell(data.nextBefore)}` : text;
    },
  },
  {
    path: ["jobs", "cancel"],
    usage: "jobs cancel <id>",
    summary: "cancel a job that is still queued and has not reached a printer (admin)",
    args: [{ name: "id" }],
    run: (client, { args }) => client.post(`/api/v1/admin/jobs/${encodeURIComponent(args.id)}/cancel`),
    render: (job) => `cancelled ${job.id} (status ${job.status})`,
  },
];
