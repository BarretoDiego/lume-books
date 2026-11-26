import { chromium, expect } from "@playwright/test";
import { mkdtemp, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createApp } from "../server/test-fixtures/server.mjs";

// Catch a picker opening for the wrong book, omitted authors, broken escaping,
// a modal hiding the new links, and a source popup changing the shelf layout.
const root = path.resolve(import.meta.dirname, "..");
const output = await mkdtemp(path.join(os.tmpdir(), "biblioteca-sources-"));
const app = await createApp({
  appRoot: root,
  stateFile: path.join(output, "estado.json"),
  port: 0,
  quiet: true,
  buildDir: process.env.BIBLIOTECA_BUILD_DIR || "dist",
});
const browser = await chromium.launch({
  headless: true,
  executablePath:
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ||
    "~/Library/Caches/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-mac-arm64/chrome-headless-shell",
});
const errors = [];
try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
  });
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(app.url + "/?acervo=livros&visualizacao=shelf");
  const card = page.locator('.book-card[data-book-id="v1-2"]');
  await expect(card).toBeVisible();
  const trigger = card.getByRole("button", {
    name: "Buscar edições de Papéis avulsos",
    exact: true,
  });
  await expect(trigger).toBeVisible({ timeout: 3000 });
  const before = await card.boundingBox();
  await trigger.click();
  const picker = page.getByRole("dialog", {
    name: "Buscar edições de Papéis avulsos",
    exact: true,
  });
  await expect(picker).toBeVisible();
  await expect(
    picker.getByRole("link", { name: /^Project Gutenberg/ }),
  ).toBeVisible();
  for (const platform of [
    "Standard Ebooks",
    "Internet Archive",
    "SciELO Livros",
    "Brasiliana USP",
  ]) {
    await expect(
      picker.getByRole("link", { name: new RegExp("^" + platform) }),
    ).toBeVisible();
  }
  const gutenberg = new URL(
    await picker
      .getByRole("link", { name: /^Project Gutenberg/ })
      .getAttribute("href"),
  );
  expect(gutenberg.hostname).toBe("www.gutenberg.org");
  expect(gutenberg.searchParams.get("query")).toBe(
    "Papéis avulsos Machado de Assis",
  );
  const after = await card.boundingBox();
  expect(after.width).toBe(before.width);
  expect(after.height).toBe(before.height);
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    const box = await picker.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    expect(box.height).toBeLessThanOrEqual(900);
    await page.screenshot({ path: path.join(output, `sources-${width}.png`) });
  }
  await page.keyboard.press("Escape");
  await expect(picker).toBeHidden();
  await expect(trigger).toBeFocused();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await trigger.click();
  await page.mouse.click(5, 5);
  await expect(picker).toBeHidden();
  await card
    .getByRole("button", {
      name: "Ver detalhes de Papéis avulsos",
      exact: true,
    })
    .click();
  const details = page.getByRole("dialog");
  await expect(
    details.getByRole("link", { name: /^Project Gutenberg/ }),
  ).toBeVisible();
  const scielo = new URL(
    await details
      .getByRole("link", { name: /^SciELO Livros/ })
      .getAttribute("href"),
  );
  expect(scielo.searchParams.get("q")).toBe("Papéis avulsos Machado de Assis");
  expect(scielo.searchParams.get("where")).toBe("BOOK");
  await page.goto(app.url + "/?acervo=quadrinhos&visualizacao=shelf");
  await page.locator(".edition-search-trigger").first().click();
  const comicPicker = page.locator(".edition-search-panel:popover-open");
  const anna = new URL(
    await comicPicker.getByRole("link", { name: /^Anna/ }).getAttribute("href"),
  );
  expect(anna.searchParams.has("ext")).toBe(false);
  await page.goto(app.url + "/?acervo=zero");
  const technical = page.locator(".technical-card").first();
  await technical.getByRole("button", { name: /^Buscar fontes de / }).click();
  const techPicker = page.locator(".edition-search-panel:popover-open");
  for (const platform of ["DOAB", "OpenStax", "MIT OpenCourseWare"]) {
    await expect(
      techPicker.getByRole("link", { name: new RegExp("^" + platform) }),
    ).toBeVisible();
  }
  await expect(techPicker.getByRole("link", { name: /^Anna/ })).toHaveCount(0);
  const mit = new URL(
    await techPicker
      .getByRole("link", { name: /^MIT OpenCourseWare/ })
      .getAttribute("href"),
  );
  expect(mit.searchParams.get("q")).toContain("site:ocw.mit.edu ");
  await page.keyboard.press("Escape");
  await technical.getByRole("button", { name: /^Ver detalhes de / }).click();
  await expect(
    page.getByRole("dialog").getByRole("link", { name: /^DOAB/ }),
  ).toBeVisible();
  expect(errors).toEqual([]);
  console.log(
    JSON.stringify({
      result: "PASS",
      shelfPicker: true,
      details: true,
      comics: true,
      technical: true,
      authorInQuery: true,
      layoutPreserved: true,
      keyboardAndOutsideDismiss: true,
      viewports: [1440, 390, 320],
      errors,
      output,
    }),
  );
} finally {
  await browser.close();
  await app.close();
}
