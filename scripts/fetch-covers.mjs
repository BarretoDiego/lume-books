import { mkdir, readFile, writeFile, rename } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readCatalog, normalize } from "../server/catalog.mjs";

const appRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const books = (await readCatalog(path.resolve(appRoot, ".."))).filter(
  (book) => book.volume !== "technical",
);
const indexFile = path.join(appRoot, "data/capas.json");
const index = await readFile(indexFile, "utf8")
  .then(JSON.parse)
  .catch(() => ({}));
await mkdir(path.join(appRoot, "public/covers"), { recursive: true });
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const userAgent =
  "MinhaBibliotecaPessoal/1.0 (personal local catalog; conservative title and author matching)";
let found = 0,
  skipped = 0;

function matches(book, doc) {
  const wanted = normalize(
    book.title
      .split(":")[0]
      .split(" / ")[0]
      .replace(/\s*\(.*$/, ""),
  );
  const actual = normalize(doc.title || "");
  const titleMatches =
    wanted === actual ||
    ((actual.startsWith(wanted + " ") || wanted.startsWith(actual + " ")) &&
      Math.min(wanted.length, actual.length) /
        Math.max(wanted.length, actual.length) >=
        0.65);
  const wantedAuthor = normalize(book.author)
    .split(" e ")[0]
    .replace(/\b(?:org|orgs|et al)\b/g, "")
    .trim()
    .split(" ")
    .filter((word) => word.length > 2 && !["dos", "das", "the"].includes(word));
  const authors = normalize((doc.author_name || []).join(" "));
  const common = wantedAuthor.filter((word) =>
    authors.split(" ").includes(word),
  );
  return (
    titleMatches &&
    common.length >= Math.min(2, wantedAuthor.length) &&
    common.length > 0
  );
}

for (const book of books) {
  if (index[book.id]?.file) {
    skipped++;
    continue;
  }
  try {
    const author = book.author
      .split(" e ")[0]
      .replace(/\([^)]*\)/g, "")
      .trim();
    const query = new URL("https://openlibrary.org/search.json");
    query.search = new URLSearchParams({
      title: book.title
        .split(":")[0]
        .split(" / ")[0]
        .replace(/\s*\(.*$/, ""),
      author,
      limit: "5",
      fields: "key,title,author_name,cover_i,isbn",
    }).toString();
    const response = await fetch(query, {
      headers: { "User-Agent": userAgent },
      signal: AbortSignal.timeout(18000),
    });
    if (!response.ok) {
      if (response.status === 429) await wait(8000);
      throw new Error(`HTTP ${response.status}`);
    }
    const data = await response.json();
    const doc =
      data.docs?.find((doc) => matches(book, doc) && doc.cover_i) ||
      data.docs?.find((doc) => matches(book, doc));
    if (!doc) {
      index[book.id] = { checkedAt: new Date().toISOString(), matched: false };
      continue;
    }
    const metadata = {
      matched: true,
      matchedTitle: doc.title,
      matchedAuthors: doc.author_name,
      source: "Open Library",
      sourceUrl: `https://openlibrary.org${doc.key}`,
      isbn: doc.isbn || [],
      checkedAt: new Date().toISOString(),
    };
    if (doc.cover_i) {
      const coverUrl = `https://covers.openlibrary.org/b/id/${doc.cover_i}-L.jpg?default=false`;
      const cover = await fetch(coverUrl, {
        headers: { "User-Agent": userAgent },
        signal: AbortSignal.timeout(18000),
      });
      if (cover.ok && cover.headers.get("content-type")?.startsWith("image/")) {
        const bytes = new Uint8Array(await cover.arrayBuffer());
        if (bytes.length > 500 && bytes.length < 10_000_000) {
          const file = `public/covers/${book.id}.jpg`;
          await writeFile(path.join(appRoot, file), bytes);
          Object.assign(metadata, { file, coverUrl });
          found++;
        }
      }
    }
    index[book.id] = metadata;
  } catch (error) {
    console.log(`${book.id}: ${error.message}`);
  } finally {
    const temp = indexFile + ".tmp";
    await writeFile(temp, JSON.stringify(index, null, 2) + "\n");
    await rename(temp, indexFile);
    await wait(1100);
  }
}
console.log(
  `${found} capas encontradas nesta execução; ${skipped} já estavam em cache. Metadados em data/capas.json.`,
);
