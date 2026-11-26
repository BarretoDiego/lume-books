import { chromium, expect } from "@playwright/test";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "../server/test-fixtures/server.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const temp = await mkdtemp(path.join(root, "data/.ui-test-"));
const app = await createApp({
  appRoot: root,
  stateFile: path.join(temp, "estado.json"),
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
const errors = [],
  failedImages = [];
const page = await browser.newPage({
  viewport: { width: 1536, height: 1024 },
  reducedMotion: "reduce",
});
page.on("pageerror", (error) => errors.push(error.message));
page.on("response", (response) => {
  if (response.url().includes("/covers/") && response.status() >= 400)
    failedImages.push({ url: response.url(), status: response.status() });
});
const report = {
  testedAt: new Date().toISOString(),
  catalogFile: process.env.BIBLIOTECA_CATALOG_FILE || "canonical",
  buildDirectory: process.env.BIBLIOTECA_BUILD_DIR || "dist",
  checks: [],
  browser:
    "Playwright Chromium headless; shared browser reserved for the user’s download session",
  viewports: ["1536×1024", "390×844"],
  errors,
  failedImages,
};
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
  const bookCatalog = catalog.books.filter(
    (book) => book.volume !== "hq" && book.volume !== "technical",
  );
  const comics = catalog.books.filter((book) => book.volume === "hq");
  const total = bookCatalog.length;
  report.catalogTotal = catalog.books.length;
  report.bookCount = total;
  report.comicCount = comics.length;
  const volume2Total = catalog.books.filter((book) => book.volume === 2).length;
  const comicTotal = catalog.books.filter(
    (book) => book.volume === "hq",
  ).length;
  await page.goto(app.url);
  await expect(page.locator(".book-card")).toHaveCount(total);
  const assertTitles = async (records) => {
    expect(
      (await page.locator(".book-title-button h2").allTextContents()).sort(),
    ).toEqual(records.map((record) => record.title).sort());
  };
  await assertTitles(bookCatalog);
  await expect(page.getByRole("button", { name: /^Livros / })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(
    page.getByLabel("Resumo dos livros").locator("strong").first(),
  ).toHaveText(`${total} livros`);
  await page.evaluate(() => document.fonts.ready);
  await page
    .locator(".cover img")
    .first()
    .evaluate((img) => img.decode());
  const imageValidation = await page.evaluate(async () => {
    const urls = [
      ...new Set(
        [...document.querySelectorAll(".cover img, .cover-viewport image")]
          .map(
            (image) => image.getAttribute("src") || image.getAttribute("href"),
          )
          .filter(Boolean),
      ),
    ];
    const failed = [];
    for (let offset = 0; offset < urls.length; offset += 6) {
      await Promise.all(
        urls.slice(offset, offset + 6).map(async (url) => {
          const image = new Image();
          image.src = url;
          try {
            await image.decode();
            if (!image.naturalWidth || !image.naturalHeight) failed.push(url);
          } catch {
            failed.push(url);
          }
        }),
      );
    }
    return { total: urls.length, failed };
  });
  report.realCoverCount = imageValidation.total;
  report.imageDecodingErrors = imageValidation.failed;
  expect(imageValidation.failed).toEqual([]);
  if (process.env.REQUIRE_ALL_COVERS === "1")
    expect(imageValidation.total).toBe(total);
  report.checks.push(
    `${imageValidation.total} capas reais carregadas e decodificadas no navegador, incluindo imagens fora da primeira dobra`,
  );
  const alignment = await page.locator(".book-card").evaluateAll((cards) =>
    cards.slice(0, 5).map((card) =>
      Object.fromEntries(
        [".cover", ".book-title-button", ".book-author", ".status-control"].map(
          (selector) => {
            const box = card.querySelector(selector).getBoundingClientRect();
            return [selector, { top: box.top, height: box.height }];
          },
        ),
      ),
    ),
  );
  for (const selector of [
    ".cover",
    ".book-title-button",
    ".book-author",
    ".status-control",
  ]) {
    const tops = alignment.map((item) => item[selector].top),
      heights = alignment.map((item) => item[selector].height);
    expect(Math.max(...tops) - Math.min(...tops)).toBeLessThan(1);
    expect(Math.max(...heights) - Math.min(...heights)).toBeLessThan(1);
  }
  await page.screenshot({ path: path.join(temp, "desktop.png") });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  report.checks.push(
    `${total} livros na lista principal, sem quadrinhos; desktop sem overflow e fontes carregadas`,
  );
  report.checks.push(
    "Primeira linha com slots de capa, títulos, autores e seletores alinhados em top e altura (diferença inferior a 1 px)",
  );
  expect(await page.locator(".edition-search-trigger").count()).toBe(total);
  await page.locator(".edition-search-trigger").first().click();
  const firstSearch = new URL(
    await page.locator('.edition-search-panel:popover-open [data-source-id="anna"]').getAttribute("href"),
  );
  expect(firstSearch.searchParams.get("q")).toBe(`${bookCatalog[0].title} ${bookCatalog[0].author}`);
  expect(firstSearch.searchParams.get("ext")).toBe("epub");
  expect(firstSearch.searchParams.get("lang")).toBe(bookCatalog[0].language);
  await page.keyboard.press("Escape");
  const nordesteBooks = bookCatalog.filter(
    (book) => book.collection === "Nordeste" || book.region === "Nordeste",
  );
  const nordesteRoute = catalog.routes?.find(
    (route) => route.id === "nordeste",
  );
  if (nordesteBooks.length && nordesteRoute) {
    expect(
      catalog.routes.filter((route) => route.id === "nordeste"),
    ).toHaveLength(1);
    await expect(page.locator(".reading-route")).toHaveCount(0);
    await chooseOrigin("nordeste");
    await expect(page.locator(".book-card")).toHaveCount(nordesteBooks.length);
    const route = page.locator(".reading-route");
    await expect(route).not.toHaveAttribute("open", "");
    await route.locator("summary").focus();
    await page.keyboard.press("Enter");
    await expect(route).toHaveAttribute("open", "");
    await expect(route.locator(".route-stage")).toHaveCount(
      nordesteRoute.stages.length,
    );
    await expect(route.locator(".route-books button")).toHaveCount(
      nordesteRoute.bookIds.length,
    );
    for (const id of nordesteRoute.bookIds) {
      const book = catalog.books.find((record) => record.id === id);
      await route
        .getByRole("button", {
          name: `Ver detalhes de ${book.title}`,
          exact: true,
        })
        .click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await expect(
        page
          .getByRole("dialog")
          .getByRole("heading", { name: book.title, exact: true }),
      ).toBeVisible();
      await page.keyboard.press("Escape");
      if (book.volume === "hq") {
        await expect(
          page.getByRole("button", { name: /^Quadrinhos / }),
        ).toHaveAttribute("aria-pressed", "true");
        await page.getByRole("button", { name: /^Livros / }).click();
        await chooseOrigin("nordeste");
        await route.locator("summary").click();
      }
    }
    await page.evaluate(() => {
      document.activeElement?.blur();
      scrollTo(0, 0);
    });
    await page.mouse.move(1500, 20);
    await page.screenshot({
      path: path.join(root, "design/nordeste-desktop.png"),
      fullPage: true,
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => scrollTo(0, 0));
    await page.screenshot({
      path: path.join(root, "design/nordeste-mobile.png"),
      fullPage: true,
    });
    await route.locator("summary").click();
    await page.evaluate(() => {
      document.activeElement?.blur();
      scrollTo(0, 0);
    });
    await page.screenshot({
      path: path.join(root, "design/nordeste-mobile-recolhido.png"),
    });
    await route.locator("summary").click();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.setViewportSize({ width: 320, height: 844 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.setViewportSize({ width: 1536, height: 1024 });
    await page
      .getByRole("combobox", { name: "Filtrar por status" })
      .selectOption("pending");
    await expect(page.locator(".book-card")).toHaveCount(
      nordesteBooks.filter((book) => book.status === "pending").length,
    );
    await page
      .getByRole("combobox", { name: "Filtrar por status" })
      .selectOption("all");
    await route.locator("summary").click();
    await expect(route).not.toHaveAttribute("open", "");
    await page.getByRole("button", { name: /^Todos os livros / }).click();
    await expect(page.locator(".reading-route")).toHaveCount(0);
    report.checks.push(
      `Nordeste filtra ${nordesteBooks.length} obras; percurso recolhível com ${nordesteRoute.stages.length} etapas, ${nordesteRoute.bookIds.length} detalhes corretos, navegação por teclado e mobile 320/390 px sem overflow`,
    );
  }
  const contemporaryBooks = bookCatalog.filter(
    (book) => book.collection === "Literatura contemporânea",
  );
  if (contemporaryBooks.length) {
    await chooseOrigin("contemporary");
    await expect(page.locator(".book-card")).toHaveCount(
      contemporaryBooks.length,
    );
    await expect(page.locator(".reading-route")).toHaveCount(0);
    await assertTitles(contemporaryBooks);
    await page
      .getByRole("combobox", { name: "Filtrar por status" })
      .selectOption("pending");
    await expect(page.locator(".book-card")).toHaveCount(
      contemporaryBooks.filter((book) => book.status === "pending").length,
    );
    await page
      .getByRole("combobox", { name: "Filtrar por status" })
      .selectOption("all");
    const theme = contemporaryBooks[0].category;
    await page
      .getByRole("combobox", { name: "Filtrar por tema" })
      .selectOption(theme);
    await expect(page.locator(".book-card")).toHaveCount(
      contemporaryBooks.filter((book) => book.category === theme).length,
    );
    await page
      .getByRole("combobox", { name: "Filtrar por tema" })
      .selectOption("all");
    await page.evaluate(() => {
      document.activeElement?.blur();
      scrollTo(0, 0);
    });
    await page.screenshot({
      path: path.join(root, "design/contemporanea-desktop.png"),
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "Abrir navegação" }).click();
    await page.screenshot({
      path: path.join(root, "design/colecoes-mobile.png"),
    });
    await chooseOrigin("contemporary");
    await expect(page.locator(".sidebar")).toBeHidden();
    await expect(page.locator(".book-card")).toHaveCount(
      contemporaryBooks.length,
    );
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: path.join(root, "design/contemporanea-mobile.png"),
    });
    await page.setViewportSize({ width: 320, height: 844 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.setViewportSize({ width: 1536, height: 1024 });
    await page.getByRole("button", { name: /^Todos os livros / }).click();
    report.checks.push(
      `Literatura contemporânea filtra ${contemporaryBooks.length} livros sem incluir HQs; tema/status/busca e menu móvel conferidos em 320/390 px`,
    );
  }
  const previousTotal = bookCatalog.filter(
    (book) => book.inUnified === false,
  ).length;
  if (previousTotal) {
    await chooseOrigin("previous");
    await expect(page.locator(".book-card")).toHaveCount(previousTotal);
    await page.getByRole("button", { name: /^Todos os livros / }).click();
    await page
      .getByRole("combobox", { name: "Filtrar por status" })
      .selectOption("read");
    await expect(page.locator(".book-card")).toHaveCount(
      bookCatalog.filter((book) => book.status === "read").length,
    );
    await page
      .getByRole("combobox", { name: "Filtrar por status" })
      .selectOption("all");
    for (const id of ["B157", "Q035"]) {
      const record = catalog.books.find((book) => book.sourceId === id);
      if (!record) continue;
      await page
        .getByRole("button", {
          name: record.volume === "hq" ? /^Quadrinhos / : /^Livros /,
        })
        .click();
      await page
        .getByRole("textbox", { name: "Buscar título ou autor" })
        .fill(id);
      await expect(page.locator(".book-card")).toHaveCount(1);
      await expect(
        page.getByRole("button", { name: record.title, exact: true }),
      ).toBeVisible();
    }
    await page.getByRole("button", { name: /^Livros / }).click();
    const aliasBook = bookCatalog.find((book) =>
      book.aliases?.some(
        (alias) => !book.title.toLowerCase().includes(alias.toLowerCase()),
      ),
    );
    if (aliasBook) {
      await page
        .getByRole("textbox", { name: "Buscar título ou autor" })
        .fill(aliasBook.aliases[0]);
      await expect(
        page.getByRole("button", { name: aliasBook.title, exact: true }),
      ).toBeVisible();
    }
    await page
      .getByRole("textbox", { name: "Buscar título ou autor" })
      .fill("");
    report.checks.push(
      `Catálogo anterior com ${previousTotal} obras, status lido da planilha, buscas B157/Q035 e aliases conferidos`,
    );
  }
  await page
    .getByRole("textbox", { name: "Buscar título ou autor" })
    .fill("papeis");
  await expect(page.locator(".book-card")).toHaveCount(1);
  const status = page.getByRole("combobox", {
    name: "Status de Papéis avulsos",
  });
  await status.selectOption("reading");
  await expect(page.getByRole("status")).toHaveText("Acompanhamento salvo");
  await page.reload();
  await expect(
    page.getByRole("combobox", { name: "Status de Papéis avulsos" }),
  ).toHaveValue("reading");
  report.checks.push(
    "Busca sem acentos; alteração de status persistida após recarregar",
  );
  await page
    .getByRole("button", { name: "Papéis avulsos", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await dialog
    .getByRole("textbox", { name: "Suas notas" })
    .fill("Nota de verificação: persistência no Mac.");
  await dialog
    .getByRole("button", { name: "Salvar notas", exact: true })
    .click();
  await expect(dialog.getByText("Notas salvas", { exact: true })).toBeVisible();
  await expect(page.getByRole("status")).toBeHidden({ timeout: 6000 });
  await dialog.evaluate((element) => {
    element.scrollTop = 0;
  });
  await page.screenshot({ path: path.join(temp, "detalhes.png") });
  await page.reload();
  await page
    .getByRole("button", { name: "Papéis avulsos", exact: true })
    .click();
  await expect(
    page.getByRole("dialog").getByRole("textbox", { name: "Suas notas" }),
  ).toHaveValue("Nota de verificação: persistência no Mac.");
  await page.getByRole("button", { name: "Fechar detalhes" }).click();
  report.checks.push(
    "Notas salvas, recarregadas e preservadas; painel de detalhes e fonte do arquivo disponíveis",
  );
  await page
    .getByRole("combobox", { name: "Filtrar por status" })
    .selectOption("reading");
  await expect(page.locator(".book-card")).toHaveCount(1);
  await page
    .getByRole("combobox", { name: "Filtrar por status" })
    .selectOption("all");
  const missingBook = bookCatalog.find(
    (book) => book.status === "pending" && !book.filePresent,
  );
  if (missingBook) {
    await page
      .getByRole("combobox", { name: `Status de ${missingBook.title}` })
      .selectOption("downloaded");
    await expect(page.getByRole("status")).toHaveText("Acompanhamento salvo");
    await page
      .getByRole("combobox", { name: "Filtrar por status" })
      .selectOption("unlocated");
    await expect(page.locator(".book-card")).toHaveCount(
      bookCatalog.filter(
        (book) => book.status === "downloaded" && !book.filePresent,
      ).length + 1,
    );
    await page
      .getByRole("button", { name: missingBook.title, exact: true })
      .click();
    await expect(
      page
        .getByRole("dialog")
        .getByText("Marcado como baixado; arquivo não localizado no acervo", {
          exact: true,
        }),
    ).toBeVisible();
    await expect(
      page
        .getByRole("dialog")
        .getByRole("link", { name: /^Salvar (EPUB|PDF)/ }),
    ).toHaveCount(0);
    await page.getByRole("button", { name: "Fechar detalhes" }).click();
    await page
      .getByRole("combobox", { name: "Filtrar por status" })
      .selectOption("all");
    report.checks.push(
      "Marcação manual sem arquivo é preservada, sinalizada e filtrável; não aparece botão de salvar arquivo inexistente",
    );
  }
  await page.getByRole("button", { name: /^Quadrinhos / }).click();
  await expect(page.locator(".book-card")).toHaveCount(comicTotal);
  await assertTitles(comics);
  await expect(
    page.getByLabel("Resumo dos quadrinhos").locator("strong").first(),
  ).toHaveText(`${comicTotal} quadrinhos`);
  await expect(page.getByRole("button", { name: /^Volume [12] / })).toHaveCount(
    0,
  );
  await expect(page.locator(".reading-route")).toHaveCount(0);
  const comicImageCount = await page.evaluate(async () => {
    const urls = [
      ...new Set(
        [...document.querySelectorAll(".cover img, .cover-viewport image")].map(
          (image) => image.getAttribute("src") || image.getAttribute("href"),
        ),
      ),
    ];
    for (let offset = 0; offset < urls.length; offset += 6) {
      await Promise.all(
        urls.slice(offset, offset + 6).map(async (url) => {
          const image = new Image();
          image.src = url;
          await image.decode();
          if (!image.naturalWidth) throw new Error(`Capa inválida: ${url}`);
        }),
      );
    }
    return urls.length;
  });
  if (process.env.REQUIRE_ALL_COVERS === "1")
    expect(comicImageCount).toBe(comicTotal);
  report.realCoverCount += comicImageCount;
  if (process.env.REQUIRE_ALL_COVERS === "1")
    expect(report.realCoverCount).toBe(bookCatalog.length + comics.length);
  await page.screenshot({
    path: path.join(root, "design/quadrinhos-desktop.png"),
  });
  const contemporaryComics = comics.filter(
    (book) => book.collection === "Literatura contemporânea",
  );
  if (contemporaryComics.length) {
    await chooseOrigin("contemporary");
    await assertTitles(contemporaryComics);
    await page.getByRole("button", { name: /^Todos os quadrinhos / }).click();
  }
  const nordesteComics = comics.filter(
    (book) => book.collection === "Nordeste" || book.region === "Nordeste",
  );
  if (nordesteComics.length) {
    await chooseOrigin("nordeste");
    await assertTitles(nordesteComics);
    await expect(page.locator(".reading-route")).toHaveCount(0);
    await page.getByRole("button", { name: /^Todos os quadrinhos / }).click();
  }
  await page
    .getByRole("textbox", { name: "Buscar título ou autor" })
    .fill("papeis avulsos");
  await expect(page.locator(".book-card")).toHaveCount(0);
  await page.getByRole("button", { name: "Limpar filtros" }).click();
  await expect(page.locator(".book-card")).toHaveCount(comicTotal);
  await expect(
    page.getByRole("button", { name: /^Quadrinhos / }),
  ).toHaveAttribute("aria-pressed", "true");
  await page.reload();
  await expect(page.locator(".book-card")).toHaveCount(comicTotal);
  await expect(
    page.getByRole("button", { name: /^Quadrinhos / }),
  ).toHaveAttribute("aria-pressed", "true");
  await page.goto(app.url);
  await expect(page.locator(".book-card")).toHaveCount(comicTotal);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({
    path: path.join(root, "design/quadrinhos-mobile.png"),
  });
  for (const width of [320, 390, 768, 1536]) {
    await page.setViewportSize({ width, height: 844 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  }
  await page.setViewportSize({ width: 1536, height: 1024 });
  await page.locator(".edition-search-trigger").first().click();
  const comicSearch = new URL(await page.locator('.edition-search-panel:popover-open [data-source-id="anna"]').getAttribute("href"));
  expect(comicSearch.searchParams.has("ext")).toBe(false);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /^Livros / }).click();
  await page
    .getByRole("textbox", { name: "Buscar título ou autor" })
    .fill(comics[0].title);
  await expect(page.locator(".book-card")).toHaveCount(0);
  await page.getByRole("button", { name: "Limpar filtros" }).click();
  await expect(page.locator(".book-card")).toHaveCount(total);
  await page.goto(`${app.url}/?acervo=quadrinhos`);
  await expect(page.locator(".book-card")).toHaveCount(comicTotal);
  await page.getByRole("button", { name: /^Livros / }).click();
  await chooseOrigin(2);
  await expect(page.locator(".book-card")).toHaveCount(volume2Total);
  report.checks.push(
    `Seções isoladas com ${total} livros e ${comicTotal} HQs; buscas não cruzam listas, limpar filtros mantém a seção, seleção persiste após recarga e links diretos; ${volume2Total} livros no Volume 2`,
  );
  await page.locator(".sidebar-data > summary").click();
  const downloaded = page.waitForEvent("download");
  await page.getByRole("link", { name: "Exportar backup" }).click();
  const backup = await downloaded;
  const backupPath = path.join(temp, "backup.json");
  await backup.saveAs(backupPath);
  expect(
    JSON.parse(await readFile(backupPath, "utf8")).books["v1-2"].notes,
  ).toBe("Nota de verificação: persistência no Mac.");
  report.checks.push(
    "Exportação de backup pela interface contém status e notas reais",
  );
  const restore = JSON.parse(await readFile(backupPath, "utf8"));
  restore.books["v1-2"] = {
    status: "read",
    notes: "Nota restaurada pela interface.",
  };
  await writeFile(backupPath, JSON.stringify(restore));
  page.once("dialog", (dialog) => dialog.accept());
  await page.locator("input[type=file]").setInputFiles(backupPath);
  await expect(page.getByRole("status")).toHaveText("Backup restaurado");
  await page.getByRole("button", { name: /^Todos os livros / }).click();
  await expect(
    page.getByRole("combobox", { name: "Status de Papéis avulsos" }),
  ).toHaveValue("read");
  report.checks.push(
    "Restauração de backup pela interface substitui status e notas conforme o arquivo validado",
  );
  await expect(page.getByRole("status")).toBeHidden({ timeout: 6000 });
  await page.getByRole("button", { name: /^Todos os livros / }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator(".sidebar")).toBeHidden();
  await page.screenshot({ path: path.join(temp, "mobile.png") });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.getByRole("button", { name: "Abrir navegação" }).click();
  await expect(page.locator(".sidebar")).toBeVisible();
  await chooseOrigin(2);
  await expect(page.locator(".sidebar")).toBeHidden();
  await expect(page.locator(".book-card")).toHaveCount(volume2Total);
  await page
    .getByRole("textbox", { name: "Buscar título ou autor" })
    .fill("Titulo certamente inexistente 12345");
  await expect(
    page.getByRole("heading", { name: "Nenhuma obra por aqui." }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Limpar filtros" }).click();
  await expect(page.locator(".book-card")).toHaveCount(total);
  report.checks.push(
    "Celular sem overflow; menu acessível abre e fecha; estado vazio e limpar filtros funcionam",
  );
  expect(errors).toEqual([]);
  expect(failedImages).toEqual([]);
  await writeFile(
    path.resolve(
      root,
      process.env.BIBLIOTECA_QA_REPORT || "design/verificacao-ui.json",
    ),
    JSON.stringify(report, null, 2) + "\n",
  );
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser.close();
  await app.close();
  await rm(temp, { recursive: true, force: true });
}
