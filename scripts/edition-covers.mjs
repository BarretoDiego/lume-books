import { readFile, writeFile, rename } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readCatalog, normalize } from "../server/catalog.mjs";

const execute = promisify(execFile);
const appRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const books = (await readCatalog(path.resolve(appRoot, ".."))).filter(
  (book) => book.volume !== "technical",
);
const indexFile = path.join(appRoot, "data/capas.json");
const requested = new Set(process.argv.slice(2));
let count = 0;
for (const book of books.filter(
  (book) => !requested.size || requested.has(book.id),
)) {
  const isbns = [
    ...new Set(
      book.sources.flatMap((source) => source.url.match(/97[89]\d{10}/g) || []),
    ),
  ];
  for (const isbn of isbns) {
    try {
      const response = await fetch(
        `https://openlibrary.org/isbn/${isbn}.json`,
        { signal: AbortSignal.timeout(12000) },
      );
      if (
        !response.ok ||
        !response.headers.get("content-type")?.includes("json")
      )
        continue;
      const edition = await response.json();
      if (!edition.covers?.length) continue;
      const wanted = normalize(book.title.split(":")[0])
        .split(" ")
        .filter((word) => word.length > 2);
      const title = normalize(edition.title || "");
      if (
        !wanted.length ||
        wanted.filter((word) => title.includes(word)).length / wanted.length <
          0.8
      )
        continue;
      const url = `https://covers.openlibrary.org/b/id/${edition.covers[0]}-L.jpg?default=false`;
      const image = await fetch(url, { signal: AbortSignal.timeout(12000) });
      if (!image.ok || !image.headers.get("content-type")?.startsWith("image/"))
        continue;
      const file = `public/covers/${book.id}-isbn.jpg`;
      await writeFile(
        path.join(appRoot, file),
        new Uint8Array(await image.arrayBuffer()),
      );
      const { stdout } = await execute("sips", [
        "-g",
        "pixelWidth",
        "-g",
        "pixelHeight",
        path.join(appRoot, file),
      ]);
      const width = Number(stdout.match(/pixelWidth:\s*(\d+)/)?.[1]),
        height = Number(stdout.match(/pixelHeight:\s*(\d+)/)?.[1]);
      if (width < 200 || height < 300 || width / height > 0.9) continue;
      const index = JSON.parse(await readFile(indexFile, "utf8"));
      index[book.id] = {
        ...index[book.id],
        matched: true,
        matchedTitle: edition.title,
        matchedAuthors: [book.author],
        file,
        width,
        height,
        isbn: [isbn],
        language: book.language,
        source: "Open Library · edição pelo ISBN da fonte",
        sourceUrl: `https://openlibrary.org/isbn/${isbn}`,
        coverUrl: url,
        checkedAt: new Date().toISOString(),
      };
      await writeFile(
        indexFile + ".edition.tmp",
        JSON.stringify(index, null, 2) + "\n",
      );
      await rename(indexFile + ".edition.tmp", indexFile);
      console.log(`${book.id}: edição ISBN ${isbn}, ${width}×${height}`);
      count++;
      break;
    } catch {
      /* Uma fonte indisponível não apaga a capa anterior. */
    } finally {
      await new Promise((resolve) => setTimeout(resolve, 1100));
    }
  }
}
console.log(`${count} capas de edições específicas encontradas.`);
