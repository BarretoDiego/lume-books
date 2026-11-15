import { readFile, writeFile, rename } from "node:fs/promises";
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
const file = path.join(appRoot, "data/capas.json");
const decode = (value) =>
  value
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#(?:0*39|x27);/g, "'");
function meta(html, name) {
  const tags = html.match(/<meta\b[^>]*>/gi) || [];
  for (const tag of tags) {
    const attrs = Object.fromEntries(
      [...tag.matchAll(/([\w:-]+)\s*=\s*["']([^"']*)["']/g)].map((match) => [
        match[1].toLowerCase(),
        decode(match[2]),
      ]),
    );
    if (attrs.property === name || attrs.name === name) return attrs.content;
  }
}
let found = 0;
for (const book of books.filter((book) => book.volume === 1)) {
  const source = book.sources.find(
    (source) => !/gutenberg|rosalux/.test(source.url),
  );
  if (!source) continue;
  try {
    const response = await fetch(source.url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; MinhaBibliotecaPessoal/1.0)",
      },
      signal: AbortSignal.timeout(12000),
    });
    if (!response.ok) continue;
    const html = await response.text();
    const title = normalize(
      meta(html, "og:title") ||
        html.match(/<title>(.*?)<\/title>/is)?.[1] ||
        "",
    );
    const wanted = normalize(book.title.split(":")[0])
      .split(" ")
      .filter(
        (word) =>
          word.length >= 3 &&
          !["dos", "das", "uma", "para", "com"].includes(word),
      );
    if (
      !wanted.length ||
      wanted.filter((word) => title.includes(word)).length / wanted.length < 0.8
    )
      continue;
    const image = meta(html, "og:image") || meta(html, "twitter:image");
    if (!image || !/^https?:/.test(new URL(image, response.url).href)) continue;
    const imageUrl = new URL(image, response.url).href;
    const cover = await fetch(imageUrl, { signal: AbortSignal.timeout(12000) });
    const type = cover.headers.get("content-type") || "";
    if (!cover.ok || !/image\/(jpeg|jpg|png|webp)/.test(type)) continue;
    const bytes = new Uint8Array(await cover.arrayBuffer());
    if (bytes.length < 1500 || bytes.length > 10_000_000) continue;
    const ext = type.includes("png")
      ? "png"
      : type.includes("webp")
        ? "webp"
        : "jpg";
    const relative = `public/covers/${book.id}-editora.${ext}`;
    await writeFile(path.join(appRoot, relative), bytes);
    const current = await readFile(file, "utf8")
      .then(JSON.parse)
      .catch(() => ({}));
    const previous = current[book.id];
    current[book.id] = {
      matched: true,
      matchedTitle: book.title,
      matchedAuthors: [book.author],
      source: source.label,
      sourceUrl: source.url,
      bibliographicUrl:
        previous?.bibliographicUrl ||
        (previous?.source === "Open Library" ? previous.sourceUrl : undefined),
      file: relative,
      coverUrl: imageUrl,
      checkedAt: new Date().toISOString(),
    };
    await writeFile(
      file + ".publisher.tmp",
      JSON.stringify(current, null, 2) + "\n",
    );
    await rename(file + ".publisher.tmp", file);
    found++;
    console.log(`${book.id}: capa da editora encontrada`);
  } catch {
    /* A tipografia e a capa bibliográfica continuam disponíveis sem depender da editora. */
  }
}
console.log(`${found} capas de editoras/fontes indicadas no catálogo.`);
