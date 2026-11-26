import { chromium, expect } from "@playwright/test";
import {
  access,
  mkdtemp,
  readFile,
  writeFile,
  rm,
  mkdir,
} from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { createApp } from "../server/test-fixtures/server.mjs";
import { validIsbn } from "../server/bibliography.mjs";
const root = path.resolve(import.meta.dirname, "..");
const temp = await mkdtemp(path.join(root, "data/.metadata-qa-"));
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const personal = [
  "data/estado.json",
  "data/leitura.json",
  "data/estado.json.sync.json",
  "../_catalogo/biblioteca-unificada.json",
  "../_catalogo/downloads.json",
];
const snapshot = async () =>
  Object.fromEntries(
    await Promise.all(
      personal.map(async (p) => [
        p,
        sha(await readFile(path.resolve(root, p))),
      ]),
    ),
  );
const before = await snapshot();
let app, browser;
try {
  const manifest = JSON.parse(
    await readFile(path.resolve(root, "../_catalogo/downloads.json")),
  ).items;
  const mismatches = [];
  for (const file of manifest)
    if (
      sha(await readFile(path.resolve(root, "..", file.path))) !== file.sha256
    )
      mismatches.push(file.path);
  expect(mismatches).toEqual([]);
  app = await createApp({
    appRoot: root,
    stateFile: path.join(temp, "estado.json"),
    port: 0,
    quiet: true,
    buildDir: process.env.BIBLIOTECA_BUILD_DIR || "dist",
  });
  const response = await fetch(app.url + "/api/catalog");
  const bytes = await response.text();
  expect(Buffer.byteLength(bytes)).toBeLessThan(8 * 1024 * 1024);
  const catalog = JSON.parse(bytes);
  expect(catalog.books).toHaveLength(443);
  const issues = [];
  for (const b of catalog.books) {
    const m = b.metadata;
    if (!m) {
      issues.push([b.id, "missing profile"]);
      continue;
    }
    expect(m.work.title).toBe(b.title);
    for (const e of m.editions) {
      for (const isbn of [...(e.isbn13 || []), ...(e.isbn10 || [])])
        if (!validIsbn(isbn)) issues.push([b.id, "invalid ISBN", isbn]);
      for (const source of e.sourceIds)
        if (!m.sources.some((s) => s.id === source))
          issues.push([b.id, "missing source", source]);
    }
    for (const s of m.sources)
      if (!/^https?:\/\//.test(s.url) && !s.url.startsWith("/api/files/"))
        issues.push([b.id, "unsafe source"]);
    if (JSON.stringify(m).includes("�"))
      issues.push([b.id, "replacement character"]);
  }
  expect(issues).toEqual([]);
  const installed =
    "~/Library/Caches/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-mac-arm64/chrome-headless-shell";
  const executablePath =
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ||
    (await access(installed)
      .then(() => installed)
      .catch(() => undefined));
  browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
  });
  const page = await browser.newPage({
    viewport: { width: 1536, height: 1024 },
    reducedMotion: "reduce",
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const examples = [
    ["livros", "Sobrevivendo no inferno"],
    ["quadrinhos", "Encruzilhada"],
    ["zero", "Prealgebra 2e"],
    ["idiomas", "Enquête capitale"],
  ];
  for (const [shelf, title] of examples) {
    await page.goto(app.url + "/?acervo=" + shelf);
    await page
      .locator(shelf === "zero" ? ".technical-card" : ".book-card")
      .filter({
        has: page
          .locator(
            shelf === "zero" ? ".technical-title" : ".book-title-button h2",
          )
          .filter({
            hasText: new RegExp(
              "^" + title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$",
            ),
          }),
      })
      .locator(shelf === "zero" ? ".technical-title" : ".book-title-button")
      .click();
    await expect(
      page.getByRole("heading", { name: "Ficha bibliográfica" }),
    ).toBeVisible();
    const section = page.locator(".bibliographic-metadata");
    await section.scrollIntoViewIfNeeded();
    expect(await section.innerText()).toContain("Autoria");
    await expect(
      section.locator(".metadata-source-links a").first(),
    ).toHaveAttribute("href", /^(https?:\/\/|\/api\/files\/)/);
    await page.getByLabel("Fechar detalhes").click();
  }
  await page.goto(app.url + "/?acervo=livros");
  await page
    .getByLabel("Buscar título ou autor", { exact: true })
    .fill("978-85-359-3173-0");
  await expect(page.locator(".book-card")).toHaveCount(1);
  await expect(page.locator(".book-title-button h2")).toHaveText(
    "Sobrevivendo no inferno",
  );
  await page.locator(".book-title-button").click();
  const section = page.locator(".bibliographic-metadata");
  await mkdir(path.join(root, "design"), { recursive: true });
  for (const width of [1536, 390, 320]) {
    await page.setViewportSize({ width, height: width > 1000 ? 1024 : 844 });
    await section.scrollIntoViewIfNeeded();
    const overflow = await page
      .locator(".detail-panel")
      .evaluate((el) => el.scrollWidth > el.clientWidth + 1);
    expect(overflow).toBe(false);
    const collision = await page
      .locator(".metadata-heading > span")
      .evaluate((el) => {
        const a = el.getBoundingClientRect(),
          b = document.querySelector(".detail-close").getBoundingClientRect();
        return (
          a.left < b.right &&
          a.right > b.left &&
          a.top < b.bottom &&
          a.bottom > b.top
        );
      });
    expect(collision).toBe(false);
    await section.screenshot({
      path: path.join(root, "design/metadata-" + width + ".png"),
    });
  }
  await page.getByLabel("Fechar detalhes").click();
  await page.goto(app.url + "/?acervo=zero");
  await page
    .locator(".technical-card")
    .filter({ hasText: "FAO — Smallholder Irrigation Management" })
    .locator(".technical-title")
    .click();
  await expect(page.locator(".metadata-identity-note")).toContainText(
    "Sustainable Land Management in Practice",
  );
  await expect(page.locator(".metadata-edition[open]").first()).toContainText(
    "240",
  );
  expect(errors).toEqual([]);
  expect(await snapshot()).toEqual(before);
  const report = {
    checkedAt: new Date().toISOString(),
    records: catalog.books.length,
    filesHashed: manifest.length,
    apiBytes: Buffer.byteLength(bytes),
    personalStatePreserved: true,
    viewports: [1536, 390, 320],
    errors,
  };
  await writeFile(
    path.join(root, "design/metadata-verificacao.json"),
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify(report));
} finally {
  await browser?.close();
  await app?.close();
  await rm(temp, { recursive: true, force: true });
}
