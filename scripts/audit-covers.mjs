import { readFile, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readCatalog, readDownloads, safeFile } from "../server/catalog.mjs";
import { validateCrop } from "../server/covers.mjs";
const execute = promisify(execFile);
const appRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const libraryRoot = path.resolve(appRoot, "..");
const [allBooks, downloads, index] = await Promise.all([
  readCatalog(libraryRoot, {
    canonicalPath: process.env.BIBLIOTECA_CATALOG_FILE,
  }),
  readDownloads(libraryRoot),
  readFile(path.join(appRoot, "data/capas.json"), "utf8").then(JSON.parse),
]);
const books = allBooks.filter((book) => book.volume !== "technical");
const rows = [];
for (const book of books) {
  const local = downloads.find((item) => item.id === book.id && item.coverPath);
  const localPath =
    local &&
    (await safeFile(libraryRoot, local.coverPath, ["_catalogo/capas"]));
  const cached = index[book.id];
  const cachedPath =
    cached?.file && (await safeFile(appRoot, cached.file, ["public/covers"]));
  const useLocal = Boolean(
    localPath && !(cached?.preferred === true && cachedPath),
  );
  const image = useLocal ? localPath.absolutePath : cachedPath?.absolutePath;
  let width = 0,
    height = 0;
  if (image) {
    const { stdout } = await execute("sips", [
      "-g",
      "pixelWidth",
      "-g",
      "pixelHeight",
      image,
    ]).catch(() => ({ stdout: "" }));
    width = Number(stdout.match(/pixelWidth:\s*(\d+)/)?.[1] || 0);
    height = Number(stdout.match(/pixelHeight:\s*(\d+)/)?.[1] || 0);
  }
  let crop = null;
  if (!useLocal && cached?.crop)
    crop = validateCrop(cached.crop, { width, height });
  const effectiveWidth = crop?.width || width,
    effectiveHeight = crop?.height || height;
  rows.push({
    id: book.id,
    title: book.title,
    author: book.author,
    realCover: Boolean(image && width && height),
    width: effectiveWidth,
    height: effectiveHeight,
    originalWidth: width,
    originalHeight: height,
    crop,
    source: useLocal ? "Capa do arquivo local" : cached?.source || null,
    sourceUrl: useLocal ? local.sourceUrl : cached?.sourceUrl || null,
    imagePath: image ? path.relative(libraryRoot, image) : null,
    lowResolution: Boolean(
      image && (effectiveWidth < 250 || effectiveHeight < 350),
    ),
  });
}
const output = {
  checkedAt: new Date().toISOString(),
  total: rows.length,
  excludedTechnicalReferences: allBooks.length - books.length,
  covered: rows.filter((row) => row.realCover).length,
  lowResolution: rows.filter((row) => row.lowResolution).length,
  rows,
};
await writeFile(
  path.join(appRoot, "data/capas-auditoria.json"),
  JSON.stringify(output, null, 2) + "\n",
);
await writeFile(
  path.join(appRoot, "data/capas-pendentes.json"),
  JSON.stringify(
    rows.filter((row) => !row.realCover),
    null,
    2,
  ) + "\n",
);
console.log(
  JSON.stringify({
    total: output.total,
    covered: output.covered,
    missing: output.total - output.covered,
    lowResolution: output.lowResolution,
  }),
);
