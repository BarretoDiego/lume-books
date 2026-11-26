import { chromium, expect } from "@playwright/test";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import JSZip from "jszip";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "../server/test-fixtures/server.mjs";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const temp = await mkdtemp(path.join(root, "data/.reader-test-"));
const app = await createApp({
  appRoot: root,
  stateFile: path.join(temp, "estado.json"),
  readerStateFile: path.join(temp, "leitura.json"),
  port: 0,
  quiet: true,
  buildDir: process.env.BIBLIOTECA_BUILD_DIR || "dist-reader-qa",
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
let fixtureApp;
const page = await browser.newPage({
  viewport: { width: 1536, height: 1024 },
  reducedMotion: "reduce",
});
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const report = {
  testedAt: new Date().toISOString(),
  checks: [],
  errors,
  realBooks: [],
  screenshots: [],
};
const checkpoint = (message) => {
  report.checks.push(message);
  console.log(message);
};
const capture = async (name) => {
  if (await page.locator(".reader-save-state").count())
    await expect(page.locator(".reader-save-state")).toContainText(
      "Salvo na biblioteca",
      { timeout: 10000 },
    );
  await page.screenshot({ path: path.join(root, "design", name) });
  report.screenshots.push(name);
};
const reader = () => page.getByRole("dialog", { name: /^Leitor de / });
const waitReady = async () => {
  await expect(page.locator(".reader-loading")).toHaveCount(0, {
    timeout: 30000,
  });
  await expect(page.locator(".epub-viewport iframe")).toHaveCount(1, {
    timeout: 15000,
  });
  await expect(page.locator(".reader-error")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Próxima página", exact: true }),
  ).toBeEnabled();
};
const open = async (id) => {
  await page.goto(app.url + `/?acervo=livros&ler=${id}`);
  await waitReady();
  report.realBooks.push(id);
};
const setRange = async (label, value) => {
  await page
    .getByRole("slider", { name: label, exact: true })
    .evaluate((el, value) => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      ).set.call(el, String(value));
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    }, value);
};
try {
  await page.goto(app.url + "/?acervo=livros");
  await page
    .getByRole("button", { name: "Ler Papéis avulsos", exact: true })
    .click();
  await waitReady();
  report.realBooks.push("v1-2");
  await expect(page.locator("iframe")).toHaveAttribute(
    "sandbox",
    "allow-same-origin",
  );
  checkpoint("EPUB real aberto pelo catálogo; iframe sem permissão de scripts");
  await page.getByRole("button", { name: "Sumário", exact: true }).click();
  const chapter = page
    .locator(".reader-toc-entry")
    .filter({ hasText: /Teoria do medalhão/i })
    .first();
  await expect(chapter).toBeVisible();
  await chapter.click();
  await page
    .getByRole("button", { name: "Fechar painel", exact: true })
    .click();
  await expect
    .poll(async () => page.locator(".reader-page-controls").innerText())
    .toMatch(/medalhão/i);
  await page
    .getByRole("button", { name: "Ajustes de leitura", exact: true })
    .click();
  await page.getByRole("button", { name: "Noturno", exact: true }).click();
  await setRange("Tamanho da fonte", 26);
  await setRange("Altura das linhas", 1.9);
  await page.getByLabel("Fonte", { exact: true }).selectOption("sans");
  await expect(reader()).toHaveAttribute("data-theme", "night");
  await page
    .getByRole("button", { name: "Fechar painel", exact: true })
    .click();
  await expect
    .poll(async () =>
      page
        .frameLocator(".epub-viewport iframe")
        .locator("body")
        .evaluate((el) => getComputedStyle(el).fontSize),
    )
    .toBe("26px");
  await expect
    .poll(async () =>
      page
        .frameLocator(".epub-viewport iframe")
        .locator("body")
        .evaluate((el) => getComputedStyle(el).backgroundColor),
    )
    .toBe("rgb(25, 35, 45)");
  await capture("reader-desktop-night.png");
  checkpoint(
    "Sumário, tema noturno, fonte e tamanho aplicados ao texto real do EPUB",
  );
  await page
    .getByRole("button", { name: "Marcar esta página", exact: true })
    .click();
  await expect(
    page.getByRole("button", {
      name: "Remover marcador desta página",
      exact: true,
    }),
  ).toBeVisible();
  await page
    .frameLocator(".epub-viewport iframe")
    .locator("body")
    .evaluate((body) => {
      const walker = body.ownerDocument.createTreeWalker(
        body,
        NodeFilter.SHOW_TEXT,
      );
      let node;
      while ((node = walker.nextNode())) {
        if (
          node.textContent.trim().length > 60 &&
          node.parentElement?.closest("p")
        )
          break;
      }
      if (!node) throw new Error("Texto de seleção não encontrado");
      const range = body.ownerDocument.createRange();
      range.setStart(node, 0);
      range.setEnd(node, Math.min(45, node.textContent.length));
      const selection = body.ownerDocument.defaultView.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      body.ownerDocument.dispatchEvent(new Event("selectionchange"));
    });
  await expect(
    page.getByRole("region", { name: "Texto selecionado" }),
  ).toBeVisible({ timeout: 5000 });
  await page.getByRole("button", { name: "Anotar", exact: true }).click();
  await page
    .getByLabel("Sua anotação", { exact: true })
    .fill("Minha anotação de verificação.");
  await page
    .getByRole("button", { name: "Salvar destaque e nota", exact: true })
    .click();
  await expect(page.locator(".reader-mark")).toHaveCount(2);
  await expect(
    page
      .locator(".reader-mark")
      .filter({ hasText: "Minha anotação de verificação." }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Fechar painel", exact: true })
    .click();
  await expect
    .poll(async () => {
      const d = await (
        await fetch(app.url + "/api/reader/books/v1-2?index=0")
      ).json();
      return d.reading.annotations.length;
    })
    .toBe(2);
  await expect(page.locator(".reader-highlight rect").first()).toBeAttached();
  await capture("reader-highlight.png");
  checkpoint(
    "Seleção real do EPUB gera destaque com nota e marcador, persistidos no servidor",
  );
  await page
    .getByRole("button", { name: "Buscar no livro", exact: true })
    .click();
  await page
    .getByLabel("Palavra ou expressão", { exact: true })
    .fill("medalhão");
  await page
    .getByRole("button", { name: "Pesquisar no EPUB", exact: true })
    .click();
  await expect(page.locator(".reader-search-results li").first()).toBeVisible({
    timeout: 30000,
  });
  await page.locator(".reader-search-results button").first().click();
  await page
    .getByRole("button", { name: "Fechar painel", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Próxima página", exact: true })
    .click();
  await expect
    .poll(async () => {
      const d = await (
        await fetch(app.url + "/api/reader/books/v1-2?index=0")
      ).json();
      return d.reading.position?.cfi || "";
    })
    .toMatch(/^epubcfi/);
  await page
    .getByRole("button", { name: "Voltar à biblioteca", exact: true })
    .click();
  await expect(reader()).toHaveCount(0);
  const saved = await (
    await fetch(app.url + "/api/reader/books/v1-2?index=0")
  ).json();
  await page
    .getByRole("button", { name: "Ler Papéis avulsos", exact: true })
    .click();
  await waitReady();
  await expect(reader()).toHaveAttribute("data-theme", "night");
  await expect
    .poll(async () => {
      const d = await (
        await fetch(app.url + "/api/reader/books/v1-2?index=0")
      ).json();
      return d.reading.position?.cfi;
    })
    .toBe(saved.reading.position.cfi);
  await page
    .getByRole("button", { name: "Marcadores e destaques", exact: true })
    .click();
  await expect(page.locator(".reader-mark")).toHaveCount(2);
  await capture("reader-annotations.png");
  await page
    .getByRole("button", { name: "Fechar painel", exact: true })
    .click();
  checkpoint(
    "Busca, navegação e retomada preservam posição, preferências e anotações ao reabrir",
  );
  await page
    .getByRole("button", { name: "Ajustes de leitura", exact: true })
    .click();
  await page.getByRole("button", { name: "Sépia", exact: true }).click();
  await page
    .getByLabel("Modo de leitura", { exact: true })
    .selectOption("scrolled-doc");
  await expect(reader()).toHaveAttribute("data-flow", "scrolled-doc");
  await page
    .getByRole("button", { name: "Fechar painel", exact: true })
    .click();
  await page.setViewportSize({ width: 390, height: 844 });
  await capture("reader-mobile.png");
  for (const width of [320, 390, 768]) {
    await page.setViewportSize({ width, height: 844 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    expect(
      await page
        .locator(".epub-reader")
        .evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page
    .getByRole("button", { name: "Ajustes de leitura", exact: true })
    .click();
  await capture("reader-mobile-settings.png");
  await page
    .getByLabel("Modo de leitura", { exact: true })
    .selectOption("paginated");
  await page
    .getByRole("button", { name: "Fechar painel", exact: true })
    .click();
  await page.getByRole("button", { name: "Modo de foco", exact: true }).click();
  await expect(page.locator(".reader-header")).toBeHidden();
  await page
    .getByRole("button", { name: "Mostrar controles", exact: true })
    .click();
  checkpoint(
    "Rolagem, paginação, modo de foco e ajustes funcionam em320/390/768px sem overflow",
  );
  const backup = await (await fetch(app.url + "/api/reader/backup")).json();
  expect(Object.keys(backup.books).length).toBe(1);
  expect(backup.settings.fontSize).toBe(26);
  backup.settings.theme = "forest";
  backup.settings.fontSize = 22;
  const readerBackupPath = path.join(temp, "reader-backup.json");
  await writeFile(readerBackupPath, JSON.stringify(backup));
  await page
    .getByRole("button", { name: "Ajustes de leitura", exact: true })
    .click();
  page.once("dialog", (dialog) => dialog.accept());
  await page.locator(".reader-import input").setInputFiles(readerBackupPath);
  await waitReady();
  await expect(reader()).toHaveAttribute("data-theme", "forest");
  await expect
    .poll(
      async () =>
        (await (await fetch(app.url + "/api/reader/books/v1-2?index=0")).json())
          .settings.fontSize,
    )
    .toBe(22);
  checkpoint(
    "Backup restaurado pela interface recupera ajustes e marcações sem sobrescrita pela sessão anterior",
  );
  await page
    .getByRole("button", { name: "Voltar à biblioteca", exact: true })
    .click();
  await expect(reader()).toHaveCount(0);
  await page.setViewportSize({ width: 1536, height: 1024 });
  for (const id of ["v1-3", "v1-5", "v1-33", "v1-34"]) {
    await open(id);
    await expect(
      page.frameLocator(".epub-viewport iframe").locator("body"),
    ).toBeVisible();
    await page.getByRole("button", { name: "Sumário", exact: true }).click();
    await expect(page.locator(".reader-toc-entry").first()).toBeVisible();
    await page
      .locator(".reader-toc-entry")
      .nth(Math.min(2, (await page.locator(".reader-toc-entry").count()) - 1))
      .click();
    await page
      .getByRole("button", { name: "Fechar painel", exact: true })
      .click();
    await expect(page.locator(".reader-error")).toHaveCount(0);
    await page
      .getByRole("button", { name: "Voltar à biblioteca", exact: true })
      .click();
  }
  checkpoint(
    "Quatro EPUBs adicionais reais abertos e navegados, incluindo metadados/HTML fora do padrão",
  );
  const fixtureRoot = path.join(temp, "library");
  await mkdir(path.join(fixtureRoot, "_catalogo"), { recursive: true });
  await mkdir(path.join(fixtureRoot, "livros"), { recursive: true });
  const zip = new JSZip();
  zip.file("mimetype", "application/epub+zip", { compression: "STORE" });
  zip.file(
    "META-INF/container.xml",
    '<?xml version="1.0"?><container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="OEBPS/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
  );
  zip.file(
    "OEBPS/book.opf",
    '<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">reader-fixture</dc:identifier><dc:title>Leitura de verificação</dc:title><dc:language>pt</dc:language></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="chapter"/></spine></package>',
  );
  zip.file(
    "OEBPS/nav.xhtml",
    '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Sumário</title></head><body><nav epub:type="toc"><ol><li><a href="chapter.xhtml">Leitura de verificação</a></li></ol></nav></body></html>',
  );
  zip.file(
    "OEBPS/chapter.xhtml",
    '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Leitura de verificação</title><meta http-equiv="refresh" content="0;url=https://blocked-reader.invalid"/><script>window.parent.__readerEscape=true;</script></head><body><h1>Leitura de verificação</h1><iframe src="https://blocked-reader.invalid"/><form><input/></form><p onclick="window.parent.__readerEscape=true">Texto de teste próprio, para conferir o isolamento do livro.</p><img src="https://blocked-reader.invalid/image.png" alt=""/>' +
      Array.from(
        { length: 70 },
        (_, i) =>
          `<p>Parágrafo${i + 1}. Esta página foi escrita para verificar navegação, tipografia e transições. A leitura continua com espaço e clareza.</p>`,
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
      books: [
        {
          id: "v1-999",
          number: 999,
          volume: 1,
          title: "Leitura de verificação",
          author: "Teste local",
          language: "pt",
          initialStatus: "pending",
        },
      ],
    }),
  );
  await writeFile(
    path.join(fixtureRoot, "_catalogo/downloads.json"),
    JSON.stringify({
      version: 1,
      items: [{ id: "v1-999", path: "livros/teste.epub" }],
    }),
  );
  fixtureApp = await createApp({
    appRoot: root,
    libraryRoot: fixtureRoot,
    catalogFile: path.join(fixtureRoot, "_catalogo/biblioteca-unificada.json"),
    stateFile: path.join(temp, "fixture-estado.json"),
    readerStateFile: path.join(temp, "fixture-leitura.json"),
    buildDir: process.env.BIBLIOTECA_BUILD_DIR || "dist-reader-qa",
    port: 0,
    quiet: true,
  });
  await page.goto(fixtureApp.url + "/?ler=v1-999");
  await waitReady();
  const fixtureBody = page
    .frameLocator(".epub-viewport iframe")
    .locator("body");
  await expect(fixtureBody.locator("script,iframe,form,[onclick]")).toHaveCount(
    0,
  );
  expect(await page.evaluate(() => window.__readerEscape)).toBeUndefined();
  await expect(page.locator(".epub-viewport iframe")).toHaveAttribute(
    "sandbox",
    "allow-same-origin",
  );
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page
    .getByRole("button", { name: "Próxima página", exact: true })
    .click();
  await expect
    .poll(() =>
      page.locator(".reader-paper").evaluate((el) => el.getAnimations().length),
    )
    .toBeGreaterThan(0);
  await page
    .locator(".reader-paper")
    .evaluate((el) =>
      Promise.all(el.getAnimations().map((animation) => animation.finished)),
    );
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page
    .getByRole("button", { name: "Próxima página", exact: true })
    .click();
  expect(
    await page
      .locator(".reader-paper")
      .evaluate((el) => el.getAnimations().length),
  ).toBe(0);
  checkpoint(
    "Conteúdo ativo removido e iframe isolado; transição real funciona e respeita movimento reduzido",
  );
  expect((await app.store.read()).books).toEqual({});
  expect(errors).toEqual([]);
  report.readerDataIsolated = true;
  await writeFile(
    path.join(root, "design/verificacao-leitor.json"),
    JSON.stringify(report, null, 2) + "\n",
  );
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  report.failure = error.message;
  await capture("reader-error.png").catch(() => {});
  await writeFile(
    path.join(root, "design/verificacao-leitor-falha.json"),
    JSON.stringify(report, null, 2) + "\n",
  );
  console.log(JSON.stringify(report, null, 2));
  throw error;
} finally {
  await browser.close();
  await fixtureApp?.close();
  await app.close();
  await rm(temp, { recursive: true, force: true });
}
