import { chromium, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import JSZip from "jszip";
import { createApp } from "../server/index.mjs";
import { startSyncServer, SyncStore } from "../server/sync.mjs";
const root = path.resolve(import.meta.dirname, "..");
const temp = await mkdtemp(path.join(os.tmpdir(), "import-ui-"));
await mkdir(path.join(temp, "_catalogo"));
await writeFile(
  path.join(temp, "_catalogo/biblioteca-unificada.json"),
  JSON.stringify({
    version: 1,
    books: [
      {
        id: "v1-1",
        number: 1,
        volume: 1,
        title: "Livro existente",
        author: "Outra Autora",
        initialStatus: "pending",
      },
    ],
  }),
);
await writeFile(
  path.join(temp, "_catalogo/downloads.json"),
  JSON.stringify({ version: 1, items: [] }),
);
const z = new JSZip();
z.file("mimetype", "application/epub+zip");
z.file(
  "META-INF/container.xml",
  '<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>',
);
z.file(
  "book.opf",
  '<package xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>Livro de Teste</dc:title><dc:creator>Pessoa Autora</dc:creator><dc:language>pt-BR</dc:language></metadata><manifest><item id="text" href="chapter.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="text"/></spine></package>',
);
z.file(
  "chapter.xhtml",
  '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Capítulo</title></head><body><h1>Um livro para testar</h1><p>Este é um EPUB criado para conferir a importação, a organização e a leitura.</p></body></html>',
);
const bytes = await z.generateAsync({ type: "nodebuffer" });
let app, proxy, browser;
const source = http.createServer((req, res) => {
  if (req.url === "/bad") {
    res.statusCode = 503;
    res.end("Offline");
  } else if (req.url === "/good.epub") {
    res.setHeader("Content-Type", "application/epub+zip");
    res.end(bytes);
  } else {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end(
      '<h1>Livro de Teste</h1><meta name="author" content="Pessoa Autora"><a class="js-download-link" href="/bad">Servidor indisponível</a><a class="js-download-link" href="/good.epub">Servidor disponível</a>',
    );
  }
});
await new Promise((r) => source.listen(0, "127.0.0.1", r));
try {
  const policy = async (value) => {
    const u = new URL(value);
    if (u.hostname !== "library.test") throw new Error("Not a fixture source");
    return { url: u, address: "127.0.0.1", family: 4 };
  };
  app = await createApp({
    appRoot: root,
    libraryRoot: temp,
    stateFile: path.join(temp, "state.json"),
    port: 0,
    quiet: true,
    buildDir: process.env.BIBLIOTECA_BUILD_DIR || "dist",
    importOptions: { policy, render: null },
  });
  proxy = await startSyncServer({
    store: new SyncStore(path.join(temp, "sync.json")),
    config: { username: "test-owner", password: "fixture-password" },
    host: "127.0.0.1",
    port: 0,
    proxyTarget: app.url,
  });
  const base = "http://127.0.0.1:" + proxy.port;
  for (const method of ["GET", "POST"]) {
    const r = await fetch(base + "/api/imports", { method });
    expect(r.status).toBe(403);
  }
  browser = await chromium.launch({
    headless: true,
    executablePath:
      process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ||
      "~/Library/Caches/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-mac-arm64/chrome-headless-shell",
  });
  const context = await browser.newContext({
    httpCredentials: { username: "test-owner", password: "fixture-password" },
    viewport: { width: 1440, height: 1000 },
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(base + "/admin");
  await page.locator(".import-panel > summary").click();
  await page
    .getByLabel("Link da página ou do arquivo", { exact: true })
    .fill(`http://library.test:${source.address().port}/page`);
  await page
    .getByRole("button", { name: "Adicionar e baixar", exact: true })
    .click();
  await expect(page.locator(".import-job.completed")).toHaveCount(1, {
    timeout: 20000,
  });
  await expect(page.locator(".import-job")).toContainText("Livro de Teste");
  await page.locator(".import-attempts > summary").click();
  await expect(page.locator(".import-attempts li")).toHaveCount(2);
  await expect(page.locator(".import-attempts li").first()).toContainText(
    "503",
  );
  await expect(
    page.locator(".book-card").filter({ hasText: "Livro de Teste" }),
  ).toHaveCount(1);
  const href = await page
    .getByRole("link", { name: "Baixar arquivo salvo", exact: true })
    .getAttribute("href");
  const download = await fetch(base + href);
  expect(download.status).toBe(200);
  expect(Buffer.from(await download.arrayBuffer()).equals(bytes)).toBe(true);
  await mkdir(path.join(root, "design"), { recursive: true });
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.locator(".import-panel").scrollIntoViewIfNeeded();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: path.join(root, "design/import-" + width + ".png"),
    });
  }
  await page.reload();
  await page.locator(".import-panel > summary").click();
  await expect(page.locator(".import-job.completed")).toHaveCount(1);
  expect(errors).toEqual([]);
  const manifest = JSON.parse(
    await readFile(path.join(temp, "_catalogo/importados-web.json"), "utf8"),
  );
  expect(manifest.items).toHaveLength(1);
  expect(manifest.books).toHaveLength(1);
  const report = {
    checkedAt: new Date().toISOString(),
    sequentialFallback: true,
    localFileVerified: true,
    persisted: true,
    publicImportBlocked: true,
    viewports: [1440, 390, 320],
    errors,
  };
  await writeFile(
    path.join(root, "design/import-verificacao.json"),
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify(report));
} finally {
  await browser?.close();
  await proxy?.close();
  await app?.close();
  await new Promise((r) => source.close(r));
  await rm(temp, { recursive: true, force: true });
}
