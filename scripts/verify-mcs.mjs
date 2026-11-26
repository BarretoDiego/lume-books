import { chromium, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile, readFile } from "node:fs/promises";
import path from "node:path";
import { createApp } from "../server/test-fixtures/server.mjs";
const curation = JSON.parse(
  await readFile(new URL("../curation/mcs.json", import.meta.url)),
);
const temp = await mkdtemp(path.resolve("data/.mcs-qa-"));
const live = process.env.BIBLIOTECA_QA_URL;
const app = live
  ? null
  : await createApp({
      stateFile: path.join(temp, "estado.json"),
      catalogFile: process.env.BIBLIOTECA_CATALOG_FILE,
      port: 0,
      quiet: true,
      buildDir: process.env.BIBLIOTECA_BUILD_DIR || "dist",
    });
const base = live || app.url;
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
});
const errors = [],
  checks = [];
const log = (s) => {
  checks.push(s);
  console.log(s);
};
const collectionPath =
  "/?" +
  new URLSearchParams({
    acervo: "livros",
    organizar: "curated",
    grupo: curation.collection,
    visualizacao: "shelf",
  });
try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
    reducedMotion: "reduce",
  });
  page.on("pageerror", (e) => errors.push(e.message));
  const response = await fetch(base + "/api/catalog");
  expect(response.ok).toBe(true);
  const catalog = await response.json(),
    mcs = catalog.books.filter((b) =>
      b.musicReferences?.some((r) => r.collection === curation.collection),
    );
  expect(mcs).toHaveLength(38);
  const mainCount = mcs.filter(
    (b) => b.volume !== "hq" && /^pt(?:-br)?$/i.test(b.language || "pt"),
  ).length;
  expect(new Set(mcs.map((b) => b.id)).size).toBe(38);
  expect(mcs.filter((b) => b.volume === "hq")).toHaveLength(3);
  const newBooks = mcs.filter((b) => b.musicCurationKey);
  expect(newBooks).toHaveLength(32);
  for (const b of newBooks) {
    expect(b.timelineEligible).toBe(false);
    expect(b.priority).toBe(false);
    expect(b.cover?.url).toBeTruthy();
  }
  for (const b of mcs) {
    expect(b.cover?.url, "Capa de " + b.title).toBeTruthy();
    const r = await fetch(new URL(b.cover.url, base));
    expect(r.ok, "Imagem de " + b.title).toBe(true);
    expect(r.headers.get("content-type")).toMatch(/^image\//);
  }
  log(
    `API: ${catalog.books.length} obras; 38 na coleção, 32 novas e três HQs. Todas as capas respondem.`,
  );
  await page.goto(base + collectionPath);
  await expect(page.locator("h1")).toHaveText("A Biblioteca dos MCs.");
  await expect(page.locator(".book-card")).toHaveCount(mainCount);
  await expect(page.locator(".book-card").first()).toHaveAttribute(
    "data-book-id",
    newBooks.find((b) => b.musicCurationKey === "senzala").id,
  );
  await page.evaluate(async () => {
    for (const img of document.querySelectorAll(".book-card img"))
      img.loading = "eager";
    await document.fonts.ready;
  });
  await expect
    .poll(() => page.locator(".book-card .cover-fallback").count())
    .toBe(0);
  await page
    .getByRole("button", {
      name: "Ver detalhes de Na senzala, uma flor",
      exact: true,
    })
    .click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.locator(".music-context")).toContainText("Emicida");
  await expect(dialog.locator(".music-context")).toContainText(
    "Prioridade de aquisição 1/20",
  );
  await expect(dialog.locator(".music-context a")).toHaveAttribute(
    "href",
    "https://bravo.abril.com.br/literatura/emicida-livros-dicas/",
  );
  await page
    .getByRole("button", { name: "Fechar detalhes", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Ver detalhes de Canto geral", exact: true })
    .click();
  await expect(dialog.locator(".music-context")).toContainText(
    "Sugestão temática da curadoria",
  );
  await page
    .getByRole("button", { name: "Fechar detalhes", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Ver detalhes de Ubuntu", exact: true })
    .click();
  await expect(dialog.locator(".music-context")).toContainText(
    "permanecem a confirmar",
  );
  await page
    .getByRole("button", { name: "Fechar detalhes", exact: true })
    .click();
  await mkdir("design", { recursive: true });
  await page.evaluate(() => scrollTo(0, 0));
  await page.screenshot({ path: "design/mcs-desktop.png" });
  log(
    "Seleção ordenada por prioridade; fontes, sugestões temáticas e edição incerta visíveis nos detalhes.",
  );
  await page
    .getByRole("navigation", { name: "Acervos da Biblioteca dos MCs" })
    .getByRole("link", { name: "HQs 3", exact: true })
    .click();
  await expect(page.locator(".book-card")).toHaveCount(3);
  await expect(page.locator(".book-card")).toContainText([
    "Habibi",
    "Couro de gato",
    "Desterro",
  ]);
  await page
    .getByRole("button", { name: "Ver detalhes de Habibi", exact: true })
    .click();
  await expect(dialog.locator(".music-context")).toContainText(
    "Leitura ou apreço declarado",
  );
  await page
    .getByRole("button", { name: "Fechar detalhes", exact: true })
    .click();
  await page
    .getByRole("navigation", { name: "Acervos da Biblioteca dos MCs" })
    .getByRole("link", { name: `Livros ${mainCount}`, exact: true })
    .click();
  await expect(page.locator(".book-card")).toHaveCount(mainCount);
  for (const width of [390, 320, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(() => scrollTo(0, 0));
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      "Layout em " + width + "px",
    ).toBe(true);
    await expect(page.locator(".mcs-collection-intro")).toBeVisible();
    if (width === 390) await page.screenshot({ path: "design/mcs-mobile.png" });
  }
  log(
    "Livros e HQs separados; navegação e layout conferidos em 320, 390 e 1440 pixels.",
  );
  await page.reload();
  await expect(page.locator(".book-card")).toHaveCount(mainCount);
  expect(errors).toEqual([]);
  log("Filtro persiste ao recarregar; nenhum erro de JavaScript.");
  await writeFile(
    path.join(temp, "resultado.json"),
    JSON.stringify(
      {
        base,
        checks,
        total: catalog.books.length,
        newBooks: 32,
        mcs: 38,
        errors,
      },
      null,
      2,
    ),
  );
} finally {
  await browser.close();
  await app?.close();
}
