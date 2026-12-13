import { keyValue } from "../output.js";

/** @type {import("./index.js").Command[]} */
export default [
  {
    path: ["health"],
    usage: "health",
    summary: "check that the SiPSi service is up",
    run: (client) => client.get("/api/v1/health"),
    render: (data) => keyValue([["status", data?.status ?? "unknown"]]),
  },
];
