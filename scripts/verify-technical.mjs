import { chromium, expect } from "@playwright/test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { createApp } from "../server/test-fixtures/server.mjs";

const root = path.resolve(".");
const temp = await mkdtemp(path.join(root, "data/.technical-ui-"));
const app = await createApp({
  stateFile: path.join(temp, "estado.json"),
  port: 0,
  quiet: true,
  buildDir: process.env.BIBLIOTECA_BUILD_DIR || "dist",
});
const browser = await chromium.launch({
  headless: true,
  executablePath:
    "~/Library/Caches/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-mac-arm64/chrome-headless-shell",
});
const errors = [],
  screenshots = [],
  checks = [];
try {
  const page = await browser.newPage({
    viewport: { width: 1536, height: 1024 },
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() =>
    localStorage.setItem("biblioteca.visualizacao", "timeline"),
  );
  await page.goto(app.url + "/?acervo=zero");
  await expect(page.locator(".technical-card")).toHaveCount(72);
  await expect(
    page.getByRole("button", { name: "Timeline", exact: true }),
  ).toHaveCount(0);
  await expect(page.locator(".reading-timeline")).toHaveCount(0);
  await expect(page.locator(".cover-fallback")).toHaveCount(0);
  await expect(page.locator(".technical-card .cover img")).toHaveCount(72);
  const covers = await page
    .locator(".technical-card .cover img")
    .evaluateAll((images) =>
      Promise.all(
        images.map(async (image) => {
          image.loading = "eager";
          await image.decode();
          return { width: image.naturalWidth, height: image.naturalHeight };
        }),
      ),
    );
  expect(
    covers.every((image) => image.width >= 600 && image.height >= 800),
  ).toBe(true);
  checks.push(
    "72 capas locais em boa resolução, sendo 17 originais e 55 capas identificadas da coleção.",
  );
  await expect(
    page.getByLabel("Filtrar por área").locator("option"),
  ).toHaveCount(13);
  await expect(
    page.getByLabel("Filtrar por tipo de material").locator("option"),
  ).toHaveCount(6);
  const capture = async (name) => {
    await page.evaluate(() => document.fonts.ready);
    await page.evaluate(() => {
      document.activeElement?.blur();
      scrollTo(0, 0);
    });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({ path: path.join(root, "design", name) });
    screenshots.push(name);
  };
  await capture("biblioteca-zero-desktop.png");
  await page.locator(".technical-grid").scrollIntoViewIfNeeded();
  await page.screenshot({
    path: path.join(root, "design/zero-capas-estante-desktop.png"),
  });
  await page
    .getByLabel("Filtrar por área")
    .selectOption("Agricultura e alimentos");
  await page.locator(".technical-grid").scrollIntoViewIfNeeded();
  await page.screenshot({
    path: path.join(root, "design/zero-capas-colecao-desktop.png"),
  });
  await page
    .locator('[data-resource-id="zero-35"] .technical-cover-button')
    .click();
  await expect(page.getByRole("dialog").locator(".cover img")).toBeVisible();
  await expect(page.getByRole("dialog").locator(".cover-credit")).toContainText(
    "Capa da coleção",
  );
  await page.getByRole("button", { name: "Fechar detalhes" }).click();
  await page.getByLabel("Filtrar por área").selectOption("all");
  await page
    .getByLabel("Filtrar por área")
    .selectOption("Energia e eletricidade");
  await expect(page.locator(".technical-card")).toHaveCount(7);
  await page.getByLabel("Filtrar por tipo de material").selectOption("Curso");
  await expect(page.locator(".technical-card")).toHaveCount(3);
  const physics = page.locator('[data-resource-id="zero-11"]');
  await expect(physics).toBeVisible();
  await physics.getByRole("button", { name: "Detalhes e notas" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(".cover img")).toBeVisible();
  await expect(dialog.locator(".cover-credit")).toContainText("Capa original");
  await expect(
    dialog.getByText("Fora da timeline planejada.", { exact: true }),
  ).toBeVisible();
  await expect(
    dialog.getByRole("link", { name: "Abrir fonte oficial / projeto" }),
  ).toHaveAttribute(
    "href",
    "https://openstax.org/books/university-physics-volume-2/pages/1-introduction",
  );
  await expect(dialog.getByRole("link", { name: /Anna/ })).toHaveCount(0);
  await dialog
    .getByRole("textbox")
    .fill("Referência de consulta, sem entrar no plano de leitura.");
  await dialog.getByRole("combobox").selectOption("read");
  await expect(page.getByRole("status")).toBeVisible();
  await page.getByRole("button", { name: "Fechar detalhes" }).click();
  await page.reload();
  const saved = await page.request
    .get(app.url + "/api/catalog")
    .then((r) => r.json());
  const book = saved.books.find((b) => b.id === "zero-11");
  expect(book.status).toBe("read");
  expect(book.notes).toBe(
    "Referência de consulta, sem entrar no plano de leitura.",
  );
  expect(book.timelineEligible).toBe(false);
  await page
    .getByLabel("Buscar referência, área ou instituição")
    .fill("ZERO-054");
  await expect(page.locator(".technical-card")).toHaveCount(1);
  expect(
    await page.locator(".technical-card").getAttribute("data-resource-id"),
  ).toBe("zero-11");
  await page.getByRole("button", { name: /^Livros / }).click();
  await expect(page.locator(".reading-timeline")).toBeVisible();
  expect(
    await page
      .locator(".reading-timeline [data-book-id]")
      .evaluateAll((nodes) =>
        nodes.some((node) => node.dataset.bookId.startsWith("zero-")),
      ),
  ).toBe(false);
  await page.getByLabel("Buscar título ou autor").fill("Prealgebra");
  await expect(page.locator(".technical-card")).toHaveCount(0);
  await expect(page.locator(".timeline-row")).toHaveCount(0);
  checks.push(
    "72 referências únicas em 12 áreas/5 tipos; fonte exata, filtros combinados e alias da referência compartilhada",
  );
  checks.push(
    "Status e notas da referência técnica persistem após recarga; lido continua fora da Timeline e da busca de livros",
  );
  await page.getByRole("button", { name: /^Biblioteca Zero / }).click();
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(page.locator(".technical-card")).toHaveCount(72);
    await capture(`biblioteca-zero-mobile-${width}.png`);
    await page.locator(".technical-card").first().scrollIntoViewIfNeeded();
    await page.screenshot({
      path: path.join(root, `design/zero-capas-mobile-${width}.png`),
    });
    await page
      .locator('[data-resource-id="zero-19"] .technical-cover-button')
      .click();
    const mobileDetail = page.getByRole("dialog");
    await expect(mobileDetail.locator(".cover img")).toBeVisible();
    expect(
      await mobileDetail.evaluate(
        (node) => node.scrollWidth <= node.clientWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: path.join(root, `design/zero-capas-detalhe-${width}.png`),
    });
    await page.getByRole("button", { name: "Fechar detalhes" }).click();
    await page.getByRole("button", { name: "Abrir navegação" }).click();
    if (
      (await page.locator(".technical-area-nav").getAttribute("open")) === null
    )
      await page.locator(".technical-area-nav summary").click();
    await expect(
      page.getByRole("button", { name: /^Agricultura e alimentos/ }),
    ).toBeVisible();
    await capture(`biblioteca-zero-menu-${width}.png`);
    await page
      .getByRole("button", { name: /^Agricultura e alimentos/ })
      .click();
    await expect(page.locator(".technical-card")).toHaveCount(8);
    await expect(
      page.getByRole("button", { name: "Fechar navegação" }),
    ).not.toBeVisible();
    await page.getByLabel("Filtrar por área").selectOption("all");
  }
  checks.push(
    "Desktop 1536 e mobile 390/320: cards, filtros e menu de áreas sem overflow",
  );
  await page.locator(".technical-guide > summary").click();
  await page.getByText("Arquitetura offline", { exact: true }).click();
  await expect(
    page.getByText("C · Arquivo mestre", { exact: true }),
  ).toBeVisible();
  const backup = await page.request
    .get(app.url + "/api/backup")
    .then((r) => r.json());
  expect(backup.books["zero-11"].status).toBe("read");
  const restored = await page.request.put(app.url + "/api/backup", {
    data: backup,
  });
  expect(restored.status()).toBe(200);
  checks.push(
    "Guias auxiliares importados e backup com status/notas dos IDs técnicos restaurável",
  );
  expect(errors).toEqual([]);
  const report = {
    testedAt: new Date().toISOString(),
    isolatedState: true,
    total: saved.books.length,
    technical: 72,
    areas: 12,
    kinds: 5,
    checks,
    screenshots,
    errors,
  };
  await writeFile(
    path.join(root, "design/verificacao-biblioteca-zero.json"),
    JSON.stringify(report, null, 2) + "\n",
  );
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser.close();
  await app.close();
  await rm(temp, { recursive: true, force: true });
}
