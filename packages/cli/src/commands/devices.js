import { keyValue, table, cell } from "../output.js";

/** @type {import("./index.js").Command[]} */
export default [
  {
    path: ["devices", "list"],
    usage: "devices list",
    summary: "print agent devices (admin)",
    run: (client) => client.get("/api/v1/admin/devices"),
    render: (data) =>
      data.items.length
        ? table(
            ["ID", "NAME", "STATUS", "LAST SEEN", "CREATED"],
            data.items.map((device) => [
              device.id,
              device.name,
              device.revokedAt ? "revoked" : "active",
              device.lastSeenAt,
              device.createdAt,
            ]),
          )
        : "no devices",
  },
  {
    path: ["devices", "create"],
    usage: "devices create <name>",
    summary: "create a device token; the token is shown once, save it at once",
    args: [{ name: "name" }],
    run: (client, { args }) => client.post("/api/v1/admin/devices", { name: args.name }),
    render: (data) =>
      keyValue([
        ["id", data.device.id],
        ["name", data.device.name],
        ["token", data.token],
      ]) + "\nThe token is shown once and cannot be shown again. Only its hash is stored.",
  },
  {
    path: ["devices", "revoke"],
    usage: "devices revoke <id>",
    summary: "revoke a device token; the agent can no longer connect",
    args: [{ name: "id" }],
    run: (client, { args }) => client.post(`/api/v1/admin/devices/${encodeURIComponent(args.id)}/revoke`),
    render: (device) => `revoked ${device.name} (${cell(device.id)})`,
  },
];
