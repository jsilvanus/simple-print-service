import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { UsageError } from "../errors.js";
import { keyValue, table, yesNo } from "../output.js";

const SIDES = ["one-sided", "two-sided-long-edge", "two-sided-short-edge"];

/** @param {any} leaflet */
function leafletRow(leaflet) {
  return [leaflet.id, leaflet.title, leaflet.sides, yesNo(leaflet.isActive), yesNo(leaflet.hasPdf), leaflet.position];
}
const LEAFLET_HEADERS = ["ID", "TITLE", "SIDES", "ACTIVE", "PDF", "POSITION"];

/** @param {any} leaflet */
function renderLeaflet(leaflet) {
  return keyValue([
    ["id", leaflet.id],
    ["title", leaflet.title],
    ["description", leaflet.description],
    ["sides", leaflet.sides],
    ["active", yesNo(leaflet.isActive)],
    ["pdf", yesNo(leaflet.hasPdf)],
    ["position", leaflet.position],
  ]);
}

/** @param {string} id */
const leafletPath = (id) => `/api/v1/leaflets/${encodeURIComponent(id)}`;

/** @type {import("./index.js").Command[]} */
export default [
  {
    path: ["leaflets", "list"],
    usage: "leaflets list [--all]",
    summary: "list leaflets (--all includes the inactive ones; needs the bearer token or an admin cookie)",
    options: { all: { type: "boolean" } },
    run: (client, { opts }) => client.get("/api/v1/leaflets", { includeInactive: opts.all ? "true" : undefined }),
    render: (data) => (data.items.length ? table(LEAFLET_HEADERS, data.items.map(leafletRow)) : "no leaflets"),
  },
  {
    path: ["leaflets", "create"],
    usage: "leaflets create --title T [--description D] [--sides S]",
    summary: "create a leaflet (metadata only; upload its PDF with leaflets upload)",
    options: {
      title: { type: "string" },
      description: { type: "string" },
      sides: { type: "string" },
    },
    run: (client, { opts }) => {
      if (!opts.title) throw new UsageError("--title is required");
      const body = { title: opts.title };
      if (opts.description !== undefined) body.description = opts.description;
      if (opts.sides !== undefined) {
        if (!SIDES.includes(opts.sides)) throw new UsageError(`--sides must be one of ${SIDES.join(", ")}`);
        body.sides = opts.sides;
      }
      return client.post("/api/v1/leaflets", body);
    },
    render: renderLeaflet,
  },
  {
    path: ["leaflets", "upload"],
    usage: "leaflets upload <id> <file.pdf>",
    summary: "upload or replace a leaflet's PDF",
    args: [{ name: "id" }, { name: "file" }],
    run: async (client, { args }) => {
      let bytes;
      try {
        bytes = await readFile(args.file);
      } catch {
        throw new UsageError(`cannot read file: ${args.file}`);
      }
      const form = new FormData();
      form.append("file", new Blob([bytes], { type: "application/pdf" }), basename(args.file));
      return client.putForm(`${leafletPath(args.id)}/pdf`, form);
    },
    render: renderLeaflet,
  },
  {
    path: ["leaflets", "order"],
    usage: "leaflets order <id,id,...>",
    summary: "set the display order (listed ids first; the others follow in their current order)",
    args: [{ name: "ids" }],
    run: (client, { args }) => {
      const ids = args.ids
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean);
      if (ids.length === 0) throw new UsageError("give at least one leaflet id, comma separated");
      // Admin route only: the server has no bearer-protected order route.
      return client.put("/api/v1/admin/leaflets/order", { ids });
    },
    render: (data) => table(LEAFLET_HEADERS, data.items.map(leafletRow)),
  },
  {
    path: ["leaflets", "enable"],
    usage: "leaflets enable <id>",
    summary: "make a leaflet active",
    args: [{ name: "id" }],
    run: (client, { args }) => client.patch(leafletPath(args.id), { isActive: true }),
    render: renderLeaflet,
  },
  {
    path: ["leaflets", "disable"],
    usage: "leaflets disable <id>",
    summary: "make a leaflet inactive (hidden from the public list)",
    args: [{ name: "id" }],
    run: (client, { args }) => client.patch(leafletPath(args.id), { isActive: false }),
    render: renderLeaflet,
  },
  {
    path: ["leaflets", "delete"],
    usage: "leaflets delete <id>",
    summary: "delete a leaflet and its PDF (refused while print jobs refer to it)",
    args: [{ name: "id" }],
    // Admin route: it maps "has print jobs" to 409; the public route would answer 500.
    run: async (client, { args }) => {
      await client.delete(`/api/v1/admin/leaflets/${encodeURIComponent(args.id)}`);
      return { deleted: args.id };
    },
    render: (data) => `deleted ${data.deleted}`,
  },
];
