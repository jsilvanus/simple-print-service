import { keyValue } from "../output.js";

/** @param {any} sticker */
function renderSticker(sticker) {
  return keyValue([["sticker url", sticker.url]]);
}

/** @type {import("./index.js").Command[]} */
export default [
  {
    path: ["sticker", "show"],
    usage: "sticker show",
    summary: "show the sticker URL (admin)",
    run: (client) => client.get("/api/v1/admin/sticker"),
    render: renderSticker,
  },
  {
    path: ["sticker", "rotate"],
    usage: "sticker rotate",
    summary: "replace the sticker token: the old sticker URL stops working and phone sessions end (admin)",
    run: (client) => client.post("/api/v1/admin/sticker/rotate"),
    render: (sticker) => `${renderSticker(sticker)}\nThe old sticker URL now answers 404.`,
  },
];
