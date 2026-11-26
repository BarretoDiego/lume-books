import { chromium, expect } from "@playwright/test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { createApp } from "../server/test-fixtures/server.mjs";
const temp = await mkdtemp(path.resolve("data/.sidebar-qa-"));
const app = await createApp({
  stateFile: path.join(temp, "estado.json"),
  port: 0,
  quiet: true,
  buildDir: process.env.BIBLIOTECA_BUILD_DIR || "dist-sidebar-qa",
});
const browser = await chromium.launch({
  headless: true,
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
    viewport: { width: 1440, height: 960 },
    reducedMotion: "reduce",
  });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(app.url + "/?acervo=livros&visualizacao=shelf");
  await expect(page.locator(".book-card")).toHaveCount(323);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: "design/lateral-nova-desktop.png" });
  for (const [width, height] of [
    [1536, 1024],
    [1280, 768],
    [1024, 640],
  ]) {
    await page.setViewportSize({ width, height });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    const metrics = await page.locator(".sidebar").evaluate((el) => ({
      overflow: [...el.querySelectorAll("*")].filter(
        (n) =>
          ["auto", "scroll"].includes(getComputedStyle(n).overflowY) &&
          n.scrollHeight > n.clientHeight + 1,
      ).length,
      navMax: getComputedStyle(el.querySelector(".group-nav")).maxHeight,
      footerBottom: el.querySelector(".sidebar-bottom").getBoundingClientRect()
        .bottom,
      footerHeight: el.querySelector(".sidebar-bottom").getBoundingClientRect()
        .height,
    }));
    expect(metrics.overflow).toBeLessThanOrEqual(1);
    expect(metrics.navMax).toBe("none");
    expect(metrics.footerBottom).toBeLessThanOrEqual(height);
    expect(metrics.footerHeight).toBeLessThan(100);
    await page.locator(".group-nav .nav-item").last().click();
    await expect(page.locator(".group-nav .nav-item").last()).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await page
      .getByRole("button", { name: "Limpar filtros da navegação" })
      .click();
  }
  log(
    "Uma única área de rolagem, grupos sem altura limitada e rodapé acessível em janelas altas e baixas.",
  );
  await page.setViewportSize({ width: 1440, height: 960 });
  const search = page.getByLabel("Buscar grupos na navegação");
  await search.fill("filosofia");
  await expect(page.locator(".group-nav .nav-item")).toHaveCount(2);
  await expect(page.locator(".book-card")).toHaveCount(323);
  await page.getByRole("button", { name: "Limpar busca de grupos" }).click();
  await page.getByLabel("Organizar biblioteca por").selectOption("author");
  await page.getByLabel("Buscar autores na navegação").fill("conceicao");
  await expect(page.locator(".group-nav")).toContainText("Conceição");
  await page.getByLabel("Buscar autores na navegação").fill("Henry");
  await page
    .locator(".group-nav .nav-item")
    .filter({ hasText: "Henry Bugalho" })
    .click();
  await expect(page.locator(".book-card")).toHaveCount(2);
  await page.reload();
  await expect(page.locator(".book-card")).toHaveCount(2);
  await expect(page.getByLabel("Organizar biblioteca por")).toHaveValue(
    "author",
  );
  await page
    .getByRole("button", { name: "Limpar filtros da navegação" })
    .click();
  await page.getByLabel("Organizar biblioteca por").selectOption("theme");
  const catalog = await fetch(app.url + "/api/catalog").then((r) => r.json());
  const downloaded = catalog.books.filter(
    (b) =>
      b.volume !== "hq" &&
      b.volume !== "technical" &&
      b.status === "downloaded",
  ).length;
  await page
    .locator(".sidebar-statuses button")
    .filter({ hasText: "Baixado" })
    .click();
  await expect(page.locator(".book-card")).toHaveCount(downloaded);
  await page
    .getByRole("button", { name: "Limpar filtros da navegação" })
    .click();
  await expect(page.locator(".book-card")).toHaveCount(323);
  log(
    "Busca de grupos/autores sem acentos, seleção persistente no endereço e filtros de leitura funcionando.",
  );
  await page.locator(".sidebar-data > summary").click();
  await expect(
    page.getByRole("link", { name: "Exportar backup", exact: true }),
  ).toHaveAttribute("href", "/api/backup");
  await expect(
    page.getByRole("button", { name: "Restaurar backup", exact: true }),
  ).toBeVisible();
  await page.locator(".sidebar-data > summary").click();
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(page.locator(".sidebar")).toBeHidden();
    await page.getByRole("button", { name: "Abrir navegação" }).click();
    await expect(
      page.getByRole("dialog", { name: "Navegação da biblioteca" }),
    ).toBeVisible();
    expect(await page.locator("#main").evaluate((n) => n.inert)).toBe(true);
    await page.screenshot({ path: `design/lateral-nova-mobile-${width}.png` });
    await expect(
      page.getByRole("button", { name: "Fechar navegação" }),
    ).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    expect(
      await page.evaluate(() =>
        Boolean(document.activeElement.closest(".sidebar")),
      ),
    ).toBe(true);
    await page.keyboard.press("Tab");
    await expect(
      page.getByRole("button", { name: "Fechar navegação" }),
    ).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.locator(".sidebar")).toBeHidden();
    await expect(
      page.getByRole("button", { name: "Abrir navegação" }),
    ).toBeFocused();
    expect(await page.locator("#main").evaluate((n) => n.inert)).toBe(false);
    expect(await page.evaluate(() => document.body.style.overflow)).not.toBe(
      "hidden",
    );
    await page.getByRole("button", { name: "Abrir navegação" }).click();
    await page.getByLabel("Buscar grupos na navegação").fill("memoria");
    await page
      .locator(".group-nav .nav-item")
      .filter({ hasText: "História e memória" })
      .click();
    await expect(page.locator(".sidebar")).toBeHidden();
    expect(await page.locator(".book-card").count()).toBeGreaterThan(0);
    await page.getByRole("button", { name: "Abrir navegação" }).click();
    await page
      .getByRole("button", { name: "Limpar filtros da navegação" })
      .click();
    await page.getByRole("button", { name: "Limpar busca de grupos" }).click();
    await page.getByRole("button", { name: "Fechar navegação" }).click();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  }
  log(
    "Navegação móvel com foco contido, fechamento por Escape, retorno ao botão e rolagem da página restaurada.",
  );
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.getByRole("button", { name: /^Biblioteca Zero / }).click();
  await expect(page.locator(".technical-card")).toHaveCount(72);
  await page.getByLabel("Buscar áreas na navegação").fill("energia");
  await expect(page.locator(".technical-area-nav nav button")).toHaveCount(1);
  await page.locator(".technical-area-nav nav button").click();
  await expect(page.locator(".technical-card")).toHaveCount(7);
  await page
    .getByRole("button", { name: "Limpar filtros da navegação" })
    .click();
  await page.getByRole("button", { name: "Limpar busca de grupos" }).click();
  await page.screenshot({ path: "design/lateral-nova-zero.png" });
  await page.getByRole("button", { name: /^Quadrinhos / }).click();
  await expect(page.locator(".book-card")).toHaveCount(43);
  await expect(page.locator(".sidebar")).toContainText("Todos os quadrinhos");
  log(
    "Áreas da Biblioteca Zero e quadrinhos mantêm seus filtros e acervos separados.",
  );
  expect(errors).toEqual([]);
  await writeFile(
    "data/verificacao-lateral.json",
    JSON.stringify(
      { testedAt: new Date().toISOString(), checks, errors },
      null,
      2,
    ),
  );
} catch (e) {
  if (page) await page.screenshot({ path: "design/lateral-qa-falha.png" });
  console.log({ errors });
  throw e;
} finally {
  await browser.close();
  await app.close();
  await rm(temp, { recursive: true, force: true });
}
