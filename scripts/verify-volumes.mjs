import { chromium, expect } from "@playwright/test";
import {
  access,
  mkdtemp,
  mkdir,
  readFile,
  writeFile,
  rm,
} from "node:fs/promises";
import JSZip from "jszip";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "../server/test-fixtures/server.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const temp = await mkdtemp(path.join(root, "data/.volumes-ui-"));
const buildDir = process.env.BIBLIOTECA_BUILD_DIR || "dist-volumes-qa";
const app = await createApp({
  appRoot: root,
  stateFile: path.join(temp, "estado.json"),
  readerStateFile: path.join(temp, "leitura.json"),
  buildDir,
  port: 0,
  quiet: true,
});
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
const page = await browser.newPage({
  viewport: { width: 1536, height: 1024 },
  reducedMotion: "reduce",
});
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
const report = {
  testedAt: new Date().toISOString(),
  catalogFile: process.env.BIBLIOTECA_CATALOG_FILE || "canonical",
  buildDir,
  browser:
    "Playwright Chromium headless; shared browser reserved for the user’s download session",
  flow: "Volumes 3/4 → filtro e percurso → Timeline → leitura fora da ordem → recarga e reversão; links V3/V4 → leitor e backup isolado",
  checks: [],
  screenshots: [],
  errors,
};
let fixtureApp;
const capture = async (name) => {
  await expect(page.getByRole("status")).toBeHidden({ timeout: 6000 });
  await page.evaluate(() => {
    document.activeElement?.blur();
    scrollTo(0, 0);
  });
  await page.mouse.move(1500, 0);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({ path: path.join(root, "design", name) });
  report.screenshots.push(name);
};
const titles = () => page.locator(".book-title-button h2").allTextContents();
const plannedIds = () =>
  page
    .locator(".timeline-upcoming .timeline-row")
    .evaluateAll((rows) => rows.map((row) => row.dataset.bookId));
async function chooseOrigin(value) {
  if (!(await page.locator(".sidebar").isVisible())) await page.getByRole("button", {name:"Abrir navegação"}).click();
  const control=page.locator(".origin-filter");
  if ((await control.getAttribute("open")) === null) await control.locator("summary").click();
  await page.getByLabel("Filtrar por origem").selectOption(String(value));
}
try {
  const catalog = await fetch(app.url + "/api/catalog").then((response) =>
    response.json(),
  );
  expect(
    catalog.books.filter((book) => book.volume !== "technical"),
  ).toHaveLength(366);
  expect(
    catalog.books.filter(
      (book) => book.volume !== "hq" && book.volume !== "technical",
    ),
  ).toHaveLength(323);
  expect(catalog.books.filter((book) => book.volume === "hq")).toHaveLength(43);
  expect(
    catalog.volumeGroups.map(({ volume, bookCount, comicCount }) => [
      volume,
      bookCount,
      comicCount,
    ]),
  ).toEqual([
    [1, 80, 0],
    [2, 127, 0],
    [3, 60, 0],
    [4, 57, 3],
  ]);
  expect(catalog.routes.map((route) => route.id).sort()).toEqual([
    "nordeste",
    "volumes-3-4",
  ]);
  const shared = catalog.books.find((book) => book.id === "v1-65");
  expect(shared.volumeGroups).toEqual([1, 3]);
  expect(shared.aliases).toContain("V3-015");
  const document = JSON.parse(
    await readFile(
      process.env.BIBLIOTECA_CATALOG_FILE ||
        path.resolve(root, "../_catalogo/biblioteca-unificada.json"),
      "utf8",
    ),
  );
  const sourceIds = new Set(
    document.sourceMappings.map((mapping) => mapping.id),
  );
  const retained = catalog.books.filter(
    (book) => book.inUnified === false,
  ).length;
  expect(retained).toBe(
    catalog.books.filter((book) => book.volume !== "technical").length -
      sourceIds.size - catalog.books.filter(book=>book.sourceOrigin==="Curadoria pessoal").length,
  );
  expect(shared.inUnified).toBe(true);
  report.checks.push(
    `366 obras únicas, 323 livros/43 HQ; grupos 80/127/60/57 livros + 3 HQ do Volume 4; ${sourceIds.size} IDs únicos da fonte e ${retained} anteriores; alias V3-015 conferido`,
  );
  for (const [volume, count] of [
    [3, 60],
    [4, 57],
  ]) {
    await page.goto(app.url + `/?acervo=livros&volume=${volume}`);
    await expect(page.locator(".book-card")).toHaveCount(count);
    expect((await titles()).sort()).toEqual(
      catalog.books
        .filter(
          (book) => book.volume !== "hq" && book.volumeGroups.includes(volume),
        )
        .map((book) => book.title)
        .sort(),
    );
    await expect(page.getByLabel("Filtrar por origem")).toHaveValue(String(volume));
    expect(await page.title()).toMatch(/biblioteca/i);
    await expect(page.locator("vite-error-overlay")).toHaveCount(0);
    const route = page.locator(".reading-route");
    await expect(route).toHaveCount(1);
    await expect(route.locator(".route-stage")).toHaveCount(12);
    await expect(route.locator(".route-books button")).toHaveCount(38);
    await route.locator("summary").click();
    const id = volume === 3 ? "v1-65" : "hq-40";
    const target = catalog.books.find((book) => book.id === id);
    await route
      .getByRole("button", {
        name: `Ver detalhes de ${target.title}`,
        exact: true,
      })
      .click();
    await expect(
      page
        .getByRole("dialog")
        .getByRole("heading", { name: target.title, exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("dialog")).toContainText(
      volume === 3 ? /Volume 1 · Volume 3/ : /Quadrinhos · Volume 4/,
    );
    await page.keyboard.press("Escape");
    await page.goto(app.url + `/?acervo=livros&volume=${volume}`);
    await page.reload();
    await expect(page.locator(".book-card")).toHaveCount(count);
    if (volume === 3) {
      await page
        .getByRole("textbox", { name: "Buscar título ou autor" })
        .fill("V3-015");
      await expect(page.locator(".book-card")).toHaveCount(1);
      await expect(
        page.getByRole("button", { name: shared.title, exact: true }),
      ).toBeVisible();
      await page
        .getByRole("textbox", { name: "Buscar título ou autor" })
        .fill("");
    }
    await capture(`volume-${volume}-desktop.png`);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await capture("volume-4-mobile.png");
  await page.getByRole("button", { name: "Abrir navegação" }).click();
  await capture("volumes-menu-mobile.png");
  await chooseOrigin(3);
  await expect(page.locator(".sidebar")).toBeHidden();
  await expect(page.locator(".book-card")).toHaveCount(60);
  await capture("volume-3-mobile.png");
  await page.goto(app.url + "/?acervo=quadrinhos&volume=4");
  await expect(page.locator(".book-card")).toHaveCount(3);
  expect((await titles()).sort()).toEqual(
    catalog.books
      .filter((book) => book.volume === "hq" && book.volumeGroups.includes(4))
      .map((book) => book.title)
      .sort(),
  );
  await expect(page.locator(".reading-route")).toHaveCount(0);
  await capture("volume-4-hq-mobile.png");
  report.checks.push(
    "Links ?volume=3/4, recarga, alias V3-015, 12 etapas/38 referências, detalhes compartilhados, passagem para HQ e menu móvel passaram sem mistura de listas",
  );
  await page.setViewportSize({ width: 1536, height: 1024 });
  await page.goto(app.url + "/?acervo=livros&volume=3");
  await page.getByRole("button", { name: "Timeline", exact: true }).click();
  const before = await plannedIds();
  expect(before.length).toBe(12);
  const future = before[4];
  const futureRow = page.locator(
    `.timeline-upcoming [data-book-id="${future}"]`,
  );
  await futureRow.getByRole("combobox").selectOption("read");
  await expect(
    page.locator(`.timeline-completed [data-book-id="${future}"]`),
  ).toBeVisible();
  await expect(
    page.locator(`.timeline-upcoming [data-book-id="${future}"]`),
  ).toHaveCount(0);
  const after = await plannedIds();
  expect(after.slice(0, 11)).toEqual(before.filter((id) => id !== future));
  expect(after[0]).toBe(before[0]);
  await page.reload();
  await expect(
    page.getByRole("button", { name: "Timeline", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    page.locator(`.timeline-completed [data-book-id="${future}"]`),
  ).toBeVisible();
  expect(await plannedIds()).toEqual(after);
  await page
    .locator(`.timeline-completed [data-book-id="${future}"]`)
    .getByRole("combobox")
    .selectOption("pending");
  await expect(
    page.locator(`.timeline-upcoming [data-book-id="${future}"]`),
  ).toBeVisible();
  expect(await plannedIds()).toEqual(before);
  await page
    .locator(`.timeline-upcoming [data-book-id="${before[0]}"]`)
    .getByRole("combobox")
    .selectOption("reading");
  await expect(
    page.locator(`.timeline-current [data-book-id="${before[0]}"]`),
  ).toBeVisible();
  await page
    .locator(`.timeline-upcoming [data-book-id="${future}"]`)
    .getByRole("combobox")
    .selectOption("read");
  await capture("timeline-volumes-desktop.png");
  await page.setViewportSize({ width: 390, height: 844 });
  await capture("timeline-volumes-mobile.png");
  await page.locator(".timeline-upcoming").screenshot({
    path: path.join(root, "design/timeline-sugestoes-mobile.png"),
  });
  await page.locator(".timeline-completed").screenshot({
    path: path.join(root, "design/timeline-concluidos-mobile.png"),
  });
  report.screenshots.push(
    "timeline-sugestoes-mobile.png",
    "timeline-concluidos-mobile.png",
  );
  await page.setViewportSize({ width: 320, height: 844 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.goto(app.url + "/?acervo=quadrinhos&volume=4");
  await expect(page.locator(".reading-timeline")).toBeVisible();
  expect((await plannedIds()).every((id) => id.startsWith("hq-"))).toBe(true);
  await page.goto(app.url + "/?acervo=livros");
  await expect(page.locator(".timeline-undated").first()).toBeVisible();
  report.checks.push(
    "Timeline: concluir uma sugestão futura a move para concluídos, mantém ordem das demais e persiste após recarga; reverter para A baixar restaura posição; Em leitura, datas ausentes, HQ e 320/390 px conferidos",
  );

  const fixtureRoot = path.join(temp, "biblioteca");
  await mkdir(path.join(fixtureRoot, "livros"), { recursive: true });
  await mkdir(path.join(fixtureRoot, "_catalogo"), { recursive: true });
  const zip = new JSZip();
  zip.file("mimetype", "application/epub+zip", { compression: "STORE" });
  zip.file(
    "META-INF/container.xml",
    '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
  );
  zip.file(
    "OEBPS/content.opf",
    '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="bookid">urn:teste:volumes</dc:identifier><dc:title>Leitura de verificação</dc:title><dc:language>pt</dc:language><meta property="dcterms:modified">2026-01-01T00:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="chapter"/></spine></package>',
  );
  zip.file(
    "OEBPS/nav.xhtml",
    '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Sumário</title></head><body><nav epub:type="toc"><ol><li><a href="chapter.xhtml">Capítulo de teste</a></li></ol></nav></body></html>',
  );
  zip.file(
    "OEBPS/chapter.xhtml",
    '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Teste local</title></head><body><h1>Capítulo de teste</h1>' +
      Array.from(
        { length: 100 },
        (_, i) =>
          `<p>Parágrafo ${i + 1}. Texto próprio para verificar os links dos novos volumes, navegação e persistência do leitor.</p>`,
      ).join("") +
      "</body></html>",
  );
  await writeFile(
    path.join(fixtureRoot, "livros/teste.epub"),
    await zip.generateAsync({ type: "nodebuffer" }),
  );
  await writeFile(
    path.join(fixtureRoot, "_catalogo/biblioteca-unificada.json"),
    JSON.stringify({
      version: 1,
      books: [3, 4].map((volume) => ({
        id: `v${volume}-1`,
        volume,
        title: `Livro de teste V${volume}`,
        author: "Teste local",
      })),
    }),
  );
  await writeFile(
    path.join(fixtureRoot, "_catalogo/downloads.json"),
    JSON.stringify({
      version: 1,
      items: [3, 4].map((volume) => ({
        id: `v${volume}-1`,
        path: "livros/teste.epub",
      })),
    }),
  );
  fixtureApp = await createApp({
    appRoot: root,
    libraryRoot: fixtureRoot,
    catalogFile: path.join(fixtureRoot, "_catalogo/biblioteca-unificada.json"),
    stateFile: path.join(temp, "fixture-estado.json"),
    readerStateFile: path.join(temp, "fixture-leitura.json"),
    buildDir,
    port: 0,
    quiet: true,
  });
  for (const volume of [3, 4]) {
    await page.goto(fixtureApp.url + `/?acervo=livros&ler=v${volume}-1`);
    await expect(
      page.getByRole("dialog", { name: `Leitor de Livro de teste V${volume}` }),
    ).toBeVisible();
    await expect(page.locator(".reader-loading")).toHaveCount(0, {
      timeout: 30000,
    });
    await expect(page.locator(".epub-viewport iframe")).toHaveCount(1, {
      timeout: 15000,
    });
    await expect(page.locator(".reader-error")).toHaveCount(0);
    await page
      .getByRole("button", { name: "Próxima página", exact: true })
      .click();
    await expect
      .poll(
        async () => {
          const response = await fetch(
            fixtureApp.url + `/api/reader/books/v${volume}-1?index=0`,
          );
          const saved = await response.json();
          return saved.reading?.position?.cfi || null;
        },
        { timeout: 10000 },
      )
      .toBeTruthy();
    await expect(page.locator(".reader-save-state")).toContainText(
      "Salvo na biblioteca",
      { timeout: 10000 },
    );
  }
  const backup = await fetch(fixtureApp.url + "/api/reader/backup").then(
    (response) => response.json(),
  );
  expect(Object.keys(backup.books).some((id) => id.startsWith("v3-1:"))).toBe(
    true,
  );
  expect(Object.keys(backup.books).some((id) => id.startsWith("v4-1:"))).toBe(
    true,
  );
  expect(
    (
      await fetch(fixtureApp.url + "/api/reader/backup", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(backup),
      })
    ).status,
  ).toBe(200);
  await page.reload();
  await expect(page.locator(".epub-viewport iframe")).toHaveCount(1, {
    timeout: 30000,
  });
  report.checks.push(
    "Leitor abre deep links V3 e V4 com EPUB próprio de teste, navega, salva posição e aceita restauração do backup com os novos IDs; estado pessoal real não é usado",
  );
  expect(errors).toEqual([]);
  await writeFile(
    path.join(root, "design/verificacao-volumes-timeline.json"),
    JSON.stringify(report, null, 2) + "\n",
  );
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser.close();
  await fixtureApp?.close();
  await app.close();
  await rm(temp, { recursive: true, force: true });
}
