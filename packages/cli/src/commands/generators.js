import { table, yesNo, cell } from "../output.js";

/** @type {import("./index.js").Command[]} */
export default [
  {
    path: ["generators", "list"],
    usage: "generators list",
    summary: "generators: enabled, the leaflet they feed, last run and last error (admin)",
    run: (client) => client.get("/api/v1/admin/generators"),
    render: (data) =>
      data.items.length
        ? table(
            ["ID", "ENABLED", "SOURCE", "LEAFLET", "LAST RUN", "LAST ERROR"],
            data.items.map((generator) => [
              generator.id,
              yesNo(generator.enabled),
              yesNo(generator.sourceConfigured),
              generator.leafletId,
              generator.lastRunAt,
              generator.lastError,
            ]),
          )
        : "no generators",
  },
  {
    path: ["generators", "run"],
    usage: "generators run <id>",
    summary: "run a generator now and refresh its leaflet (admin)",
    args: [{ name: "id" }],
    run: (client, { args }) => client.post(`/api/v1/admin/generators/${encodeURIComponent(args.id)}/run`),
    render: (generator) =>
      `ran ${generator.id}: last run ${cell(generator.lastRunAt)}${generator.lastError ? `, error: ${generator.lastError}` : ""}`,
  },
];
