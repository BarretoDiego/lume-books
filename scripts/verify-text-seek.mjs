import { chromium, expect } from "@playwright/test";
import {
  mkdtemp,
  rm,
  readFile,
  writeFile,
  mkdir,
  cp,
  rename,
} from "node:fs/promises";
import path from "node:path";
import { createApp } from "../server/test-fixtures/server.mjs";
const root = path.resolve("."),
  temp = await mkdtemp(path.join(root, "data/.text-seek-qa-")),
  key = "0b681e871bbeaa572ac032cc3b7cb284d3dee5118c953d32cc14992d9613ae79";
await mkdir(path.join(temp, "audio/books"), { recursive: true });
await cp(
  path.join(root, "data/audio/books", key),
  path.join(temp, "audio/books", key),
  { recursive: true },
);
const index = JSON.parse(
  await readFile(path.join(temp, "audio/books", key, "index.json")),
);
const meta4 = path.join(temp, "audio/books", key, "kokoro-dora/4.json");
await rename(meta4, meta4 + ".waiting");
const app = await createApp({
  stateFile: path.join(temp, "estado.json"),
  port: 0,
  quiet: true,
  buildDir: process.env.BIBLIOTECA_BUILD_DIR || "dist-text-seek-qa",
});
const browser = await chromium.launch({
  headless: true,
  args: ["--autoplay-policy=no-user-gesture-required"],
  executablePath:
    "~/Library/Caches/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-mac-arm64/chrome-headless-shell",
});
let page, restoreTimer;
const errors = [],
  checks = [];
let preparing = false,
  prepared = false,
  requests = 0;
const log = (s) => {
  checks.push(s);
  console.log(s);
};
try {
  page = await browser.newPage({
    viewport: { width: 1536, height: 1024 },
    reducedMotion: "reduce",
  });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/api/audio/books/v1-1?**", async (route) => {
    if (
      route.request().method() === "POST" &&
      route.request().postDataJSON().action !== "align"
    ) {
      requests++;
      preparing = true;
      restoreTimer = setTimeout(async () => {
        await rename(meta4 + ".waiting", meta4);
        preparing = false;
        prepared = true;
      }, 600);
      await route.fulfill({ status: 202, json: { status: "running" } });
      return;
    }
    const response = await route.fetch();
    const data = await response.json();
    if (preparing) data.job = { status: "running", action: "generate" };
    else if (prepared) data.job = { status: "ready", action: "generate" };
    await route.fulfill({ response, json: data });
  });
  await fetch(app.url + "/api/audio/voices/kokoro-dora", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ approved: true }),
  });
  const s3 = index.segments[3];
  await fetch(app.url + "/api/sync/books/v1-1?index=0", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      spineIndex: s3.spineIndex,
      charOffset: s3.charStart,
      percentage: s3.globalStart / index.totalCharacters,
      medium: "audio",
    }),
  });
  await page.goto(app.url + "/?acervo=livros&visualizacao=shelf");
  await page
    .getByLabel("Buscar título ou autor")
    .fill("Sobrevivendo no inferno");
  await page
    .getByRole("button", { name: "Ouvir Sobrevivendo no inferno", exact: true })
    .click();
  await expect(page.locator(".reader-loading")).toHaveCount(0, {
    timeout: 30000,
  });
  let audio = page.locator(".narration-playback audio");
  await expect(audio).toHaveJSProperty("readyState", 4, { timeout: 10000 });
  const data = await fetch(
    app.url + "/api/audio/books/v1-1?voice=kokoro-dora",
  ).then((r) => r.json());
  const meta4Saved = JSON.parse(await readFile(meta4 + ".waiting", "utf8"));
  const segments = data.segments.map((s) =>
    s.index === 4 ? { ...s, ...meta4Saved } : s,
  );
  const allText = index.segments.map((s) => s.text).join(" ");
  const wordPoint = async (segmentIndex, exceptTime = -1) => {
    const segment = segments[segmentIndex];
    const candidates = segment.words
      .filter(
        (w) =>
          w.to - w.from >= 5 &&
          Math.abs(w.start - exceptTime) > 0.8 &&
          allText.split(segment.text.slice(w.from, w.to)).length === 2,
      )
      .map((w) => ({ ...w, text: segment.text.slice(w.from, w.to) }));
    return page
      .locator(".epub-viewport iframe")
      .evaluateAll((frames, candidates) => {
        for (const f of frames) {
          const d = f.contentDocument,
            outer = f.getBoundingClientRect();
          for (const w of candidates) {
            const walker = d.createTreeWalker(d.body, 4);
            let node;
            while ((node = walker.nextNode())) {
              const at = node.nodeValue.indexOf(w.text);
              if (at < 0) continue;
              const r = d.createRange();
              r.setStart(node, at);
              r.setEnd(node, at + w.text.length);
              for (const rect of r.getClientRects()) {
                if (
                  rect.width > 0 &&
                  rect.left > 0 &&
                  rect.right < f.contentWindow.innerWidth &&
                  rect.top > 0 &&
                  rect.bottom < f.contentWindow.innerHeight
                )
                  return {
                    ...w,
                    x: outer.left + (rect.left + rect.right) / 2,
                    y: outer.top + (rect.top + rect.bottom) / 2,
                  };
              }
            }
          }
        }
        return null;
      }, candidates);
  };
  const atWord = async (word) => {
    await expect
      .poll(() => audio.evaluate((a) => a.currentTime))
      .toBeGreaterThanOrEqual(word.start - 0.02);
    await expect
      .poll(() => audio.evaluate((a) => a.currentTime))
      .toBeLessThan(word.start + 0.8);
  };
  const first = await wordPoint(3);
  expect(first).toBeTruthy();
  await page.mouse.click(first.x, first.y);
  await atWord(first);
  expect(await audio.evaluate((a) => a.paused)).toBe(true);
  await expect(page.locator(".narration-text-seek-help")).toContainText(
    "posicionado",
  );
  log(
    "Clique no EPUB pausado move o áudio ao tempo medido da palavra, sem iniciar a reprodução.",
  );
  await audio.evaluate((a) => a.play());
  const second = await wordPoint(3, first.start);
  expect(second).toBeTruthy();
  await page.mouse.click(second.x, second.y);
  await atWord(second);
  expect(await audio.evaluate((a) => !a.paused)).toBe(true);
  log("Clique durante a narração reposiciona e mantém o áudio tocando.");
  await audio.evaluate((a) => a.pause());
  const before = await audio.evaluate((a) => a.currentTime);
  const blank = await page
    .locator(".epub-viewport iframe")
    .first()
    .boundingBox();
  await page.mouse.click(blank.x + 4, blank.y + 8);
  await page.waitForTimeout(350);
  expect(await audio.evaluate((a) => a.currentTime)).toBeCloseTo(before, 2);
  const selectionWord = await wordPoint(3);
  await page.mouse.dblclick(selectionWord.x, selectionWord.y);
  await expect(
    page.getByRole("region", { name: "Texto selecionado" }),
  ).toBeVisible();
  await page.waitForTimeout(350);
  expect(await audio.evaluate((a) => a.currentTime)).toBeCloseTo(before, 2);
  await page.getByRole("button", { name: "Cancelar seleção" }).click();
  await page
    .locator(".epub-viewport iframe")
    .evaluateAll((fs) =>
      fs.forEach((f) => f.contentWindow.getSelection().removeAllRanges()),
    );
  // Dispatch the completed drag gesture directly: Chromium's native HTML drag
  // loop can block Input.dispatchMouseEvent when revisiting a selected word.
  await page
    .locator(".epub-viewport iframe")
    .first()
    .evaluate((frame, point) => {
      const rect = frame.getBoundingClientRect(),
        doc = frame.contentDocument,
        view = frame.contentWindow;
      const x = point.x - rect.left,
        y = point.y - rect.top;
      for (const [type, dx] of [
        ["pointerdown", 0],
        ["pointermove", 35],
        ["pointerup", 35],
      ])
        doc.body.dispatchEvent(
          new view.PointerEvent(type, {
            bubbles: true,
            isPrimary: true,
            button: 0,
            clientX: x + dx,
            clientY: y,
          }),
        );
      doc.body.dispatchEvent(
        new view.MouseEvent("click", {
          bubbles: true,
          button: 0,
          detail: 1,
          clientX: x,
          clientY: y,
        }),
      );
    }, selectionWord);
  await page.waitForTimeout(350);
  expect(await audio.evaluate((a) => a.currentTime)).toBeCloseTo(before, 2);
  log(
    "Margens, gesto de arrasto simulado e seleção real por duplo clique não alteram o áudio.",
  );
  let next = await wordPoint(4);
  if (!next) {
    await page
      .getByRole("button", { name: "Próxima página", exact: true })
      .click();
    next = await wordPoint(4);
  }
  expect(next).toBeTruthy();
  await audio.evaluate((a) => a.play());
  await page.mouse.click(next.x, next.y);
  await expect(page.getByLabel("Escolher trecho do audiobook")).toHaveValue(
    "4",
  );
  await expect(audio).toHaveAttribute("src", /\/4\.m4a$/, { timeout: 15000 });
  await expect(audio).toHaveJSProperty("readyState", 4);
  await atWord(next);
  expect(await audio.evaluate((a) => !a.paused)).toBe(true);
  expect(requests).toBe(1);
  log(
    "Clique em outro trecho pede a preparação e aplica o tempo escolhido quando o áudio fica disponível (disponibilidade controlada no teste).",
  );
  await audio.evaluate((a) => a.pause());
  await page
    .getByRole("button", { name: "Voltar à biblioteca", exact: true })
    .click();
  await page.close();
  page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(app.url + "/?acervo=livros&visualizacao=shelf");
  await page
    .getByLabel("Buscar título ou autor")
    .fill("Sobrevivendo no inferno");
  await page
    .getByRole("button", { name: "Ouvir Sobrevivendo no inferno", exact: true })
    .click();
  await expect(page.locator(".reader-loading")).toHaveCount(0, {
    timeout: 30000,
  });
  audio = page.locator(".narration-playback audio");
  await expect(audio).toHaveJSProperty("readyState", 4);

  let touchPoint;
  await expect
    .poll(async () => {
      touchPoint = await wordPoint(4, next.start);
      return Boolean(touchPoint);
    })
    .toBe(true);
  await page.touchscreen.tap(touchPoint.x, touchPoint.y);
  await atWord(touchPoint);
  expect(await audio.evaluate((a) => a.paused)).toBe(true);
  await page.screenshot({ path: "design/audio-clique-texto-mobile.png" });
  log("Toque no celular também busca a palavra mantendo a pausa.");
  await page
    .getByRole("button", { name: "Voltar à biblioteca", exact: true })
    .click();
  const shared = await fetch(app.url + "/api/sync/books/v1-1?index=0").then(
    (r) => r.json(),
  );
  expect(shared.progress.locator.charOffset).toBe(
    segments[4].charStart + touchPoint.from,
  );
  const reading = await fetch(app.url + "/api/reader/books/v1-1?index=0").then(
    (r) => r.json(),
  );
  expect(reading.reading.annotations).toEqual([]);
  expect(errors).toEqual([]);
  log(
    "O marcador compartilhado é salvo no ponto escolhido, com anotações preservadas.",
  );
  await writeFile(
    "data/verificacao-clique-audio.json",
    JSON.stringify(
      { testedAt: new Date().toISOString(), checks, errors },
      null,
      2,
    ),
  );
} catch (e) {
  if (page) await page.screenshot({ path: "design/audio-clique-falha.png" });
  console.log({ errors });
  throw e;
} finally {
  clearTimeout(restoreTimer);
  await browser.close();
  await app.close();
  await rm(temp, { recursive: true, force: true });
}
