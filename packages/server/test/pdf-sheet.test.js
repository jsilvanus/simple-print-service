import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { cleanText, layoutSheet, renderSheet, sheetPageCount, SheetError, validateSheet, wrapText } from "../src/generators/pdf-sheet.js";

async function fontsFor(doc) {
  return {
    regular: await doc.embedFont(StandardFonts.Helvetica),
    bold: await doc.embedFont(StandardFonts.HelveticaBold),
    oblique: await doc.embedFont(StandardFonts.HelveticaOblique),
  };
}

function longSection(count) {
  return { title: "Pitkä", sections: [{ heading: "Rivit", lines: Array.from({ length: count }, (_, i) => `Rivi numero ${i + 1}`) }] };
}

test("wrapText breaks by measured width and splits words that are too long", () => {
  const width = (s) => s.length;
  assert.deepEqual(wrapText("yksi kaksi kolme neljä", width, 10), ["yksi kaksi", "kolme", "neljä"]);
  assert.deepEqual(wrapText("abcdefghijkl", width, 5), ["abcde", "fghij", "kl"]);
  assert.deepEqual(wrapText("", width, 5), [""]);
  for (const line of wrapText("a b c d e f g h i j k l m n o p", width, 7)) assert.ok(line.length <= 7, line);
});

test("Finnish letters and common punctuation are kept; other characters become ?", async () => {
  const doc = await PDFDocument.create();
  const fonts = await fontsFor(doc);
  const canEncode = (ch) => {
    try {
      fonts.regular.encodeText(ch);
      return true;
    } catch {
      return false;
    }
  };
  assert.equal(cleanText("Äiti öljy ÅKE – “hei” … 5 €", canEncode), "Äiti öljy ÅKE – “hei” … 5 €");
  assert.equal(cleanText("kiinan 中文 ja ✓", canEncode), "kiinan ?? ja ?");
  assert.equal(cleanText("rivi\tkaksi\u0007  tyhjää", canEncode), "rivi kaksi tyhjää");
  assert.equal(cleanText("Ä", canEncode), "Ä", "a letter and its combining mark are composed (NFC)");
});

test("the layout carries Finnish text into the drawn lines", async () => {
  const doc = await PDFDocument.create();
  const fonts = await fontsFor(doc);
  const sheet = validateSheet({ title: "Kirkkovuosi", sections: [{ heading: "Virsi", lines: ["Älä pelkää, öinen ääni"] }] });
  const pages = layoutSheet(sheet, fonts, [419.53, 595.28]);
  const texts = pages.flat().map((op) => op.text);
  assert.ok(texts.includes("Älä pelkää, öinen ääni"), texts.join(" | "));
});

test("renderSheet returns a PDF on A5 and A4 with one page for a short sheet", async () => {
  const model = { title: "Su 13.12.2026", subtitle: "Toinen adventti", date: "2026-12-13", sections: [{ heading: "Evankeliumi", lines: ["Matteus 11:2–11"] }] };
  for (const format of ["A5", "A4"]) {
    const bytes = await renderSheet(model, { format });
    assert.equal(bytes.subarray(0, 5).toString("latin1"), "%PDF-", format);
    const loaded = await PDFDocument.load(bytes);
    assert.equal(loaded.getPageCount(), 1, format);
    const { width, height } = loaded.getPage(0).getSize();
    assert.ok(Math.abs(height / width - (format === "A4" ? 841.89 / 595.28 : 595.28 / 419.53)) < 0.01, `${format} is portrait with the right ratio`);
  }
});

test("page count grows with the content and matches the saved PDF", async () => {
  const short = await renderSheet(longSection(3));
  const long = await renderSheet(longSection(120));
  assert.equal((await PDFDocument.load(short)).getPageCount(), 1);
  const pages = (await PDFDocument.load(long)).getPageCount();
  assert.ok(pages > 1, "120 lines do not fit one A5 page");
  assert.equal(await sheetPageCount(longSection(120), { format: "A5" }), pages);
});

test("a heading is never left alone at the foot of a page", async () => {
  // Fill most of a page, so the next heading lands near the bottom edge.
  const filler = Array.from({ length: 36 }, (_, i) => `Täyte ${i}`);
  const sheet = validateSheet({ title: "T", sections: [{ lines: filler }, { heading: "Yksin jäävä otsikko", lines: ["Seuraava rivi"] }] });
  const doc = await PDFDocument.create();
  const pages = layoutSheet(sheet, await fontsFor(doc), [419.53, 595.28]);
  for (const page of pages) {
    const last = page[page.length - 1];
    assert.ok(!last || last.text !== "Yksin jäävä otsikko", "heading is not the last line of a page");
  }
});

test("validation refuses a bad model before anything is drawn", async () => {
  assert.throws(() => validateSheet(null), SheetError);
  assert.throws(() => validateSheet({ sections: [] }), /title is required/);
  assert.throws(() => validateSheet({ title: "x", sections: [{ lines: "yksi" }] }), /array of strings/);
  assert.throws(() => validateSheet({ title: "x", date: "13.12.2026", sections: [] }), /ISO date/);
  assert.throws(() => validateSheet({ title: "x", date: "2026-02-31", sections: [] }), /ISO date/);
  await assert.rejects(renderSheet({ title: "x", sections: [] }, { format: "A3" }), /A5 or A4/);
  const ok = validateSheet({ title: "  Otsikko  ", date: "2026-12-13", sections: [{ items: ["a", "  "] }] });
  assert.equal(ok.title, "Otsikko");
  assert.equal(ok.sections[0].lines.length, 1, "blank entries are dropped");
});
