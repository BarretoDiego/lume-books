import { chromium, expect } from "@playwright/test";
import {
  mkdtemp,
  rm,
  readFile,
  writeFile,
  mkdir,
  copyFile,
  access,
} from "node:fs/promises";
import path from "node:path";
import { createApp } from "../server/test-fixtures/server.mjs";
import { SyncStore, startSyncServer } from "../server/sync.mjs";
const temp = await mkdtemp(path.resolve("data/.public-ui-"));
let origin, proxy, browser;
try {
  origin = await createApp({
    stateFile: path.join(temp, "estado.json"),
    port: 0,
    quiet: true,
    buildDir: process.env.BIBLIOTECA_BUILD_DIR || "dist",
  });
  proxy = await startSyncServer({
    store: new SyncStore(path.join(temp, "sync.json")),
    config: { username: "owner", password: "test-public-read" },
    port: 0,
    host: "127.0.0.1",
    proxyTarget: origin.url,
  });
  const base = "http://127.0.0.1:" + proxy.port;
  const index = await fetch(origin.url + "/api/audio/books/v1-1").then((r) =>
    r.json(),
  );
  const actual = path.resolve("data/audio/books", index.fileKey, "kokoro-dora");
  const staged = path.join(temp, "audio/books", index.fileKey, "kokoro-dora");
  await mkdir(staged, { recursive: true });
  await copyFile(path.join(actual, "0.m4a"), path.join(staged, "0.m4a"));
  const meta = JSON.parse(await readFile(path.join(actual, "0.json"), "utf8"));
  meta.alignmentVersion = 0;
  await writeFile(path.join(staged, "0.json"), JSON.stringify(meta));
  await writeFile(
    path.join(temp, "estado.json.audio-quality.json"),
    JSON.stringify({
      version: 1,
      books: { "kokoro-dora": { approved: true } },
    }),
  );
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
    viewport: { width: 1280, height: 900 },
  });
  const mutations = [],
    errors = [];
  page.on("request", (r) => {
    if (
      new URL(r.url()).pathname.startsWith("/api/") &&
      !["GET", "HEAD", "OPTIONS"].includes(r.method())
    )
      mutations.push(r.method() + " " + new URL(r.url()).pathname);
  });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(base + "/?acervo=livros&ler=v1-1");
  await expect(page.locator(".epub-viewport iframe")).toHaveCount(1, {
    timeout: 30000,
  });
  await expect(page.locator(".reader-loading")).toHaveCount(0, {
    timeout: 30000,
  });
  await page
    .getByRole("button", { name: "Próxima página", exact: true })
    .click();
  await page.waitForTimeout(1800);
  expect(mutations).toEqual([]);
  await expect(page.locator(".reader-save-state")).toContainText("pública");
  await page
    .getByRole("button", { name: "Voltar à biblioteca", exact: true })
    .click();
  await expect(
    page.getByRole("link", { name: "entrar como administrador", exact: true }),
  ).toBeVisible();
  await page.locator(".sync-setup summary").click();
  await expect(page.locator(".sync-setup")).toContainText("administração");
  await page
    .getByRole("button", { name: "Ouvir Sobrevivendo no inferno", exact: true })
    .click();
  await expect(
    page.getByRole("dialog", {
      name: "Audiobook de Sobrevivendo no inferno",
      exact: true,
    }),
  ).toBeVisible();
  const media = page.getByLabel("Reprodução do audiobook");
  await expect
    .poll(() => media.evaluate((e) => e.readyState))
    .toBeGreaterThanOrEqual(1);
  await media.evaluate(async (e) => {
    e.muted = true;
    await e.play();
  });
  await expect
    .poll(() => media.evaluate((e) => e.currentTime))
    .toBeGreaterThan(0.2);
  await media.evaluate((e) => e.pause());
  await page.waitForTimeout(900);
  expect(mutations).toEqual([]);
  await page
    .getByRole("button", { name: "Voltar à biblioteca", exact: true })
    .click();
  const admin = await browser.newContext({
    httpCredentials: { username: "owner", password: "test-public-read" },
  });
  const owner = await admin.newPage();
  await owner.goto(base + "/admin");
  await expect(owner.locator(".public-access-notice")).toContainText(
    "Administração ativa",
  );
  await expect(owner.locator(".book-card select").first()).toBeEnabled();
  await owner.locator(".book-card select").first().selectOption("read");
  await expect
    .poll(
      async () =>
        JSON.parse(await readFile(path.join(temp, "estado.json"), "utf8").catch(()=>'{"books":{}}'))
          .books["v1-1"]?.status,
    )
    .toBe("read");
  await admin.close();
  expect(errors).toEqual([]);
  console.log(
    JSON.stringify({
      publicReaderLoaded: true,
      readOnlyNavigation: true,
      cachedAudioPlayed: true,
      adminLogin: true,
      adminWritePersisted: true,
      mutations,
      errors,
    }),
  );
} finally {
  await browser?.close();
  await proxy?.close();
  await origin?.close();
  await rm(temp, { recursive: true, force: true });
}
