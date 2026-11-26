import { chromium, expect } from "@playwright/test";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  copyFile,
  stat,
} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";
import { createApp } from "../server/test-fixtures/server.mjs";
import { startSyncServer, SyncStore } from "../server/sync.mjs";
import { passwordConfiguration } from "../server/web-auth.mjs";
const root = path.resolve(import.meta.dirname, ".."),
  libraryRoot = path.dirname(root),
  output = await mkdtemp(path.join(os.tmpdir(), "biblioteca-pwa-"));
const library = path.join(output, "library");
await mkdir(path.join(library, "_catalogo"), { recursive: true });
await mkdir(path.join(library, "livros"));
const manifest = JSON.parse(
  await readFile(path.join(libraryRoot, "_catalogo/downloads.json")),
).items;
const epub =
  manifest.find((r) => r.id === "v1-2" && r.path.endsWith(".epub")) ||
  manifest.find((r) => r.path.endsWith(".epub"));
const pdf = manifest
  .filter((r) => r.path.endsWith(".pdf"))
  .sort((a, b) => a.sizeBytes - b.sizeBytes)[0];
expect(epub).toBeTruthy();
expect(pdf).toBeTruthy();
const items = [];
for (const [id, source, format] of [
  ["v9-1", epub, "epub"],
  ["v9-2", pdf, "pdf"],
]) {
  const sourcePath = path.join(libraryRoot, source.path),
    bytes = await readFile(sourcePath),
    file = "livros/" + id + "." + format;
  await copyFile(sourcePath, path.join(library, file));
  items.push({
    id,
    path: file,
    language: "pt-BR",
    sha256: createHash("sha256").update(bytes).digest("hex"),
  });
}
await writeFile(
  path.join(library, "_catalogo/biblioteca-unificada.json"),
  JSON.stringify({
    version: 1,
    books: [
      {
        id: "v9-1",
        number: 1,
        volume: 9,
        title: "Livro de teste",
        author: "Autoria de teste",
        language: "pt-BR",
        initialNotes: "Preservar nota inicial",
      },
      {
        id: "v9-2",
        number: 2,
        volume: 9,
        title: "Manual em PDF",
        author: "Fonte de teste",
        language: "pt-BR",
      },
    ],
  }),
);
await writeFile(
  path.join(library, "_catalogo/downloads.json"),
  JSON.stringify({ items }),
);
const stateFile = path.join(output, "state.json");
await writeFile(
  stateFile,
  JSON.stringify({
    version: 1,
    updatedAt: "2026-01-01T00:00:00.000Z",
    books: {
      "v9-1": {
        status: "owned",
        notes: "Preservar nota inicial",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    },
  }),
);
const app = await createApp({
  appRoot: root,
  libraryRoot: library,
  stateFile,
  port: 0,
  quiet: true,
  buildDir: process.env.BIBLIOTECA_BUILD_DIR || "dist-pwa-next",
});
const proxy = await startSyncServer({
  store: new SyncStore(path.join(output, "sync.json")),
  config: {
    username: "owner",
    password: "native-fixture",
    webAccess: await passwordConfiguration("fixture-password"),
  },
  host: "127.0.0.1",
  port: 0,
  proxyTarget: app.url,
});
const base = "http://127.0.0.1:" + proxy.port;
const launchOptions = {
  headless: true,
  executablePath:
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ||
    "~/Library/Caches/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-mac-arm64/chrome-headless-shell",
};
let browser = await chromium.launchPersistentContext(
  path.join(output, "profile"),
  launchOptions,
);
const errors = [];
const checks = [];
try {
  const context = browser;
  await context.setViewportSize?.({ width: 1440, height: 1000 });
  const page = await context.newPage();
  await page.setViewportSize({ width: 1440, height: 1000 });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error" && !m.text().includes("Failed to load resource"))
      console.log("BROWSER", m.text());
  });
  await page.goto(base + "/?acervo=livros&visualizacao=shelf");
  await expect(page).toHaveTitle("Minha biblioteca");
  await page.waitForFunction(
    () => Boolean(navigator.serviceWorker.controller),
    { timeout: 20000 },
  );
  const appManifest = await fetch(base + "/manifest.webmanifest").then((r) =>
    r.json(),
  );
  expect(appManifest.display).toBe("standalone");
  for (const icon of appManifest.icons)
    expect((await fetch(base + icon.src)).status).toBe(200);
  checks.push("install manifest, icons and controlled service worker");
  console.log("PASS shell");
  const card = page.locator('[data-book-id="v9-1"]');
  await card
    .getByRole("button", {
      name: "Começar leitura de Livro de teste",
      exact: true,
    })
    .click();
  const password = page.getByRole("dialog", {
    name: "Salvar na sua biblioteca",
    exact: true,
  });
  await expect(password).toBeVisible();
  await password.getByLabel("Senha da biblioteca").fill("wrong-password");
  await password
    .getByRole("button", { name: "Confirmar e salvar", exact: true })
    .click();
  await expect(password.getByRole("alert")).toContainText("Senha incorreta");
  const before = await app.store.read();
  expect(before.books["v9-1"].status).toBe("owned");
  await page.screenshot({ path: path.join(output, "password-desktop.png") });
  await password.getByLabel("Senha da biblioteca").fill("fixture-password");
  await password
    .getByRole("button", { name: "Confirmar e salvar", exact: true })
    .click();
  await expect(password).not.toBeVisible();
  await expect(page.locator(".device-conflict")).toBeVisible();
  expect((await app.store.read()).books["v9-1"].status).toBe("owned");
  await page
    .getByRole("button", { name: "Manter minha alteração", exact: true })
    .click();
  await expect
    .poll(async () => (await app.store.read()).books["v9-1"].status)
    .toBe("reading");
  await expect(
    card.getByLabel("Status de Livro de teste", { exact: true }),
  ).toHaveValue("reading");
  expect((await app.store.read()).books["v9-1"].notes).toBe(
    "Preservar nota inicial",
  );
  const cookie = (await context.cookies()).find(
    (c) => c.name === "biblioteca_session",
  );
  expect(cookie.httpOnly).toBe(true);
  expect(await page.evaluate(() => document.cookie)).not.toContain(
    "biblioteca_session",
  );
  checks.push(
    "password on first save, wrong password rejected, persistent HttpOnly session, notes preserved",
  );
  console.log("PASS password");
  const retryCard = page.locator('[data-book-id="v9-2"]');
  await page.route("**/api/books/v9-2", (route) =>
    route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({ error: "Temporary fixture failure" }),
    }),
  );
  await retryCard
    .getByRole("button", {
      name: "Começar leitura de Manual em PDF",
      exact: true,
    })
    .click();
  await expect(page.locator(".device-sync")).toContainText("neste aparelho");
  expect((await app.store.read()).books["v9-2"]).toBeUndefined();
  await page.unroute("**/api/books/v9-2");
  await page
    .getByRole("button", { name: "Sincronizar agora", exact: true })
    .click();
  await expect
    .poll(async () => (await app.store.read()).books["v9-2"]?.status)
    .toBe("reading");
  checks.push(
    "temporary server failure remains queued and synchronizes after recovery",
  );
  await card.getByRole("button", { name: /Salvar offline/ }).click();
  await expect(card.locator(".device-ready")).toContainText("Neste aparelho", {
    timeout: 20000,
  });
  const pdfCard = page.locator('[data-book-id="v9-2"]');
  await pdfCard.getByRole("button", { name: /Salvar offline/ }).click();
  await expect(pdfCard.locator(".device-ready")).toContainText(
    "Neste aparelho",
    { timeout: 20000 },
  );
  checks.push("explicit EPUB and PDF downloads completed");
  console.log("PASS downloads");
  await page.reload();
  await expect(password).not.toBeVisible();
  await context.setOffline(true);
  await page.reload();
  await expect(card.locator(".device-ready")).toContainText("Neste aparelho");
  await expect(page.locator(".is-offline")).toContainText("offline");
  const range = await page.evaluate(async () => {
    const r = await fetch("/api/files/v9-2?index=0&inline=1", {
      headers: { Range: "bytes=0-15" },
    });
    return {
      status: r.status,
      length: (await r.arrayBuffer()).byteLength,
      range: r.headers.get("Content-Range"),
    };
  });
  expect(range.status).toBe(206);
  expect(range.length).toBe(16);
  checks.push("offline app reload and cached PDF byte ranges");
  console.log("PASS offline shell");
  await card
    .getByRole("button", { name: "Ler Livro de teste", exact: true })
    .click();
  await expect(
    page.getByRole("dialog", { name: "Leitor de Livro de teste", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".reader-loading")).toHaveCount(0, {
    timeout: 20000,
  });
  await expect(page.locator(".epub-viewport iframe")).toHaveCount(1);
  await page.getByRole("button", { name: "Sumário", exact: true }).click();
  const toc = page.locator(".reader-toc-entry");
  expect(await toc.count()).toBeGreaterThan(3);
  await toc.nth(3).click();
  if (
    await page
      .getByRole("button", { name: "Fechar painel", exact: true })
      .count()
  )
    await page
      .getByRole("button", { name: "Fechar painel", exact: true })
      .click();
  await expect(page.locator(".reader-save-state")).toContainText(
    "sincronização pendente",
    { timeout: 5000 },
  );
  const text = await page
    .frameLocator(".epub-viewport iframe")
    .locator("body")
    .innerText();
  expect(text.length).toBeGreaterThan(20);
  await page.screenshot({ path: path.join(output, "offline-reader.png") });
  await page.reload();
  await expect(page.locator(".reader-loading")).toHaveCount(0, {
    timeout: 20000,
  });
  await expect(page.locator(".reader-error")).toHaveCount(0);
  expect(
    await page
      .frameLocator(".epub-viewport iframe")
      .locator("body")
      .innerText(),
  ).toBe(text);
  checks.push("offline EPUB reading and position restored after reload");
  console.log("PASS offline reader");
  await page
    .getByRole("button", { name: "Voltar à biblioteca", exact: true })
    .click();
  await card
    .getByLabel("Status de Livro de teste", { exact: true })
    .selectOption("read");
  await expect(page.locator(".device-sync")).toContainText("neste aparelho");
  await page.reload();
  await expect(
    card.getByLabel("Status de Livro de teste", { exact: true }),
  ).toHaveValue("read");
  await fetch(app.url + "/api/books/v9-1", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status: "owned", notes: "Outra versão" }),
  });
  await context.setOffline(false);
  await expect(page.locator(".device-conflict")).toBeVisible({
    timeout: 15000,
  });
  expect((await app.store.read()).books["v9-1"].status).toBe("owned");
  await page
    .getByRole("button", { name: "Manter minha alteração", exact: true })
    .click();
  await expect(page.locator(".device-conflict")).toHaveCount(0);
  await expect
    .poll(async () => (await app.store.read()).books["v9-1"].status)
    .toBe("read");
  expect((await app.store.read()).books["v9-1"].notes).toBe("Outra versão");
  const reading = await app.readerStore.read();
  expect(Object.values(reading.books).some((b) => b.position?.cfi)).toBe(true);
  checks.push(
    "offline edits persisted, reconnect synchronization, newer server status protected and conflict resolved explicitly",
  );
  console.log("PASS synchronization");
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 1000 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    if (width !== 320)
      await page.screenshot({
        path: path.join(output, "pwa-" + width + ".png"),
      });
  }
  const stored = await page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const r = indexedDB.open("biblioteca-device");
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    const values = [];
    for (const name of db.objectStoreNames)
      values.push(
        await new Promise((resolve) => {
          const r = db.transaction(name).objectStore(name).getAll();
          r.onsuccess = () => resolve(r.result);
        }),
      );
    return JSON.stringify({ localStorage: { ...localStorage }, values });
  });
  expect(stored).not.toContain("fixture-password");
  expect(errors).toEqual([]);
  checks.push(
    "no password in web storage, responsive 1440/390/320, no JavaScript errors",
  );
  await browser.close();
  browser = await chromium.launchPersistentContext(
    path.join(output, "profile"),
    launchOptions,
  );
  expect(
    (await browser.cookies()).some(
      (c) => c.name === "biblioteca_session" && c.httpOnly,
    ),
  ).toBe(true);
  await browser.setOffline(true);
  const reopened = await browser.newPage();
  await reopened.goto(base + "/?acervo=livros&visualizacao=shelf&offline=1");
  await expect(reopened.locator(".device-ready")).toHaveCount(2);
  await expect(
    reopened.getByRole("dialog", { name: "Salvar na sua biblioteca" }),
  ).not.toBeVisible();
  checks.push(
    "books, authorization and offline app survive a full browser restart",
  );
  console.log(
    JSON.stringify({
      result: "PASS",
      browser: "Browser plugin not available; isolated Playwright",
      checks,
      output,
    }),
  );
} finally {
  await browser.close();
  await proxy.close();
  await app.close();
}
