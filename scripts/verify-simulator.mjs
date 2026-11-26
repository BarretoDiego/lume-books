import { chromium, expect } from "@playwright/test";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import JSZip from "jszip";
import { createApp } from "../server/test-fixtures/server.mjs";
const appRoot = path.resolve(import.meta.dirname, ".."),
  libraryRoot = path.dirname(appRoot),
  output = await mkdtemp(path.join(os.tmpdir(), "biblioteca-simulator-")),
  library = path.join(output, "library");
await mkdir(path.join(library, "_catalogo"), { recursive: true });
await mkdir(path.join(library, "livros"));
const item = JSON.parse(
  await readFile(path.join(libraryRoot, "_catalogo/downloads.json")),
).items.find((f) => f.id === "v1-2" && f.path.endsWith(".epub"));
const source = await readFile(path.join(libraryRoot, item.path)),
  sha = createHash("sha256").update(source).digest("hex"),
  name = "Papéis avulsos - Machado de Assis.epub";
await writeFile(path.join(library, "livros", name), source);
await writeFile(
  path.join(library, "_catalogo/biblioteca-unificada.json"),
  JSON.stringify({
    version: 1,
    books: [
      {
        id: "v9-1",
        title: "Papéis avulsos",
        author: "Machado de Assis",
        number: 1,
        volume: 9,
        language: "pt-BR",
        initialNotes: "Preservar notas reais",
      },
    ],
  }),
);
await writeFile(
  path.join(library, "_catalogo/downloads.json"),
  JSON.stringify({
    items: [
      { id: "v9-1", path: "livros/" + name, sha256: sha, language: "pt-BR" },
    ],
  }),
);
const stateFile = path.join(output, "state.json");
await writeFile(
  stateFile,
  JSON.stringify({
    version: 1,
    books: {
      "v9-1": {
        status: "owned",
        notes: "Preservar minhas notas",
        updatedAt: "2026-11-01T00:00:00Z",
      },
    },
  }),
);
const stateBefore = await readFile(stateFile);
const app = await createApp({
  appRoot,
  libraryRoot: library,
  stateFile,
  port: 0,
  quiet: true,
  buildDir: process.env.BIBLIOTECA_BUILD_DIR || "dist-simulator-next",
});
const browser = await chromium.launch({
  headless: true,
  executablePath:
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ||
    "~/Library/Caches/ms-playwright/chromium_headless_shell-1194/chrome-mac/headless_shell",
  args: ["--enable-unsafe-swiftshader"],
});
const checks = [],
  errors = [],
  logs = [];
const log = (t) => {
  checks.push(t);
  console.log("PASS", t);
};
const wire = (page) => {
  page.on("console", (m) => {
    if (m.text().startsWith("[X4 Pro]")) logs.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(e.message));
};
const cardFile = async (page, rel) =>
  page.evaluate((rel) => {
    const M = window.Module;
    return Array.from(M.FS.readFile(M.FS.cwd() + "/fs_/" + rel));
  }, rel);
const progress = (page) =>
  page.evaluate(() => {
    const F = Module.FS,
      out = {};
    function walk(p, rel) {
      for (const n of F.readdir(p)) {
        if (n === "." || n === "..") continue;
        const v = p + "/" + n,
          r = rel + n;
        if (F.isDir(F.stat(v).mode)) walk(v, r + "/");
        else if (n === "progress.bin") out[r] = Array.from(F.readFile(v));
      }
    }
    walk(F.cwd() + "/fs_/", "");
    return out;
  });
const native = async (pattern, since = 0) =>
  expect
    .poll(() => logs.slice(since).some((s) => pattern.test(s)), {
      timeout: 20000,
    })
    .toBe(true);
try {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    reducedMotion: "reduce",
    acceptDownloads: true,
  });
  const page = await context.newPage();
  wire(page);
  await page.goto(app.url + "/simulador/");
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
  await page.locator(".sim-session-actions .sim-primary").click();
  await expect(page.locator(".sim-mode")).toContainText(
    "CrossInk 1.6.1 ligado",
    { timeout: 50000 },
  );
  await native(/Entering activity: Home/);
  expect(
    await page.locator("#canvas").evaluate((e) => [e.width, e.height]),
  ).toEqual([620, 982]);
  log(
    "CrossInk 1.6.1 boots real firmware and renders X4 Pro at its native frame size",
  );
  await page.locator(".sim-books input").check();
  await page
    .getByRole("button", { name: "Carregar no leitor (1)", exact: true })
    .click();
  await expect(page.locator(".sim-files")).toContainText(name);
  expect(Buffer.from(await cardFile(page, "books/" + name))).toEqual(source);
  log(
    "library EPUB imported byte for byte without writing personal status or notes",
  );
  let since = logs.length;
  await page.getByRole("button", { name: "Confirmar", exact: true }).click();
  await native(/Entering activity: FileBrowser/, since);
  await page.getByRole("button", { name: "Confirmar", exact: true }).click();
  await page.waitForTimeout(250);
  await page.getByRole("button", { name: "Confirmar", exact: true }).click();
  await native(/Entering activity: EpubReader/, since);
  await native(/Cache build complete/, since);
  await page.waitForTimeout(350);
  await page
    .locator("#canvas")
    .screenshot({ path: path.join(output, "crossink-reader.png") });
  await page.getByRole("button", { name: "Próxima", exact: true }).click();
  await page.waitForTimeout(450);
  since = logs.length;
  await page.getByRole("button", { name: "Início", exact: true }).click();
  await native(/Entering activity: Home/, since);
  const first = await progress(page);
  expect(Object.keys(first).length).toBeGreaterThan(0);
  since = logs.length;
  await page.getByRole("button", { name: "Confirmar", exact: true }).click();
  await native(/Entering activity: EpubReader/, since);
  await page.waitForTimeout(250);
  await page.getByRole("button", { name: "Próxima", exact: true }).click();
  await page.waitForTimeout(450);
  since = logs.length;
  await page.getByRole("button", { name: "Início", exact: true }).click();
  await native(/Entering activity: Home/, since);
  const saved = await progress(page);
  expect(Object.keys(saved).length).toBeGreaterThan(0);
  expect(saved).not.toEqual(first);
  log(
    "native buttons navigate files, open a real EPUB, turn pages and save native reading position",
  );
  const download = page.waitForEvent("download");
  await page
    .getByRole("button", { name: "Exportar cartão", exact: true })
    .click();
  const downloaded = await download,
    zip = await JSZip.loadAsync(await readFile(await downloaded.path()));
  expect(await zip.file("books/" + name).async("nodebuffer")).toEqual(source);
  expect(Object.keys(zip.files).some((n) => n.endsWith("progress.bin"))).toBe(
    true,
  );
  await downloaded.saveAs(path.join(output, "cartao-virtual.zip"));
  log("exported SD backup contains exact book bytes and native progress files");
  await page
    .getByRole("button", { name: "Arquivos do cartão", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Remover " + name, exact: true })
    .click();
  await expect(page.locator(".sim-files")).not.toContainText(name);
  await page.locator(".sim-backup summary").click();
  await page
    .locator(".sim-backup input[type=file]")
    .setInputFiles(path.join(output, "cartao-virtual.zip"));
  await expect(page.locator(".sim-message")).toContainText("Backup restaurado");
  expect(Buffer.from(await cardFile(page, "books/" + name))).toEqual(source);
  expect(await progress(page)).toEqual(saved);
  log(
    "restoring a virtual SD backup recovers the original book and exact native reading state",
  );
  await page.reload();
  await expect(page.locator(".sim-mode")).toContainText("ligado", {
    timeout: 50000,
  });
  expect(await progress(page)).toEqual(saved);
  expect(Buffer.from(await cardFile(page, "books/" + name))).toEqual(source);
  log("books and native reading position survive a full page reload");
  const other = await context.newPage();
  wire(other);
  await other.goto(
    app.url + "/simulador/?firmware=uxjulia-crossink-v1.6.1-x4-pro&ligar=1",
  );
  await expect(other.locator(".sim-error")).toContainText("outra aba", {
    timeout: 20000,
  });
  await other.close();
  log("a second tab cannot overwrite an active virtual SD card");
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await expect
    .poll(() =>
      page.evaluate(() => Boolean(navigator.serviceWorker.controller)),
    )
    .toBe(true);
  await context.setOffline(true);
  await page.reload();
  await expect(page.locator(".sim-mode")).toContainText("ligado", {
    timeout: 50000,
  });
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
  expect(await progress(page)).toEqual(saved);
  log(
    "firmware, isolated page, virtual SD and reading position restart while fully offline",
  );
  await context.setOffline(false);
  await page
    .getByRole("combobox", { name: "Firmware", exact: true })
    .selectOption("crosspoint-reader-crosspoint-reader-2.0.0-x4-pro");
  await expect(page.locator(".sim-mode")).toContainText("CrossInk");
  await page.locator(".sim-session-actions .sim-primary").click();
  await expect(page.locator(".sim-mode")).toContainText(
    "CrossPoint Reader 2.0.0 ligado",
    { timeout: 50000 },
  );
  expect(
    await page.evaluate(() =>
      Module.FS.readdir(Module.FS.cwd() + "/fs_/books"),
    ),
  ).toEqual([".", ".."]);
  await page.screenshot({
    path: path.join(output, "crosspoint-desktop.png"),
    fullPage: true,
  });
  log(
    "CrossPoint 2.0.0 runs separately and never reuses another firmware card",
  );
  for (const [width, height] of [
    [1440, 900],
    [1024, 700],
    [390, 844],
    [320, 568],
  ]) {
    await page.setViewportSize({ width, height });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: path.join(output, "simulator-" + width + ".png"),
      fullPage: true,
    });
  }
  log("desktop, tablet and mobile layouts have no horizontal overflow");
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page
      .getByRole("button", { name: "Ampliar leitor", exact: true })
      .click();
    const m = await page.locator(".sim-device-view").evaluate((e) => {
      const r = e.getBoundingClientRect(),
        c = e.querySelector("canvas").getBoundingClientRect();
      return {
        width: r.width,
        height: r.height,
        canvasWidth: c.width,
        canvasHeight: c.height,
      };
    });
    expect(Math.abs(m.width - m.canvasWidth)).toBeLessThan(2);
    expect(Math.abs(m.height - m.canvasHeight)).toBeLessThan(2);
    await page
      .getByRole("button", { name: "Apenas tela", exact: true })
      .click();
    expect(
      await page
        .locator(".sim-device-view")
        .evaluate((e) =>
          Math.abs(
            e.getBoundingClientRect().width / e.getBoundingClientRect().height -
              476 / 796,
          ),
        ),
    ).toBeLessThan(0.01);
    await page.screenshot({
      path: path.join(output, "expanded-screen-" + width + ".png"),
    });
    await page
      .getByRole("button", { name: "Mostrar aparelho", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Reduzir leitor", exact: true })
      .click();
  }
  log(
    "expanded reader and screen-only mode keep the real canvas aligned on desktop and mobile",
  );
  await context.close();
  const mobile = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 1,
    reducedMotion: "reduce",
  });
  const phone = await mobile.newPage();
  wire(phone);
  since = logs.length;
  await phone.goto(app.url + "/simulador/");
  await phone.locator(".sim-session-actions .sim-primary").tap();
  await expect(phone.locator(".sim-mode")).toContainText("ligado", {
    timeout: 50000,
  });
  await native(/Entering activity: Home/, since);
  await phone.locator(".sim-books input").check();
  await phone
    .getByRole("button", { name: "Carregar no leitor (1)", exact: true })
    .tap();
  await expect(phone.locator(".sim-files")).toContainText(name);
  const tap = async (y) => {
    const c = phone.locator("#canvas");
    await c.scrollIntoViewIfNeeded();
    const r = await c.boundingBox();
    /* The native touch controller polls state, so emulate a human press rather than a zero-duration synthetic tap. */ const session =
        await mobile.newCDPSession(phone),
      point = { x: r.x + r.width * 0.5, y: r.y + r.height * y };
    await session.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [point],
    });
    await phone.waitForTimeout(120);
    await session.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    await session.detach();
  };
  since = logs.length;
  await tap(0.405);
  await native(/Entering activity: FileBrowser/, since);
  await tap(0.193);
  await phone.waitForTimeout(300);
  await tap(0.193);
  await native(/Entering activity: EpubReader/, since);
  await phone.waitForTimeout(700);
  await phone
    .locator("#canvas")
    .screenshot({ path: path.join(output, "mobile-native-reader.png") });
  const beforeSwipe = await progress(phone);
  await phone.locator("#canvas").scrollIntoViewIfNeeded();
  const r = await phone.locator("#canvas").boundingBox(),
    cdp = await mobile.newCDPSession(phone),
    cy = r.y + r.height * 0.5;
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: r.x + r.width * 0.75, y: cy }],
  });
  for (let i = 1; i <= 8; i++) {
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: r.x + r.width * (0.75 - (0.5 * i) / 8), y: cy }],
    });
    await phone.waitForTimeout(25);
  }
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
  await phone.waitForTimeout(400);
  since = logs.length;
  await phone.getByRole("button", { name: "Início", exact: true }).tap();
  await native(/Entering activity: Home/, since);
  expect(await progress(phone)).not.toEqual(beforeSwipe);
  await phone.screenshot({
    path: path.join(output, "mobile-touch-home.png"),
    fullPage: true,
  });
  log(
    "real mobile touch opens folders and EPUBs, and a swipe advances native reading",
  );
  await mobile.close();
  expect(await readFile(stateFile)).toEqual(stateBefore);
  expect(errors).toEqual([]);
  const report = {
    result: "PASS",
    output,
    checks,
    errors,
    physicalDeviceTested: false,
    firmwareCodeExecuted: ["CrossInk 1.6.1", "CrossPoint 2.0.0"],
  };
  await writeFile(
    path.join(appRoot, "data/simulator-ui-report.json"),
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify(report));
} catch (error) {
  await writeFile(path.join(output, "failure-console.txt"), logs.join("\n"));
  for (const [i, c] of browser.contexts().entries())
    for (const [j, p] of c.pages().entries())
      await p
        .screenshot({
          path: path.join(output, "failure-" + i + "-" + j + ".png"),
          fullPage: true,
        })
        .catch(() => {});
  console.error("Failure artifacts", output);
  throw error;
} finally {
  await browser.close();
  await app.close();
  await rm(library, { recursive: true });
}
