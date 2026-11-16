import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import * as cheerio from "cheerio";
const run = promisify(execFile),
  root = path.resolve(import.meta.dirname, ".."),
  stage = path.join(root, "data/mcs-staging"),
  curation = JSON.parse(await readFile(path.join(root, "curation/mcs.json"))),
  report = JSON.parse(await readFile(stage + "/report.json")),
  doc = JSON.parse(await readFile(stage + "/catalog.json")),
  index = JSON.parse(await readFile(path.join(root, "data/capas.json"))),
  added = new Set(report.added.map((r) => r.id));
await mkdir(stage + "/cache", { recursive: true });
await mkdir(path.join(root, "public/covers"), { recursive: true });
const norm = (s) =>
  String(s || "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
const words = (s) =>
  norm(s)
    .split(" ")
    .filter(
      (w) =>
        w.length > 2 &&
        !["uma", "dos", "das", "sobre", "com", "para", "uma", "the"].includes(
          w,
        ),
    );
const match = (b, title, authors) => {
  const wanted = words(b.title.split(":")[0]),
    actual = norm(title),
    authorTokens = words(b.author.split(/[;/]/)[0].replace(/\(.*?\)/g, "")),
    a = norm((authors || []).join(" "));
  return (
    wanted.length > 0 &&
    wanted.filter((w) => actual.split(" ").includes(w)).length /
      wanted.length >=
      0.8 &&
    authorTokens.filter((w) => a.split(" ").includes(w)).length >=
      Math.min(2, authorTokens.length)
  );
};
async function cached(url) {
  const file =
    stage +
    "/cache/" +
    createHash("sha256").update(url).digest("hex") +
    ".json";
  try {
    return JSON.parse(await readFile(file));
  } catch {}
  try {
    const r = await fetch(url, {
      headers: {
        "user-agent": "MinhaBiblioteca/1.0 personal catalog metadata",
      },
      signal: AbortSignal.timeout(7000),
    });
    if (!r.ok) return null;
    const text = await r.text();
    const result = { url, text, checkedAt: new Date().toISOString() };
    await writeFile(file, JSON.stringify(result));
    return result;
  } catch {
    return null;
  }
}
async function image(url, id) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!r.ok || !r.headers.get("content-type")?.startsWith("image/"))
      return null;
    const bytes = Buffer.from(await r.arrayBuffer());
    if (bytes.length < 1400 || bytes.length > 3000000) return null;
    const extension = r.headers.get("content-type").includes("png")
        ? "png"
        : "jpg",
      file = "public/covers/" + id + "-mcs." + extension;
    await writeFile(path.join(root, file), bytes);
    const { stdout } = await run("sips", [
      "-g",
      "pixelWidth",
      "-g",
      "pixelHeight",
      path.join(root, file),
    ]);
    const width = Number(stdout.match(/pixelWidth:\s*(\d+)/)?.[1]),
      height = Number(stdout.match(/pixelHeight:\s*(\d+)/)?.[1]);
    if (width < 110 || height < 150 || width / height > 1.05) return null;
    return { file, width, height, coverUrl: url };
  } catch {
    return null;
  }
}
const esc = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (c) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&apos;",
      })[c],
  );
function lines(s, max = 25) {
  const out = [];
  for (const w of s.split(" ")) {
    if (out.length && out.at(-1).length + w.length + 1 <= max)
      out[out.length - 1] += " " + w;
    else out.push(w);
  }
  return out;
}
async function placeholder(b, entry) {
  const title = lines(b.title.split(":")[0], 24).slice(0, 6),
    author = lines(b.author, 34).slice(0, 3),
    color = {
      Emicida: "#153c55",
      Rashid: "#1c4e4a",
      "Fábio Brazza": "#40334f",
      "MC Marechal": "#543f32",
      "DK 47": "#283c53",
      "Mano Brown": "#30483c",
    }[entry.artist];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="1200" viewBox="0 0 800 1200"><rect width="800" height="1200" fill="${color}"/><path d="M64 76H736M64 1085H736" stroke="#e3b666" stroke-width="3"/><text x="64" y="134" font-family="sans-serif" font-size="23" fill="#e3b666">A Biblioteca dos MCs</text><g fill="#fff" font-family="Georgia,serif" font-size="55">${title.map((t, i) => `<text x="64" y="${340 + i * 76}">${esc(t)}</text>`).join("")}</g><g fill="#d6e1e7" font-family="sans-serif" font-size="28">${author.map((t, i) => `<text x="64" y="${850 + i * 42}">${esc(t)}</text>`).join("")}</g><text x="64" y="1144" font-family="sans-serif" font-size="21" fill="#d2dce3">${entry.identityUnresolved ? "Edição a confirmar" : "Capa de referência · catálogo"}</text></svg>`;
  const file = "public/covers/" + b.id + "-mcs-reference.svg";
  await writeFile(path.join(root, file), svg);
  return {
    file,
    width: 800,
    height: 1200,
    source: "Capa de referência criada pelo catálogo; não é capa editorial",
    matched: false,
    checkedAt: new Date().toISOString(),
  };
}
const results = [];
for (const mapping of report.mappings.filter((m) => added.has(m.id))) {
  const b = doc.books.find((b) => b.id === mapping.id),
    entry = curation.entries.find((e) => e.key === mapping.key),
    sources = structuredClone(b.metadata?.sources || []),
    editions = structuredClone(b.metadata?.editions || []);
  let cover = index[b.id]?.matched ? structuredClone(index[b.id]) : null;
  if (!entry.identityUnresolved) {
    const olUrl =
      "https://openlibrary.org/search.json?" +
      new URLSearchParams({
        title: b.title.split(":")[0],
        author: b.author.split(/[;/]/)[0].replace(/\(.*?\)/g, ""),
        limit: "4",
        fields:
          "key,title,author_name,cover_i,isbn,first_publish_year,language,publisher",
      });
    const gbUrl =
      "https://www.googleapis.com/books/v1/volumes?" +
      new URLSearchParams({
        q: entry.isbn
          ? "isbn:" + entry.isbn
          : "intitle:" +
            b.title.split(":")[0] +
            " inauthor:" +
            b.author.split(/[;/]/)[0],
        maxResults: "5",
        printType: "books",
      });
    const [ol, gb] = await Promise.all([cached(olUrl), cached(gbUrl)]);
    const olData = ol ? JSON.parse(ol.text) : null,
      gbData = gb ? JSON.parse(gb.text) : null;
    const found = olData?.docs?.find((d) => match(b, d.title, d.author_name)),
      google = gbData?.items
        ?.map((v) => ({ ...v.volumeInfo, googleId: v.id }))
        .find((v) => match(b, v.title, v.authors));
    if (entry.officialUrl) {
      const page = await cached(entry.officialUrl);
      if (page) {
        const $ = cheerio.load(page.text),
          url = $('meta[property="og:image"]').attr("content");
        if (url && !cover) {
          const img = await image(new URL(url, entry.officialUrl).href, b.id);
          if (img)
            cover = {
              ...img,
              matched: true,
              matchedTitle: b.title,
              matchedAuthors: b.author.split(";"),
              source: "Capa da editora",
              sourceUrl: entry.officialUrl,
              isbn: [entry.isbn],
            };
        }
        sources.push({
          id: "publisher",
          url: entry.officialUrl,
          label: "Ficha da editora",
          kind: "publisher",
          checkedAt: page.checkedAt,
          fields: ["title", "author", "cover"],
          matchMethod: "ISBN da edição informada na ficha",
        });
      }
    }
    if (found) {
      sources.push({
        id: "ol",
        url: "https://openlibrary.org" + found.key,
        label: "Open Library",
        kind: "library",
        checkedAt: ol.checkedAt,
        fields: ["title", "authors", "firstCatalogYear"],
        matchMethod: "Título e autoria conferidos",
      });
      if (!cover && found.cover_i) {
        const url =
            "https://covers.openlibrary.org/b/id/" +
            found.cover_i +
            "-L.jpg?default=false",
          img = await image(url, b.id);
        if (img)
          cover = {
            ...img,
            matched: true,
            matchedTitle: found.title,
            matchedAuthors: found.author_name,
            source: "Open Library · capa de edição de referência",
            sourceUrl: "https://openlibrary.org" + found.key,
            isbn: (found.isbn || []).slice(0, 8),
          };
      }
      b.metadata = {
        checkedAt: new Date().toISOString(),
        recordType: "book",
        work: {
          title: b.title,
          authors: b.author.split(";").map((s) => s.trim()),
          subjects: b.category.split(";").map((s) => s.trim()),
          ...(found.first_publish_year
            ? { firstCatalogYear: found.first_publish_year }
            : {}),
          availableLanguages: found.language || [],
        },
        editions,
        sources,
        gaps: [],
        identityNotes: [],
      };
    }
    if (google) {
      const ids = google.industryIdentifiers || [];
      sources.push({
        id: "google",
        url:
          google.infoLink ||
          "https://books.google.com/books?id=" + google.googleId,
        label: "Google Books",
        kind: "library",
        checkedAt: gb.checkedAt,
        fields: [
          "title",
          "authors",
          "publisher",
          "publicationDate",
          "pageCount",
          "isbn",
        ],
        matchMethod: "Título e autoria conferidos",
      });
      editions.push({
        scope: "reference",
        title: google.title,
        subtitle: google.subtitle,
        authors: google.authors,
        publisher: google.publisher,
        publicationDate: google.publishedDate,
        pageCount: google.pageCount,
        isbn13: ids
          .filter((i) => i.type === "ISBN_13")
          .map((i) => i.identifier),
        isbn10: ids
          .filter((i) => i.type === "ISBN_10")
          .map((i) => i.identifier),
        languages: google.language ? [google.language] : [],
        sourceIds: ["google"],
      });
      if (!cover && google.imageLinks?.thumbnail) {
        const url = google.imageLinks.thumbnail
          .replace(/^http:/, "https:")
          .replace(/zoom=\d+/, "zoom=2")
          .replace(/&edge=curl/, "");
        const img = await image(url, b.id);
        if (img)
          cover = {
            ...img,
            matched: true,
            matchedTitle: google.title,
            matchedAuthors: google.authors,
            source: "Google Books · capa de edição de referência",
            sourceUrl: google.infoLink,
          };
      }
    }
  }
  if (!b.metadata)
    b.metadata = {
      checkedAt: new Date().toISOString(),
      recordType: "book",
      work: {
        title: b.title,
        authors: b.author.split(";").map((s) => s.trim()),
        subjects: b.category.split(";").map((s) => s.trim()),
      },
      editions,
      sources,
      gaps: [],
      identityNotes: [],
    };
  b.metadata.editions = editions;
  b.metadata.sources = sources;
  b.metadata.gaps = [
    ...(!editions.some((e) => e.isbn13?.length || e.isbn10?.length)
      ? ["isbn"]
      : []),
    ...(!editions.some((e) => e.publisher) ? ["publisher"] : []),
  ];
  if (entry.identityUnresolved)
    b.metadata.identityNotes = [entry.reference.note];
  if (!cover && entry.isbn) {
    const url =
        "https://www.companhiadasletras.com.br/images/livros/" +
        entry.isbn +
        "_gg.jpg",
      img = await image(url, b.id);
    if (img)
      cover = {
        ...img,
        matched: true,
        source: "Capa da editora pelo ISBN",
        sourceUrl: entry.officialUrl,
        isbn: [entry.isbn],
      };
  }
  if (!cover) cover = await placeholder(b, entry);
  index[b.id] = { ...cover, checkedAt: new Date().toISOString() };
  results.push({
    id: b.id,
    title: b.title,
    cover: cover.source,
    realCover: cover.matched === true,
    metadataSources: sources.length,
  });
  await writeFile(stage + "/catalog.json", JSON.stringify(doc, null, 2) + "\n");
  await writeFile(
    stage + "/covers.json",
    JSON.stringify(index, null, 2) + "\n",
  );
  await writeFile(stage + "/enrichment.json", JSON.stringify(results, null, 2));
  console.log(b.id, b.title, "—", cover.source);
  await new Promise((resolve) => setTimeout(resolve, 500));
}
console.log(
  JSON.stringify({
    enriched: results.length,
    editorialCovers: results.filter((r) => r.realCover).length,
    referenceCovers: results.filter((r) => !r.realCover).length,
  }),
);
