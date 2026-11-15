import { chromium } from "@playwright/test";
import { access, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const libraryRoot = path.resolve(root, "..");
const covered = new Set();
for (const source of ["abertos", "graciliano", "root"]) {
  const data = JSON.parse(
    await readFile(
      path.join(
        libraryRoot,
        "_catalogo/capas-web-shards",
        source,
        "manifest.json",
      ),
      "utf8",
    ),
  );
  for (const entry of Array.isArray(data) ? data : data.items)
    covered.add(entry.id);
}
const base = process.env.BIBLIOTECA_URL || "http://127.0.0.1:4317";
const { books } = await fetch(base + "/api/catalog").then((response) =>
  response.json(),
);
const remaining = books.filter((book) => !covered.has(book.id));
await writeFile(
  path.join(root, "data/revisao-semantica-pendentes.json"),
  JSON.stringify(
    remaining.map(({ id, title, author, cover, bibliographicUrl }) => ({
      id,
      title,
      author,
      cover,
      bibliographicUrl,
    })),
    null,
    2,
  ),
);
const installed =
  "~/Library/Caches/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-mac-arm64/chrome-headless-shell";
const executablePath =
  process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ||
  (await access(installed)
    .then(() => installed)
    .catch(() => undefined));
const browser = await chromium.launch({
  headless: true,
  ...(executablePath ? { executablePath } : {}),
});
const escape = (text) =>
  String(text || "").replace(
    /[&<>"']/g,
    (character) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        character
      ],
  );
const paths = [];
try {
  const page = await browser.newPage({
    viewport: { width: 1536, height: 1320 },
  });
  for (let offset = 0; offset < remaining.length; offset += 15) {
    const group = remaining.slice(offset, offset + 15);
    const index = Math.floor(offset / 15) + 1;
    const content = `<html><head><meta charset="utf-8"><style>*{box-sizing:border-box}body{margin:0;padding:22px;background:white;font-family:Arial,sans-serif;color:#153c55}h1{font-size:22px;margin:0 0 18px}.grid{display:grid;grid-template-columns:repeat(5,1fr);gap:20px}.card{min-width:0}.art{height:270px;background:#f1f4f6;display:flex;align-items:center;justify-content:center;padding:7px}.art img,.art svg{max-height:100%;max-width:100%;object-fit:contain}.id{font-weight:bold;font-size:13px;margin:8px 0 4px}.title{font-size:14px;font-weight:bold;line-height:1.2;min-height:34px;margin:0}.author{font-size:12px;line-height:1.2;margin:5px 0 0;min-height:29px}.source{font-size:10px;color:#73818b;margin:4px 0 0}</style></head><body><h1>Revisão semântica das capas da base · ${index}/${Math.ceil(remaining.length / 15)} · ${remaining.length} obras fora dos shards</h1><div class="grid">${group
      .map((book) => {
        const cover = book.cover;
        const url = cover ? escape(new URL(cover.url, base).href) : "";
        const image = cover?.crop
          ? `<svg viewBox="${cover.crop.x} ${cover.crop.y} ${cover.crop.width} ${cover.crop.height}" width="260" height="270" preserveAspectRatio="xMidYMid meet"><image href="${url}" width="${cover.width}" height="${cover.height}"/></svg>`
          : `<img src="${url}">`;
        return `<article class="card"><div class="art">${image}</div><p class="id">${escape(book.id)}</p><p class="title">${escape(book.title)}</p><p class="author">${escape(book.author)}</p><p class="source">${escape(cover?.source)}</p></article>`;
      })
      .join("")}</div></body></html>`;
    await page.setContent(content);
    await page
      .locator("img")
      .evaluateAll((images) =>
        Promise.all(images.map((image) => image.decode().catch(() => {}))),
      );
    const file = path.join(
      root,
      `design/revisao-semantica-${String(index).padStart(2, "0")}.png`,
    );
    await page.screenshot({ path: file });
    paths.push(file);
  }
  console.log(JSON.stringify({ count: remaining.length, paths }, null, 2));
} finally {
  await browser.close();
}
