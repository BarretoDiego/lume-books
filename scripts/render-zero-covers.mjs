import { chromium } from "@playwright/test";
import { readFile, writeFile, mkdir, copyFile } from "node:fs/promises";
import path from "node:path";
import {
  coverSvg,
  coverDisplayTitle,
  coverTheme,
  coverAreas,
} from "./zero-cover-art.mjs";
const books = JSON.parse(await readFile("data/zero-covers-input.json"));
const local = JSON.parse(await readFile("data/zero-covers-local.json"));
const index = JSON.parse(await readFile("data/capas.json"));
const stamp = new Date().toISOString();
await mkdir("design/zero-covers-source", { recursive: true });
await mkdir("public/covers", { recursive: true });
await copyFile("data/capas.json", "data/capas.antes-zero.json", 1).catch(
  (e) => {
    if (e.code !== "EEXIST") throw e;
  },
);
const fonts = {
  lora: (await readFile("public/fonts/Lora.woff2")).toString("base64"),
  source: (await readFile("public/fonts/SourceSans.woff2")).toString("base64"),
};
const browser = await chromium.launch({
  headless: true,
  executablePath:
    "~/Library/Caches/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-mac-arm64/chrome-headless-shell",
});
const report = [];
try {
  const page = await browser.newPage({
    viewport: { width: 600, height: 840 },
    deviceScaleFactor: 2,
  });
  for (const book of books) {
    const file = "public/covers/" + book.id + ".jpg";
    // OpenStax jackets are complete front covers and their printed titles were visually checked.
    const original = local.find(
      (item) =>
        item.id === book.id &&
        book.author === "openstax.org" &&
        Number(book.id.slice(5)) <= 17,
    );
    if (original) {
      await copyFile(original.image, file);
      index[book.id] = {
        file,
        source: "Capa original do PDF · OpenStax",
        sourceUrl: original.sourceUrl || book.sources[0]?.url,
        matched: true,
        matchedTitle: book.title,
        preferred: true,
        checkedAt: stamp,
      };
      report.push({
        id: book.id,
        category: book.category,
        kind: "original",
        file,
      });
      continue;
    }
    await page.setContent(
      `<style>@font-face{font-family:Lora;src:url(data:font/woff2;base64,${fonts.lora});font-weight:100 900}@font-face{font-family:Source;src:url(data:font/woff2;base64,${fonts.source});font-weight:100 900}body{margin:0}</style>`,
    );
    await page.evaluate(() =>
      Promise.all([
        document.fonts.load("550 40px Lora"),
        document.fonts.load("19px Source"),
      ]),
    );
    const layout = await page.evaluate(
      ({ title, area }) => {
        const ctx = document.createElement("canvas").getContext("2d");
        const wrap = (text, font, width) => {
          ctx.font = font;
          const lines = [];
          let line = "";
          for (const word of text.split(/\s+/)) {
            const candidate = line ? line + " " + word : word;
            if (ctx.measureText(candidate).width > width && line) {
              lines.push(line);
              line = word;
            } else line = candidate;
          }
          if (line) lines.push(line);
          return lines;
        };
        let size = 42,
          lines = wrap(title, "550 " + size + "px Lora", 493);
        while (lines.length > 5 && size > 30) {
          size -= 2;
          lines = wrap(title, "550 " + size + "px Lora", 493);
        }
        return { lines, size, areaLines: wrap(area, "19px Source", 493) };
      },
      { title: coverDisplayTitle(book), area: book.category },
    );
    const svg = coverSvg(book, { ...layout, fonts });
    await writeFile("design/zero-covers-source/" + book.id + ".svg", svg);
    await page.setContent(
      "<style>body{margin:0;overflow:hidden}svg{display:block}</style>" + svg,
    );
    await page.evaluate(() => document.fonts.ready);
    const overflow = await page.locator("svg text").evaluateAll((nodes) =>
      nodes.some((n) => {
        const b = n.getBoundingClientRect();
        return b.left < 20 || b.right > 568 || b.bottom > 830;
      }),
    );
    if (overflow) throw Error("Texto fora da capa: " + book.id);
    await page.screenshot({ path: file, type: "jpeg", quality: 92 });
    index[book.id] = {
      file,
      source: "Capa da coleção Biblioteca Zero · ilustração original",
      sourceUrl: null,
      matched: false,
      editorialCover: true,
      preferred: true,
      checkedAt: stamp,
      width: 1200,
      height: 1680,
      category: book.category,
      artwork: coverTheme(book).art,
    };
    report.push({
      id: book.id,
      category: book.category,
      kind: "collection",
      file,
      art: coverTheme(book).art,
    });
  }
  await writeFile(
    "data/capas-zero.preparacao.json",
    JSON.stringify(index, null, 2) + "\n",
  );
  await writeFile(
    "data/zero-covers-artwork.json",
    JSON.stringify(
      {
        createdAt: stamp,
        areas: coverAreas,
        originals: report.filter((r) => r.kind === "original").length,
        collection: report.filter((r) => r.kind === "collection").length,
        items: report,
      },
      null,
      2,
    ),
  );
  // One complete image per area for visual review; no outside requests or runtime image service.
  await page.setViewportSize({ width: 1600, height: 1430 });
  const selected = coverAreas.map(
    (area) =>
      report.find((r) => r.category === area && r.kind === "collection") ||
      report.find((r) => r.category === area),
  );
  let cards = "";
  for (const item of selected)
    cards +=
      '<div><img src="data:image/jpeg;base64,' +
      (await readFile(item.file)).toString("base64") +
      '"><p>' +
      item.category +
      "</p></div>";
  await page.setContent(
    "<style>body{margin:24px;display:grid;grid-template-columns:repeat(4,1fr);gap:22px;background:#e5ebed;font:16px sans-serif;color:#183d50}img{width:100%;height:390px;object-fit:contain}p{text-align:center;height:28px;margin:10px 0}</style>" +
      cards,
  );
  await page
    .locator("img")
    .evaluateAll((items) => Promise.all(items.map((i) => i.decode())));
  await page.screenshot({
    path: "design/zero-capas-colecao-contato.png",
    fullPage: true,
  });
  console.log({
    total: report.length,
    original: report.filter((r) => r.kind === "original").length,
    collection: report.filter((r) => r.kind === "collection").length,
  });
} finally {
  await browser.close();
}
