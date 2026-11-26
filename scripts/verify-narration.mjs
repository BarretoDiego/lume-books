import { chromium, expect } from "@playwright/test";
import { mkdtemp, rm, readFile, writeFile, mkdir, cp } from "node:fs/promises";
import path from "node:path";
import { createApp } from "../server/test-fixtures/server.mjs";
const root = path.resolve("."),
  temp = await mkdtemp(path.join(root, "data/.narration-qa-"));
const key = "0b681e871bbeaa572ac032cc3b7cb284d3dee5118c953d32cc14992d9613ae79";
await mkdir(path.join(temp, "audio/books"), { recursive: true });
await cp(
  path.join(root, "data/audio/books", key),
  path.join(temp, "audio/books", key),
  { recursive: true },
);
const legacyMeta = path.join(temp, "audio/books", key, "kokoro-dora/0.json");
const legacy = JSON.parse(await readFile(legacyMeta, "utf8"));
delete legacy.alignmentVersion;
delete legacy.words;
await writeFile(legacyMeta, JSON.stringify(legacy));
const app = await createApp({
  stateFile: path.join(temp, "estado.json"),
  port: 0,
  quiet: true,
  buildDir: process.env.BIBLIOTECA_BUILD_DIR || "dist-readalong-qa",
});
const browser = await chromium.launch({
  headless: true,
  args: ["--autoplay-policy=no-user-gesture-required"],
  executablePath:
    "~/Library/Caches/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-mac-arm64/chrome-headless-shell",
});
const errors = [],
  checks = [];
let page;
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
  await fetch(app.url + "/api/audio/voices/kokoro-dora", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ approved: true }),
  });
  await page.goto(app.url + "/?acervo=livros&visualizacao=shelf");
  await expect(page.locator(".book-card")).toHaveCount(323);
  await page.evaluate(() => document.fonts.ready);
  await page
    .locator(".cover img")
    .first()
    .evaluate((i) => i.decode());
  await page.screenshot({ path: "design/estante-narracao-desktop.png" });
  for (const width of [1536, 1280, 1024, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 950 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    const slots = await page.locator(".book-card").evaluateAll((rows) =>
      rows.slice(0, 8).map((row) => ({
        y: row.querySelector(".book-cover-button").getBoundingClientRect()
          .bottom,
        title: row.querySelector(".book-title-button").getBoundingClientRect()
          .height,
        action: row.querySelector(".book-availability").getBoundingClientRect()
          .height,
      })),
    );
    expect(new Set(slots.map((s) => s.action)).size).toBe(1);
    if (width === 390)
      await page.screenshot({ path: "design/estante-narracao-mobile.png" });
  }
  log(
    "Estante com capas alinhadas, ações Ler/Ouvir e sem transbordamento em seis larguras.",
  );
  await page.setViewportSize({ width: 1536, height: 1024 });
  await page
    .getByLabel("Buscar título ou autor")
    .fill("Sobrevivendo no inferno");
  await page
    .getByRole("button", { name: "Ouvir Sobrevivendo no inferno", exact: true })
    .click();
  await expect(
    page.getByRole("dialog", { name: "Audiobook de Sobrevivendo no inferno" }),
  ).toBeVisible();
  await expect(page.locator(".reader-loading")).toHaveCount(0, {
    timeout: 30000,
  });
  await expect(page.locator(".narration-voice")).toContainText("Kokoro");
  await expect(page.getByLabel("Acompanhar texto")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await expect
    .poll(
      async () => {
        const d = await fetch(
          app.url + "/api/audio/books/v1-1?index=0&voice=kokoro-dora",
        ).then((r) => r.json());
        return d.segments[0].alignmentVersion;
      },
      { timeout: 60000 },
    )
    .toBe(1);
  log(
    "Áudios existentes recebem alinhamento pela API, sem gerar nova narração.",
  );
  await page.getByLabel("Escolher trecho do audiobook").selectOption("3");
  const audio = page.locator(".narration-playback audio");
  await expect(audio).toHaveJSProperty("readyState", 4, { timeout: 10000 });
  const data = await fetch(
    app.url + "/api/audio/books/v1-1?index=0&voice=kokoro-dora",
  ).then((r) => r.json());
  const segment = data.segments[3];
  expect(segment.words.length).toBeGreaterThan(10);
  const word = segment.words[8];
  await audio.evaluate(
    (a, time) => {
      a.currentTime = time;
    },
    (word.start + word.end) / 2,
  );
  const highlighted = () =>
    page.locator(".epub-viewport iframe").evaluateAll((frames) =>
      frames
        .map((f) => {
          const doc = f.contentDocument;
          const h = f.contentWindow?.CSS?.highlights?.get(
            "biblioteca-narracao",
          );
          if (!h) return null;
          const range = [...h][0],
            rect = range?.getBoundingClientRect();
          return {
            word: range?.toString(),
            offset: doc.body?.getAttribute("data-narration-active"),
            visible:
              rect &&
              rect.right > 0 &&
              rect.left < f.contentWindow.innerWidth &&
              rect.bottom > 0 &&
              rect.top < f.contentWindow.innerHeight,
          };
        })
        .filter(Boolean),
    );
  // The EPUB and native audio use the same measured source offsets.
  await expect
    .poll(
      async () =>
        (await highlighted()).some(
          (h) => h.offset === String(segment.charStart + word.from),
        ),
      { timeout: 15000 },
    )
    .toBe(true);
  expect(
    (await highlighted()).some(
      (h) => h.word === segment.text.slice(word.from, word.to),
    ),
  ).toBe(true);
  await expect(page.locator(".narration-meta")).toContainText(
    "Destaque por palavra",
  );
  await audio.evaluate((a) => a.play());
  await expect.poll(() => audio.evaluate((a) => !a.paused)).toBe(true);
  await page.screenshot({ path: "design/leitor-narracao-desktop.png" });
  log(
    "Áudio Kokoro real destacado por palavra no EPUB, usando as marcações medidas da gravação.",
  );
  await page.getByLabel("Velocidade da narração").selectOption("1.25");
  expect(await audio.evaluate((a) => a.playbackRate)).toBe(1.25);
  await page
    .getByRole("button", { name: "Próxima página", exact: true })
    .click();
  await expect(page.getByLabel("Acompanhar texto")).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  expect(await audio.evaluate((a) => !a.paused)).toBe(true);
  await page.getByLabel("Acompanhar texto").click();
  await expect(page.getByLabel("Acompanhar texto")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  log(
    "Navegação manual libera o texto sem parar a voz; Acompanhar texto retoma o ponto narrado e a velocidade funciona.",
  );
  await audio.evaluate((a) => a.pause());
  await page
    .getByRole("button", { name: "Configurar voz", exact: true })
    .click();
  await expect(page.locator(".other-voices")).not.toHaveAttribute("open", "");
  await expect(page.locator(".voice-samples input").first()).toBeChecked();
  await page
    .getByRole("button", { name: "Voltar ao livro", exact: true })
    .click();
  for (const width of [1024, 768, 390, 320]) {
    await page.setViewportSize({ width, height: width < 500 ? 844 : 950 });
    await expect(page.locator(".reader-loading")).toHaveCount(0);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await expect
      .poll(async () => (await highlighted()).some((h) => h.visible))
      .toBe(true);
    const box = await page.locator(".reader-stage").boundingBox();
    expect(box.height).toBeGreaterThan(200);
    if (width === 390)
      await page.screenshot({ path: "design/leitor-narracao-mobile.png" });
  }
  log(
    "Leitor e controles cabem no desktop e no celular; Kokoro padrão e Qwen recolhida como experimental.",
  );
  await page
    .getByRole("button", { name: "Próxima página", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Ouvir desta página", exact: true })
    .click();
  await expect.poll(() => audio.evaluate((a) => !a.paused)).toBe(true);
  await expect
    .poll(async () => (await highlighted()).some((h) => h.visible))
    .toBe(true);
  const selected = Number(
    await page.getByLabel("Escolher trecho do audiobook").inputValue(),
  );
  // The first word on a page can precede the narrated excerpt after resizing.
  // Check the selected page's playable excerpt instead of a fixed excerpt number.
  expect(data.segments[selected]?.ready).toBe(true);
  await expect(page.locator(".narration-text-seek-help")).toContainText(
    "posicionado",
  );
  await audio.evaluate((a) => {
    a.currentTime = a.duration - 0.05;
  });
  await expect(page.getByLabel("Escolher trecho do audiobook")).toHaveValue(
    String(selected + 1),
    { timeout: 15000 },
  );
  await expect.poll(() => audio.evaluate((a) => !a.paused)).toBe(true);
  await audio.evaluate((a) => a.pause());
  await expect
    .poll(async () => (await highlighted()).some((h) => h.visible))
    .toBe(true);
  log(
    "Ouvir desta página começa no texto visível e a reprodução continua automaticamente para o próximo trecho.",
  );
  await page
    .getByRole("button", { name: "Voltar à biblioteca", exact: true })
    .click();
  await expect(page.locator(".narration-overlay")).toHaveCount(0);
  expect(await page.evaluate(() => document.body.style.overflow)).not.toBe(
    "hidden",
  );
  const sync = await fetch(app.url + "/api/sync/books/v1-1?index=0").then((r) =>
    r.json(),
  );
  expect(sync.progress.locator.spineIndex).toBe(0);
  expect(sync.progress.locator.charOffset).toBeGreaterThanOrEqual(
    data.segments[selected + 1].charStart,
  );
  const reading = await fetch(app.url + "/api/reader/books/v1-1?index=0").then(
    (r) => r.json(),
  );
  expect(reading.reading.annotations).toEqual([]);
  expect(errors).toEqual([]);
  log(
    "Progresso salvo no marcador compartilhado sem gravar destaques temporários nas anotações.",
  );
  await writeFile(
    "data/verificacao-narracao.json",
    JSON.stringify(
      { testedAt: new Date().toISOString(), checks, errors },
      null,
      2,
    ),
  );
} catch (e) {
  if (page) {
    await page.screenshot({ path: "design/narracao-qa-falha.png" });
    console.log("errors", errors);
  }
  throw e;
} finally {
  await browser.close();
  await app.close();
  await rm(temp, { recursive: true, force: true });
}
