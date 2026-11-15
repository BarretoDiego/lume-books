import { chromium, expect } from "@playwright/test";
import { access, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const installed =
  "~/Library/Caches/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-mac-arm64/chrome-headless-shell";
const executablePath =
  process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ||
  (await access(installed)
    .then(() => installed)
    .catch(() => undefined));
const browser = await chromium.launch({
  headless: true,
  ...(executablePath ? { executablePath } : {}),
});
try {
  const page = await browser.newPage({
    viewport: { width: 1536, height: 1024 },
    reducedMotion: "reduce",
  });
  const errors = [];
  const failures = [];
  const screenshots = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("response", (response) => {
    if (
      response.status() >= 400 &&
      response.url().startsWith("http://127.0.0.1")
    )
      failures.push({ url: response.url(), status: response.status() });
  });
  const initialUrl = new URL(
    process.env.BIBLIOTECA_URL || "http://127.0.0.1:4317/?v=segmentado",
  );
  initialUrl.searchParams.set("acervo", "livros");
  const url = initialUrl.href;
  await page.goto(url);
  await page.locator(".book-card").first().waitFor();
  await page.evaluate(() => document.fonts.ready);
  const catalog = await page.request
    .get(new URL("/api/catalog", url).href)
    .then((response) => response.json());
  const books = catalog.books.filter((book) => book.volume !== "hq");
  const comics = catalog.books.filter((book) => book.volume === "hq");
  await expect(page.locator(".book-card")).toHaveCount(books.length);
  const capture = async (filename, locator) => {
    await page
      .locator(".cover img, .cover-viewport image")
      .evaluateAll((images) =>
        Promise.all(
          images.slice(0, 10).map(async (element) => {
            const image = new Image();
            image.src =
              element.getAttribute("src") || element.getAttribute("href");
            await image.decode();
          }),
        ),
      );
    await page.evaluate(() => {
      document.activeElement?.blur();
      scrollTo(0, 0);
    });
    await page.mouse.move(1500, 0);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    );
    expect(overflow).toBe(false);
    await (locator || page).screenshot({
      path: path.join(root, "design", filename),
    });
    screenshots.push({ filename, overflow });
  };
  await capture("desktop.png");
  await page
    .getByRole("button", { name: "Papéis avulsos", exact: true })
    .click();
  await page.getByRole("dialog").waitFor();
  await capture("detalhes.png");
  await page.getByRole("button", { name: "Fechar detalhes" }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await capture("mobile.png");
  const firstCoverTop = await page
    .locator(".cover")
    .first()
    .evaluate((element) => element.getBoundingClientRect().top);
  await page.setViewportSize({ width: 1536, height: 1024 });
  const nordeste = books.filter(
    (book) => book.collection === "Nordeste" || book.region === "Nordeste",
  );
  const contemporary = books.filter(
    (book) => book.collection === "Literatura contemporânea",
  );
  if (nordeste.length) {
    await page.getByRole("button", { name: /^Nordeste / }).click();
    await expect(page.locator(".book-card")).toHaveCount(nordeste.length);
    await capture("nordeste-desktop.png");
    await page.locator(".reading-route summary").click();
    await capture(
      "nordeste-percurso-desktop.png",
      page.locator(".reading-route"),
    );
    await page.setViewportSize({ width: 390, height: 844 });
    await capture(
      "nordeste-percurso-mobile.png",
      page.locator(".reading-route"),
    );
    await page.locator(".reading-route summary").click();
    await capture("nordeste-mobile.png");
    await page.setViewportSize({ width: 1536, height: 1024 });
  }
  if (contemporary.length) {
    await page
      .getByRole("button", { name: /^Literatura contemporânea / })
      .click();
    await expect(page.locator(".book-card")).toHaveCount(contemporary.length);
    await capture("contemporanea-desktop.png");
    await page.setViewportSize({ width: 390, height: 844 });
    await capture("contemporanea-mobile.png");
    await page.getByRole("button", { name: "Abrir navegação" }).click();
    await capture("colecoes-mobile.png");
    await page.getByRole("button", { name: "Fechar navegação" }).click();
  }
  await page.getByRole("button", { name: /^Quadrinhos / }).click();
  await expect(page.locator(".book-card")).toHaveCount(comics.length);
  await capture("quadrinhos-mobile.png");
  await page.setViewportSize({ width: 1536, height: 1024 });
  await capture("quadrinhos-desktop.png");
  expect(errors).toEqual([]);
  expect(failures).toEqual([]);
  const report = {
    capturedAt: new Date().toISOString(),
    url,
    readOnly: true,
    total: catalog.books.length,
    books: books.length,
    comics: comics.length,
    nordeste: nordeste.length,
    contemporary: contemporary.length,
    routeCount: catalog.routes?.length || 0,
    firstCoverTopMobile: firstCoverTop,
    errors,
    failures,
    screenshots,
  };
  await writeFile(
    path.join(root, "design/captura-producao.json"),
    JSON.stringify(report, null, 2) + "\n",
  );
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser.close();
}
