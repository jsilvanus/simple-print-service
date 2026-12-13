import { table, yesNo } from "../output.js";

/** @type {import("./index.js").Command[]} */
export default [
  {
    path: ["supplies"],
    usage: "supplies",
    summary: "printer state and supplies per device (admin)",
    run: (client) => client.get("/api/v1/admin/supplies"),
    render: (data) =>
      data.items.length
        ? table(
            ["DEVICE", "ONLINE", "PRINTER", "LOW", "MARKERS", "SUPPLIES AT"],
            data.items.map((device) => [
              device.name,
              yesNo(device.online),
              device.printer?.state ?? null,
              device.low.join(", ") || null,
              device.markers.map((marker) => `${marker.name} ${marker.level ?? "?"}%`).join(", ") || null,
              device.suppliesAt,
            ]),
          )
        : "no devices",
  },
];
