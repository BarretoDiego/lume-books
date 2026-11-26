import { chromium, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createApp } from "../server/test-fixtures/server.mjs";
const output = await mkdtemp(path.join(os.tmpdir(), "biblioteca-formats-"));
const library = path.join(output, "library");
await mkdir(path.join(library, "_catalogo"), { recursive: true });
await mkdir(path.join(library, "livros"));
const definitions = [
  ["v9-1", "Manual em PDF", 9, "pt-BR", ["pdf"]],
  ["v9-2", "Romance em EPUB", 9, "pt-BR", ["epub"]],
  ["v9-3", "Ensaio em dois formatos", 9, "pt-BR", ["pdf", "epub"]],
  ["v9-4", "Livro ainda pendente", 9, "pt-BR", []],
  ["hq-99", "Quadrinho em PDF", "hq", "pt-BR", ["pdf"]],
  ["v9-5", "Foreign PDF", 9, "en", ["pdf"]],
  ["zero-99", "Manual técnico", "technical", "pt-BR", ["pdf"]],
];
const items = [];
for (const [id, title, volume, language, formats] of definitions)
  for (const format of formats) {
    const name = id + "." + format;
    await writeFile(path.join(library, "livros", name), "Availability fixture");
    items.push({ id, path: "livros/" + name, format, language });
  }
await writeFile(
  path.join(library, "_catalogo/biblioteca-unificada.json"),
  JSON.stringify({
    version: 1,
    books: definitions.map(([id, title, volume, language]) => ({
      id,
      title,
      volume,
      language,
      author: "Autoria de teste",
      category: "Educação e aprendizagem",
    })),
  }),
);
await writeFile(
  path.join(library, "_catalogo/downloads.json"),
  JSON.stringify({
    items: [
      ...items,
      { id: "v9-4", path: "livros/missing.pdf", format: "PDF" },
    ],
  }),
);
const app = await createApp({
  appRoot: path.resolve(import.meta.dirname, ".."),
  libraryRoot: library,
  stateFile: path.join(output, "state.json"),
  buildDir: process.env.BIBLIOTECA_BUILD_DIR || "dist",
  port: 0,
  quiet: true,
});
const browser = await chromium.launch({
  headless: true,
  executablePath:
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ||
    "~/Library/Caches/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-mac-arm64/chrome-headless-shell",
});
const errors = [];
try {
  expect((await fetch(app.url + "/api/catalog")).status).toBe(200);
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
  });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(app.url + "/?acervo=livros&visualizacao=shelf");
  const filter = page.getByLabel("Filtrar por formato", { exact: true });
  await expect(filter).toBeVisible({ timeout: 3000 });
  await filter.selectOption("pdf");
  await expect(page.locator(".book-card")).toHaveCount(2);
  await expect(page.locator('[data-book-id="v9-4"]')).toHaveCount(0);
  await filter.selectOption("pdf-only");
  await expect(page.locator(".book-card")).toHaveCount(1);
  await expect(page.locator('[data-book-id="v9-1"]')).toBeVisible();
  await expect(page).toHaveURL(/formato=pdf-only/);
  await page.reload();
  await expect(filter).toHaveValue("pdf-only");
  await expect(page.locator(".book-card")).toHaveCount(1);
  await page.locator(".edition-search-trigger").click();
  await expect(
    page.locator(
      '.edition-search-panel:popover-open [data-source-id="gutenberg"]',
    ),
  ).toHaveAttribute("href", /Manual\+em\+PDF\+Autoria\+de\+teste/);
  await page.keyboard.press("Escape");
  for (const width of [1440, 1024, 850, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 1000 });
    await expect(filter).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    const controls = await page
      .locator(".catalog-toolbar > *")
      .evaluateAll((nodes) =>
        nodes.map((n) => {
          const r = n.getBoundingClientRect();
          return { x: r.x, y: r.y, w: r.width, h: r.height };
        }),
      );
    for (let i = 0; i < controls.length; i++)
      for (let j = i + 1; j < controls.length; j++) {
        const a = controls[i],
          b = controls[j];
        expect(
          Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 1 &&
            Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 1,
        ).toBe(false);
      }
    if ([1440, 390].includes(width))
      await page
        .locator(".catalog-toolbar")
        .screenshot({ path: path.join(output, "formats-" + width + ".png") });
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page
    .getByLabel("Buscar título ou autor", { exact: true })
    .fill("sem correspondência");
  await expect(page.locator(".book-card")).toHaveCount(0);
  await page
    .getByRole("button", { name: "Limpar filtros", exact: true })
    .click();
  await expect(filter).toHaveValue("all");
  await expect(page.locator(".book-card")).toHaveCount(4);
  await expect(page).not.toHaveURL(/formato=/);
  await filter.selectOption("epub");
  await expect(page.locator(".book-card")).toHaveCount(2);
  await page
    .getByLabel("Filtrar por status", { exact: true })
    .selectOption("pending");
  await expect(page.locator(".book-card")).toHaveCount(0);
  await page
    .getByRole("button", { name: "Limpar filtros", exact: true })
    .click();
  for (const acervo of ["quadrinhos", "idiomas", "zero"]) {
    await page.goto(
      app.url + "/?acervo=" + acervo + "&formato=pdf-only&visualizacao=shelf",
    );
    await expect(filter).toHaveValue("pdf-only");
    await expect(
      page.locator(acervo === "zero" ? ".technical-card" : ".book-card"),
    ).toHaveCount(1);
  }
  expect(errors).toEqual([]);
  console.log(
    JSON.stringify({
      result: "PASS",
      pdf: true,
      epub: true,
      pdfWithoutEpub: true,
      missingFilesExcluded: true,
      combinedSearchAndStatus: true,
      shareableUrl: true,
      reset: true,
      sections: true,
      viewports: [1440, 1024, 850, 768, 390, 320],
      errors,
      output,
    }),
  );
} finally {
  await browser.close();
  await app.close();
}
