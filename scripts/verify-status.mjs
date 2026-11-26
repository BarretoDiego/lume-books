import { chromium, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createApp } from "../server/test-fixtures/server.mjs";
import { startSyncServer, SyncStore } from "../server/sync.mjs";

// Catch missing/wrong quick transitions, lost persistence, duplicate writes,
// failed saves advancing the UI, and writable controls in the public view.
const root = path.resolve(import.meta.dirname, "..");
const output = await mkdtemp(path.join(os.tmpdir(), "biblioteca-status-"));
const library = path.join(output, "library");
const stateFile = path.join(library, "state.json");
await mkdir(path.join(library, "_catalogo"), { recursive: true });
await mkdir(path.join(library, "livros"));
await writeFile(
  path.join(library, "livros/fixture.epub"),
  "File availability fixture",
);
await writeFile(
  path.join(library, "_catalogo/biblioteca-unificada.json"),
  JSON.stringify({
    version: 1,
    books: [
      {
        id: "v1-1",
        number: 1,
        volume: 1,
        title: "Leitura por começar",
        author: "Pessoa Autora",
        initialNotes: "Preservar esta nota",
      },
      {
        id: "v1-2",
        number: 2,
        volume: 1,
        title: "Leitura disponível",
        author: "Pessoa Autora",
      },
      {
        id: "v1-3",
        number: 3,
        volume: 1,
        title: "Exemplar comprado",
        author: "Pessoa Autora",
        initialStatus: "owned",
        ownedPhysical: true,
      },
      {
        id: "hq-1",
        number: 1,
        volume: "hq",
        title: "Quadrinho de teste",
        author: "Pessoa Autora",
      },
      {
        id: "zero-1",
        number: 1,
        volume: "technical",
        title: "Manual de teste",
        author: "Fonte de teste",
      },
    ],
  }),
);
await writeFile(
  path.join(library, "_catalogo/downloads.json"),
  JSON.stringify({ items: [{ id: "v1-2", path: "livros/fixture.epub" }] }),
);
let app, proxy, browser;
const errors = [];
try {
  app = await createApp({
    appRoot: root,
    libraryRoot: library,
    stateFile,
    port: 0,
    quiet: true,
    buildDir: process.env.BIBLIOTECA_BUILD_DIR || "dist",
  });
  proxy = await startSyncServer({
    store: new SyncStore(path.join(library, "sync.json")),
    config: { username: "owner", password: "fixture-password" },
    host: "127.0.0.1",
    port: 0,
    proxyTarget: app.url,
  });
  const base = `http://127.0.0.1:${proxy.port}`;
  const installed =
    "~/Library/Caches/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-mac-arm64/chrome-headless-shell";
  browser = await chromium.launch({
    headless: true,
    executablePath:
      process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || installed,
  });
  const owner = await browser.newContext({
    httpCredentials: { username: "owner", password: "fixture-password" },
    viewport: { width: 1440, height: 1000 },
    reducedMotion: "reduce",
  });
  const page = await owner.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  let writes = 0;
  page.on("request", (request) => {
    if (
      request.method() === "PATCH" &&
      request.url().endsWith("/api/books/v1-1")
    )
      writes++;
  });
  await page.goto(base + "/admin");
  await expect(page).toHaveTitle("Minha biblioteca");
  const card = page.locator('[data-book-id="v1-1"]').first();
  await expect(card).toBeVisible();
  const start = card.getByRole("button", {
    name: "Começar leitura de Leitura por começar",
    exact: true,
  });
  await expect(start).toBeVisible({ timeout: 4000 });
  await page.route("**/api/books/v1-1", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 300));
    await route.continue();
  });
  await start.click();
  await expect(start).toBeDisabled();
  await start.evaluate((button) => button.click());
  await expect(
    card.getByLabel("Status de Leitura por começar", { exact: true }),
  ).toHaveValue("reading");
  expect(writes).toBe(1);
  const progress = async () =>
    JSON.parse(await readFile(stateFile, "utf8")).books["v1-1"];
  expect((await progress()).status).toBe("reading");
  expect((await progress()).notes).toBe("Preservar esta nota");
  await card
    .getByRole("button", {
      name: "Concluir leitura de Leitura por começar",
      exact: true,
    })
    .click();
  await expect(
    card.getByLabel("Status de Leitura por começar", { exact: true }),
  ).toHaveValue("read");
  expect(writes).toBe(2);
  await page.reload();
  await expect(
    card.getByLabel("Status de Leitura por começar", { exact: true }),
  ).toHaveValue("read");
  await card
    .getByRole("button", { name: "Reler Leitura por começar", exact: true })
    .click();
  await expect(
    card.getByLabel("Status de Leitura por começar", { exact: true }),
  ).toHaveValue("reading");
  expect(writes).toBe(3);
  await card
    .getByLabel("Status de Leitura por começar", { exact: true })
    .selectOption("pending");
  await expect(
    card.getByLabel("Status de Leitura por começar", { exact: true }),
  ).toHaveValue("pending");
  await page.unroute("**/api/books/v1-1");
  await page.route("**/api/books/v1-1", (route) =>
    route.fulfill({
      // Rejected input must stay rejected; retryable 5xx go to the PWA outbox.
      status: 422,
      contentType: "application/json",
      body: JSON.stringify({ error: "Falha controlada ao salvar" }),
    }),
  );
  await start.click();
  await expect(
    page.getByText("Falha controlada ao salvar", { exact: true }),
  ).toBeVisible();
  await expect(start).toBeEnabled();
  expect((await progress()).status).toBe("pending");
  await page.unroute("**/api/books/v1-1");
  const available = page.locator('[data-book-id="v1-2"]').first();
  await available
    .getByRole("button", {
      name: "Começar leitura de Leitura disponível",
      exact: true,
    })
    .click();
  await expect(
    available.getByLabel("Status de Leitura disponível", { exact: true }),
  ).toHaveValue("reading");
  await available
    .getByLabel("Status de Leitura disponível", { exact: true })
    .selectOption("downloaded");
  await expect(
    available.getByLabel("Status de Leitura disponível", { exact: true }),
  ).toHaveValue("downloaded");
  const bought = page.locator('[data-book-id="v1-3"]').first();
  await bought
    .getByRole("button", {
      name: "Começar leitura de Exemplar comprado",
      exact: true,
    })
    .click();
  await expect(
    bought.getByLabel("Status de Exemplar comprado", { exact: true }),
  ).toHaveValue("reading");
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 1000 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    const button = card.locator(".status-advance");
    const bounds = await button.boundingBox();
    expect(bounds.height).toBeGreaterThanOrEqual(44);
    await page.screenshot({ path: path.join(output, `status-${width}.png`) });
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(base + "/?acervo=livros&visualizacao=timeline");
  const row = page.locator('.timeline-upcoming [data-book-id="v1-1"]');
  await row
    .getByRole("button", {
      name: "Começar leitura de Leitura por começar",
      exact: true,
    })
    .click();
  await page
    .locator('.timeline-row[data-book-id="v1-1"]')
    .getByRole("button", {
      name: "Concluir leitura de Leitura por começar",
      exact: true,
    })
    .click();
  await expect(
    page.locator('.timeline-completed [data-book-id="v1-1"]'),
  ).toBeVisible();
  for (const [shelf, id, title] of [
    ["quadrinhos", "hq-1", "Quadrinho de teste"],
    ["zero", "zero-1", "Manual de teste"],
  ]) {
    await page.goto(base + `/?acervo=${shelf}`);
    const control = page.getByLabel(`Status de ${title}`, { exact: true });
    await page
      .getByRole("button", { name: `Começar leitura de ${title}`, exact: true })
      .click();
    await expect(control).toHaveValue("reading");
    expect(JSON.parse(await readFile(stateFile, "utf8")).books[id].status).toBe(
      "reading",
    );
  }
  await page.goto(base + "/?acervo=livros&visualizacao=shelf");
  await card
    .getByRole("button", {
      name: "Ver detalhes de Leitura por começar",
      exact: true,
    })
    .click();
  const dialog = page.getByRole("dialog");
  await dialog
    .getByRole("button", { name: "Reler Leitura por começar", exact: true })
    .focus();
  await page.keyboard.press("Enter");
  await expect(
    dialog.getByLabel("Status de Leitura por começar", { exact: true }),
  ).toHaveValue("reading");
  const publicContext = await browser.newContext();
  const publicPage = await publicContext.newPage();
  await publicPage.goto(base);
  await expect(publicPage.locator(".book-card").first()).toBeVisible();
  await expect(publicPage.locator(".status-advance")).toHaveCount(0);
  await expect(
    publicPage.getByLabel("Status de Leitura por começar", { exact: true }),
  ).toHaveCount(0);
  expect(errors).toEqual([]);
  console.log(
    JSON.stringify({
      result: "PASS",
      browser: "Browser plugin not available; Playwright Chromium",
      checks: [
        "single-click sequence",
        "persistent after reload",
        "one write per click",
        "save lock",
        "notes preserved",
        "failed save stays unchanged",
        "automatic file availability",
        "owned book advances to reading",
        "timeline reorganizes",
        "comics",
        "Zero",
        "details",
        "public view read-only",
      ],
      viewports: [1440, 390, 320],
      screenshots: output,
      errors,
    }),
  );
} finally {
  await browser?.close();
  await proxy?.close();
  await app?.close();
  await rm(library, { recursive: true, force: true });
}
