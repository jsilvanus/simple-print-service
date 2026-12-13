import { keyValue, table } from "../output.js";
import { wholeNumber } from "../validate.js";

/** @param {any} voucher */
function voucherRow(voucher) {
  return [voucher.id, voucher.state, voucher.sheetsUsed, voucher.sheetsLeft, voucher.sheetsTotal, voucher.expiresAt, voucher.purpose];
}
const VOUCHER_HEADERS = ["ID", "STATE", "USED", "LEFT", "TOTAL", "EXPIRES", "PURPOSE"];

/** @type {import("./index.js").Command[]} */
export default [
  {
    path: ["vouchers", "list"],
    usage: "vouchers list",
    summary: "list print vouchers with used, left and state (admin; never the PIN)",
    run: (client) => client.get("/api/v1/admin/vouchers"),
    render: (data) => (data.items.length ? table(VOUCHER_HEADERS, data.items.map(voucherRow)) : "no vouchers"),
  },
  {
    path: ["vouchers", "issue"],
    usage: "vouchers issue [--sheets N] [--days N] [--purpose TEXT]",
    summary: "issue a voucher; the code and PIN are shown once",
    options: {
      sheets: { type: "string" },
      days: { type: "string" },
      purpose: { type: "string" },
    },
    run: (client, { opts }) => {
      const body = {};
      const sheets = wholeNumber(opts.sheets, "sheets", { min: 1, max: 500 });
      const days = wholeNumber(opts.days, "days", { min: 1, max: 365 });
      if (sheets !== undefined) body.sheets = sheets;
      if (days !== undefined) body.expiresInDays = days;
      if (opts.purpose !== undefined) body.purpose = opts.purpose;
      return client.post("/api/v1/admin/vouchers", body);
    },
    render: (data) =>
      keyValue([
        ["id", data.voucher.id],
        ["code", data.code],
        ["pin", data.pin],
        ["sheets", data.voucher.sheetsTotal],
        ["expires", data.voucher.expiresAt],
      ]) + "\nThe code and PIN are shown once and cannot be shown again.",
  },
  {
    path: ["vouchers", "revoke"],
    usage: "vouchers revoke <id>",
    summary: "revoke a voucher; its code and token stop working",
    args: [{ name: "id" }],
    run: (client, { args }) => client.post(`/api/v1/admin/vouchers/${encodeURIComponent(args.id)}/revoke`),
    render: (voucher) => `revoked voucher ${voucher.id} (state: ${voucher.state})`,
  },
  {
    path: ["vouchers", "audit"],
    usage: "vouchers audit [id]",
    summary: "voucher audit log, newest first (optionally for one voucher)",
    args: [{ name: "id", optional: true }],
    run: (client, { args }) => client.get("/api/v1/admin/vouchers/audit", { voucherId: args.id }),
    render: (data) =>
      data.items.length
        ? table(
            ["AT", "EVENT", "VOUCHER", "SHEETS", "REASON"],
            data.items.map((entry) => [entry.at, entry.event, entry.voucherId, entry.sheets, entry.reason]),
          )
        : "no audit entries",
  },
];
