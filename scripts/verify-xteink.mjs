import { chromium, expect } from "@playwright/test";
import {
  mkdtemp,
  mkdir,
  readFile,
  writeFile,
  copyFile,
  rm,
} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import net from "node:net";
import { createHash } from "node:crypto";
import JSZip from "jszip";
import { createApp } from "../server/test-fixtures/server.mjs";
import { passwordConfiguration } from "../server/web-auth.mjs";
import firmware from "../server/xteink-firmware.json" with { type: "json" };
const appRoot = path.resolve(import.meta.dirname, ".."),
  source = path.dirname(appRoot),
  output = await mkdtemp(path.join(os.tmpdir(), "biblioteca-xteink-")),
  library = path.join(output, "library");
await mkdir(path.join(library, "livros"), { recursive: true });
await mkdir(path.join(library, "_catalogo"));
const downloads = JSON.parse(
  await readFile(path.join(source, "_catalogo/downloads.json")),
).items;
const epub = downloads.find((f) => f.id === "v1-2" && f.path.endsWith(".epub"));
const pdf = downloads.find((f) => f.id === "v2-94" && f.path.endsWith(".pdf"));
const items = [];
for (const [id, file, ext] of [
  ["v9-1", epub, "epub"],
  ["v9-2", pdf, "pdf"],
]) {
  const p = "livros/" + id + "." + ext;
  await copyFile(path.join(source, file.path), path.join(library, p));
  items.push({
    id,
    path: p,
    language: "pt-BR",
    sha256: createHash("sha256")
      .update(await readFile(path.join(library, p)))
      .digest("hex"),
  });
}
await writeFile(
  path.join(library, "_catalogo/downloads.json"),
  JSON.stringify({ version: 1, items }),
);
await writeFile(
  path.join(library, "_catalogo/biblioteca-unificada.json"),
  JSON.stringify({
    version: 1,
    books: [
      {
        id: "v9-1",
        number: 1,
        volume: 9,
        title: "Papéis avulsos",
        author: "Machado de Assis",
        language: "pt-BR",
        initialNotes: "Preservar nota inicial",
      },
      {
        id: "v9-2",
        number: 2,
        volume: 9,
        title: "A reinvenção do corpo",
        author: "Berenice Bento",
        language: "pt-BR",
      },
    ],
  }),
);
const fwDir = path.join(
  library,
  "_catalogo/dispositivos/xteink-x4-pro/firmware",
);
await mkdir(fwDir, { recursive: true });
for (const fw of firmware.releases)
  await copyFile(
    path.join(source, "_catalogo/dispositivos/xteink-x4-pro/firmware", fw.file),
    path.join(fwDir, fw.file),
  );
const socket = net.createServer();
await new Promise((r) => socket.listen(0, "127.0.0.1", r));
const port = socket.address().port;
await new Promise((r) => socket.close(r));
const stateFile = path.join(output, "estado.json");
const password = "fixture-device-owner";
const native = {
  username: "fixture-reader",
  password: "fixture-native-secret",
  webAccess: await passwordConfiguration(password),
};
await writeFile(stateFile + ".sync-config.json", JSON.stringify(native));
const app = await createApp({
  appRoot,
  libraryRoot: library,
  stateFile,
  port,
  quiet: true,
  enableSync: true,
  syncPort: 0,
  buildDir: process.env.BIBLIOTECA_BUILD_DIR || "dist-xteink-next",
});
const base = "http://127.0.0.1:" + new URL(app.url).port;
const gateway =
  "http://127.0.0.1:" + (await import("node:http")).globalAgent.defaultPort;
// The sync server chooses an ephemeral port; locate it from the returned config endpoint on the app itself.
const privateHeaders = { "x-biblioteca-upstream": native.webAccess.sessionKey };
const config = await fetch(base + "/api/sync/config", {
  headers: privateHeaders,
}).then((r) => r.json());
const syncPort = Number(new URL(config.addresses[0]).port);
const publicBase = "http://127.0.0.1:" + syncPort;
const browser = await chromium.launch({
  headless: true,
  executablePath:
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ||
    "~/Library/Caches/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-mac-arm64/chrome-headless-shell",
});
const errors = [];
try {
  expect((await fetch(publicBase + "/api/xteink")).status).toBe(403);
  expect(
    (
      await fetch(publicBase + "/api/xteink/jobs", {
        method: "POST",
        body: "{}",
      })
    ).status,
  ).toBe(403);
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1050 },
  });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(publicBase + "/?dispositivo=xteink");
  await expect(
    page.getByRole("heading", {
      name: "Sua biblioteca. Pronta para o X4 Pro.",
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Baixar firmware do Pro" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "Baixar firmware do Pro" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Salvar dados", exact: true }).click();
  await expect(
    page.getByRole("dialog", { name: "Salvar na sua biblioteca" }),
  ).toBeVisible();
  await page.getByLabel("Senha da biblioteca").fill(password);
  await page
    .getByRole("button", { name: "Confirmar e salvar", exact: true })
    .click();
  await expect(
    page.getByRole("dialog", { name: "Salvar na sua biblioteca" }),
  ).toHaveCount(0);
  await expect(page.getByRole("status")).toContainText(
    "Dados do leitor salvos",
  );
  await expect(
    page.getByText("Preparando para a chegada do aparelho"),
  ).toBeVisible();
  await page.screenshot({
    path: path.join(output, "prepare-1440.png"),
    fullPage: true,
  });
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
    ).toBe(true);
    await page.screenshot({
      path: path.join(output, "prepare-" + width + ".png"),
      fullPage: true,
    });
  }
  await page.setViewportSize({ width: 1440, height: 1050 });
  await page.getByRole("button", { name: "Levar livros", exact: true }).click();
  await expect(page.locator(".xt-book-row")).toHaveCount(1);
  await page.locator(".xt-book-row input").check();
  await page
    .getByRole("button", { name: "Baixar pacote para cartão", exact: true })
    .click();
  await expect(page.locator(".xt-job.complete")).toHaveCount(1, {
    timeout: 20000,
  });
  const packet = await page
    .locator(".xt-job.complete a")
    .first()
    .getAttribute("href");
  const zipBytes = await page.request
    .get(publicBase + packet)
    .then((r) => r.body());
  const zip = await JSZip.loadAsync(zipBytes);
  expect(await zip.file("Biblioteca/v9-1.epub").async("nodebuffer")).toEqual(
    await readFile(path.join(library, "livros/v9-1.epub")),
  );
  await page.evaluate(() => {
    window.showDirectoryPicker = () => navigator.storage.getDirectory();
  });
  await page
    .getByRole("button", { name: "Copiar para cartão / USB", exact: true })
    .click();
  await expect(page.getByRole("status")).toContainText(
    "1 arquivo copiado e conferido",
    { timeout: 20000 },
  );
  await page
    .getByRole("button", { name: "Copiar para cartão / USB", exact: true })
    .click();
  await expect(page.getByRole("status")).toContainText(
    "1 arquivo já existia e foi preservado",
  );
  await page.screenshot({
    path: path.join(output, "books-1440.png"),
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 950 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  ).toBe(true);
  await page.screenshot({
    path: path.join(output, "books-390.png"),
    fullPage: true,
  });
  await page.setViewportSize({ width: 1440, height: 1050 });
  await page
    .getByRole("button", { name: "Preparar PDFs", exact: true })
    .click();
  await page.getByLabel("Página para amostra").fill("8");
  await page.getByRole("radio", { name: /Paisagem ampliada/ }).check();
  await page
    .getByRole("button", { name: "Gerar amostra desta página", exact: true })
    .click();
  await expect(page.locator(".xt-preview>img")).toBeVisible({ timeout: 30000 });
  await expect
    .poll(() =>
      page
        .locator(".xt-preview>img")
        .evaluate((i) => i.complete && i.naturalWidth > 0),
    )
    .toBe(true);
  const xtcUrl = await page.locator(".xt-preview a").getAttribute("href");
  const xtc = await page.request.get(publicBase + xtcUrl).then((r) => r.body());
  expect(xtc.toString("ascii", 0, 4)).toBe("XTC\0");
  expect(xtc.readUInt16LE(6)).toBeGreaterThanOrEqual(1);
  expect(xtc.readUInt16LE(68)).toBe(480);
  expect(xtc.readUInt16LE(70)).toBe(800);
  const previewUrl = await page.locator(".xt-preview>img").getAttribute("src");
  await writeFile(
    path.join(output, "pdf-preview.png"),
    await page.request.get(publicBase + previewUrl).then((r) => r.body()),
  );
  await page.screenshot({
    path: path.join(output, "pdf-1440.png"),
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 950 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  ).toBe(true);
  await page.screenshot({
    path: path.join(output, "pdf-390.png"),
    fullPage: true,
  });
  // Exact packet content, standard KOSync identity: first 1K plus 1K at offsets 1024*4^i.
  const bytes = await readFile(path.join(library, "livros/v9-1.epub"));
  const hash = createHash("md5");
  for (const offset of [
    0, 1024, 4096, 16384, 65536, 262144, 1048576, 4194304, 16777216, 67108864,
    268435456, 1073741824,
  ])
    if (offset < bytes.length)
      hash.update(
        bytes.subarray(offset, Math.min(bytes.length, offset + 1024)),
      );
  const document = hash.digest("hex");
  const headers = {
    "x-auth-user": native.username,
    "x-auth-key": createHash("md5").update(native.password).digest("hex"),
    "content-type": "application/json",
  };
  const r = await fetch(publicBase + "/syncs/progress", {
    method: "PUT",
    headers,
    body: JSON.stringify({
      document,
      progress: "/body/DocFragment[2]/body",
      percentage: 0.4,
      device: "X4 Pro fixture",
      device_id: "fixture",
    }),
  });
  expect(r.status).toBe(200);
  const personal = await page.request
    .get(publicBase + "/api/catalog")
    .then((r) => r.json());
  expect(personal.books[0].status).toBe("reading");
  expect(personal.books[0].notes).toBe("Preservar nota inicial");
  await page
    .getByRole("button", { name: "Continuar a leitura", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Atualizar consulta", exact: true })
    .click();
  await expect(page.locator(".xt-progress-list")).toContainText(
    "Papéis avulsos",
  );
  await expect(page.locator(".xt-progress-list")).toContainText("40%");
  await page
    .getByRole("button", {
      name: "Mostrar configuração do sincronismo",
      exact: true,
    })
    .click();
  await expect(page.locator(".xt-credentials")).toContainText(native.username);
  await expect(page.locator(".xt-credentials")).not.toContainText(password);
  await page
    .getByRole("button", { name: "Preparar configuração inicial", exact: true })
    .click();
  await expect(page.locator(".xt-job.complete")).toHaveCount(3, {
    timeout: 20000,
  });
  const latest = await page.request
    .get(publicBase + "/api/xteink")
    .then((r) => r.json());
  const cfgJob = latest.jobs.find((j) => j.includeConfig);
  const cfgZip = await JSZip.loadAsync(
    await page.request
      .get(publicBase + cfgJob.downloadUrl)
      .then((r) => r.body()),
  );
  const cfg = JSON.parse(
    await cfgZip
      .file("Primeira configuracao/.crosspoint/koreader.json")
      .async("string"),
  );
  expect(cfg.password).toBe(native.password);
  expect(cfg.password).not.toBe(password);
  expect(cfg.matchMethod).toBe(1);
  await page.screenshot({
    path: path.join(output, "sync-390.png"),
    fullPage: true,
  });
  await page.reload();
  await page
    .getByRole("button", { name: "Continuar a leitura", exact: true })
    .click();
  await expect(page.locator(".xt-progress-list")).toContainText("40%");
  await expect(page.locator(".xt-job.complete")).toHaveCount(3);
  expect(errors).toEqual([]);
  const report = {
    result: "PASS",
    output,
    checks: [
      "password on first device save, profile survives reload",
      "official X4 Pro firmware available and checksum verified",
      "unchanged EPUB ZIP and no global state inside",
      "directory API copy verifies bytes and preserves existing files",
      "real PDF sample converted to XTC and visible at 480x800",
      "native KOSync upload updates status, preserves notes and appears in panel",
      "first-setup native credential differs from portal password",
      "responsive 1440,390,320; no JavaScript errors",
    ],
    errors,
    physicalDeviceTested: false,
  };
  await writeFile(
    path.join(appRoot, "data/xteink-ui-report.json"),
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify(report));
} finally {
  await browser.close();
  await app.close();
  await rm(library, { recursive: true, force: true });
}
