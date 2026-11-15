import { readFile, writeFile, copyFile, rename } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readCatalog, safeFile, normalize } from "../server/catalog.mjs";
import { validateCrop } from "../server/covers.mjs";

const execute = promisify(execFile);
const appRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const libraryRoot = path.resolve(appRoot, "..");
const books = await readCatalog(libraryRoot, {
  canonicalPath: process.env.BIBLIOTECA_CATALOG_FILE,
});
const indexFile = path.join(appRoot, "data/capas.json");
const files = process.argv.slice(2);
if (!files.length)
  throw new Error(
    "Uso: node scripts/import-cover-shard.mjs /caminho/manifest.json [...]",
  );
async function dimensions(file) {
  const { stdout } = await execute("sips", [
    "-g",
    "pixelWidth",
    "-g",
    "pixelHeight",
    file,
  ]);
  return {
    width: Number(stdout.match(/pixelWidth:\s*(\d+)/)?.[1] || 0),
    height: Number(stdout.match(/pixelHeight:\s*(\d+)/)?.[1] || 0),
  };
}
let imported = 0;
for (const input of files) {
  const data = JSON.parse(await readFile(input, "utf8"));
  const entries = Array.isArray(data) ? data : data.items;
  if (!Array.isArray(entries))
    throw new Error("Shard deve ser array ou {items: [...]}");
  for (const entry of entries) {
    try {
      const book = books.find((book) => book.id === entry.id);
      if (!book) throw new Error("ID desconhecido");
      if (
        !entry.matchedTitle ||
        !entry.matchedAuthors?.length ||
        !/^https?:\/\//.test(entry.sourceUrl || "")
      )
        throw new Error("Metadados de correspondência incompletos");
      const title = normalize(
        book.title
          .split(":")[0]
          .split(" / ")[0]
          .replace(/\s*\(.*$/, ""),
      );
      const matched = normalize(entry.matchedTitle);
      const closeTitle = matched.includes(title) || title.includes(matched);
      if (
        !closeTitle &&
        !(
          entry.verifiedCorrespondence === true &&
          typeof entry.matchEvidence === "string" &&
          entry.matchEvidence.length >= 25
        )
      )
        throw new Error(
          "Título traduzido/divergente requer verifiedCorrespondence:true e matchEvidence verificável",
        );
      const expectedAuthors = normalize(book.author)
        .split(" ")
        .filter(
          (word) =>
            word.length >= 3 &&
            !["dos", "das", "org", "orgs", "the"].includes(word),
        );
      const actualAuthors = normalize(entry.matchedAuthors.join(" ")).split(
        " ",
      );
      if (
        !expectedAuthors.some((word) => actualAuthors.includes(word)) &&
        !(
          entry.verifiedCorrespondence === true &&
          entry.matchEvidence?.length >= 25
        )
      )
        throw new Error(
          "Autor divergente requer evidência explícita de correspondência",
        );
      const safe = await safeFile(libraryRoot, entry.imagePath, [
        "_catalogo/capas-web-shards",
        "_catalogo/capas",
      ]);
      if (!safe)
        throw new Error("Imagem fora dos diretórios permitidos ou ausente");
      const size = await dimensions(safe.absolutePath);
      const crop = validateCrop(entry.crop, size);
      const effectiveSize = crop || size;
      const verifiedLandscape =
        entry.allowLandscape === true &&
        entry.verifiedCorrespondence === true &&
        typeof entry.matchEvidence === "string" &&
        entry.matchEvidence.length >= 25;
      if (
        effectiveSize.width < 100 ||
        effectiveSize.height < 150 ||
        (effectiveSize.width > effectiveSize.height * 1.5 && !verifiedLandscape)
      )
        throw new Error(
          `Imagem inadequada: ${effectiveSize.width}×${effectiveSize.height}`,
        );
      const index = await readFile(indexFile, "utf8")
        .then(JSON.parse)
        .catch(() => ({}));
      const previous = index[book.id];
      let previousSize = { width: 0, height: 0 };
      if (previous?.file)
        previousSize = await dimensions(
          path.join(appRoot, previous.file),
        ).catch(() => previousSize);
      const previousEffectiveSize = previous?.crop || previousSize;
      const lowerResolution =
        effectiveSize.width * effectiveSize.height <
        previousEffectiveSize.width * previousEffectiveSize.height;
      const sameLanguagePreferred =
        entry.language === book.language &&
        previous?.language !== book.language;
      const flatCoverPreferred =
        previousEffectiveSize.width / previousEffectiveSize.height > 0.95 &&
        effectiveSize.width / effectiveSize.height < 0.86 &&
        effectiveSize.width >= 250 &&
        effectiveSize.height >= 350;
      if (
        lowerResolution &&
        !sameLanguagePreferred &&
        !flatCoverPreferred &&
        previous?.file
      ) {
        console.log(
          `${entry.id}: preservada imagem anterior de maior resolução`,
        );
        continue;
      }
      const extension = path.extname(safe.absolutePath).toLowerCase();
      if (![".jpg", ".jpeg", ".png", ".webp"].includes(extension))
        throw new Error("Formato de imagem não aceito");
      const file = `public/covers/${book.id}-complementar${extension === ".jpeg" ? ".jpg" : extension}`;
      await copyFile(safe.absolutePath, path.join(appRoot, file));
      index[book.id] = {
        ...entry,
        ...size,
        originalWidth: size.width,
        originalHeight: size.height,
        crop,
        file,
        matched: true,
        bibliographicUrl:
          [
            entry.bibliographicUrl,
            previous?.bibliographicUrl,
            previous?.source === "Open Library" ? previous.sourceUrl : null,
          ].find((value) => {
            try {
              return (
                typeof value === "string" &&
                ["http:", "https:"].includes(new URL(value).protocol)
              );
            } catch {
              return false;
            }
          }) || null,
        checkedAt: new Date().toISOString(),
      };
      await writeFile(
        indexFile + ".import.tmp",
        JSON.stringify(index, null, 2) + "\n",
      );
      await rename(indexFile + ".import.tmp", indexFile);
      console.log(
        `${entry.id}: importada ${size.width}×${size.height} · ${entry.source}`,
      );
      imported++;
    } catch (error) {
      console.log(`${entry.id || "?"}: não importada · ${error.message}`);
    }
  }
}
console.log(`${imported} capas importadas.`);
