import { readFile, writeFile, mkdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
const root = path.resolve(".."),
  folder = path.resolve("data/metadata-cache");
await mkdir(folder, { recursive: true });
const books = JSON.parse(
    await readFile(root + "/_catalogo/biblioteca-unificada.json"),
  ).books,
  covers = JSON.parse(await readFile("data/capas.json")),
  files = JSON.parse(await readFile(root + "/_catalogo/downloads.json")).items;
const jobs = new Map();
function add(url, id, purpose) {
  try {
    const u = new URL(url);
    if (!["http:", "https:"].includes(u.protocol) || u.username || u.password)
      return;
    if (/\.(?:pdf|epub|zip|m4a|mp3|wav|jpe?g|png|webp|svg)$/i.test(u.pathname))
      return;
    if (
      /search\.worldcat|goodreads|annas-archive|google\.com\/search|amazon\./.test(
        u.hostname,
      )
    )
      return;
    u.hash = "";
    url = u.href;
    const old = jobs.get(url) || { url, ids: [], purposes: [] };
    if (id && !old.ids.includes(id)) old.ids.push(id);
    if (!old.purposes.includes(purpose)) old.purposes.push(purpose);
    jobs.set(url, old);
  } catch {}
}
function isbnValues(value) {
  const text = typeof value === "string" ? value : JSON.stringify(value || "");
  return [...text.matchAll(/(?:97[89][ -]?)?(?:\d[ -]?){9}[\dXx]/g)]
    .map((m) => m[0].replace(/[^\dX]/gi, "").toUpperCase())
    .filter((s) => [10, 13].includes(s.length));
}
const allIsbn = new Set();
const isbnOwners = {};
for (const b of books) {
  const cover = covers[b.id] || {},
    local = files.filter((f) => f.id === b.id);
  const urls = [
    ...b.sources.map((s) => s.url),
    b.bibliographicUrl,
    b.verifiedEdition?.sourceUrl,
    cover.bibliographicUrl,
    cover.sourceUrl,
  ].filter(Boolean);
  for (let url of [...new Set(urls)].slice(0, 4)) {
    if (/companhiadasletras\.com\.br\/livro\/(\d{13})\/?$/.test(url)) {
      const isbn = url.match(/(\d{13})/)[1];
      const slug = b.title
        .normalize("NFD")
        .replace(/\p{M}/gu, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "");
      url = url.replace(/\/$/, "") + "/" + slug;
    }
    if (/openlibrary.org\/(?:books|works|isbn)\//.test(url)) {
      const m = url.match(
        /https?:\/\/openlibrary.org\/(?:books\/OL\d+M|works\/OL\d+W|isbn\/[\dX]+)/,
      );
      if (m) add(m[0] + ".json", b.id, "library-record");
    } else add(url, b.id, "official-page");
  }
  for (const isbn of isbnValues([
    cover.isbn,
    b.verifiedEdition?.isbn,
    ...local.map((f) => f.editionMetadata),
    ...local.map((f) => f.edition),
  ])) {
    allIsbn.add(isbn);
    (isbnOwners[isbn] ??= []).push(b.id);
  }
  if (b.volume === "technical") {
    const source = b.sources.find((s) => /openstax.org\/books\//.test(s.url));
    if (source) {
      const slug = source.url.match(/\/books\/([^/]+)/)[1];
      add(
        "https://openstax.org/apps/cms/api/v2/pages/?type=books.Book&slug=" +
          slug,
        b.id,
        "openstax-index",
      );
    }
  } else {
    const title = b.title
      .split(" / ")[0]
      .split(" — ")[0]
      .replace(/\s*\(.*$/, "")
      .split(":")[0];
    const author = b.author.replace(/\([^)]*\)/g, "").split(/;| e /)[0];
    const p = new URLSearchParams({
      title,
      author,
      fields:
        "key,title,author_name,author_key,first_publish_year,edition_key,isbn,language,subject,place,time,publisher,number_of_pages_median,editions",
      limit: "4",
    });
    add("https://openlibrary.org/search.json?" + p, b.id, "work-search");
  }
}
const isbns = [...allIsbn];
for (let i = 0; i < isbns.length; i += 20)
  add(
    "https://openlibrary.org/api/books?bibkeys=" +
      isbns
        .slice(i, i + 20)
        .map((v) => "ISBN:" + v)
        .join(",") +
      "&jscmd=data&format=json",
    null,
    "isbn-batch",
  );
await writeFile(
  "data/metadata-jobs.json",
  JSON.stringify({ jobs: [...jobs.values()], isbnOwners }, null, 2),
);
const reservations = new Map(),
  queue = [...jobs.values()];
let cursor = 0,
  done = 0,
  cached = 0,
  failed = 0;
const records = [];
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
async function get(job) {
  const key = createHash("sha256").update(job.url).digest("hex");
  const meta = folder + "/" + key + ".json";
  try {
    const prior = JSON.parse(await readFile(meta));
    if (prior.status === 200 && prior.bodyFile) {
      records.push({ ...job, ...prior });
      cached++;
      return;
    }
  } catch {}
  const host = new URL(job.url).hostname;
  const now = Date.now();
  const at = Math.max(now, reservations.get(host) || 0);
  reservations.set(host, at + (/openlibrary/.test(host) ? 1100 : 450));
  if (at > now) await pause(at - now);
  let record = { ...job, key, checkedAt: new Date().toISOString() };
  try {
    const r = await fetch(job.url, {
      headers: {
        "User-Agent":
          "BibliotecaMetadata/1.0 (personal catalog; github.com/BarretoDiego)",
        Accept: "application/json,text/html;q=0.9",
      },
      signal: AbortSignal.timeout(18000),
    });
    record = {
      ...record,
      status: r.status,
      finalUrl: r.url,
      contentType: r.headers.get("content-type"),
    };
    if (
      !/json|html|text\/plain/.test(record.contentType || "") ||
      Number(r.headers.get("content-length") || 0) > 4000000
    ) {
      await r.body?.cancel();
      record.error = "Non-metadata response skipped";
      await writeFile(meta, JSON.stringify(record));
      records.push(record);
      return;
    }
    const bytes = new Uint8Array(await r.arrayBuffer());
    const hint = new TextDecoder("latin1").decode(bytes.slice(0, 5000));
    const encoding =
      (record.contentType || "").match(/charset\s*=\s*([^;\s]+)/i)?.[1] ||
      hint.match(/charset\s*=\s*["']?([\w-]+)/i)?.[1] ||
      "utf-8";
    let raw;
    try {
      raw = new TextDecoder(encoding).decode(bytes);
    } catch {
      raw = new TextDecoder().decode(bytes);
    }
    if (raw.length < 4000000) {
      record.bodyFile = key + ".body";
      await writeFile(folder + "/" + record.bodyFile, raw);
    } else record.error = "Response too large";
    if (!r.ok) failed++;
  } catch (e) {
    record.error = e.message;
    failed++;
  }
  await writeFile(meta, JSON.stringify(record));
  records.push(record);
}
await Promise.all(
  Array.from({ length: 5 }, async () => {
    while (cursor < queue.length) {
      await get(queue[cursor++]);
      done++;
      if (done % 25 === 0) {
        await writeFile(
          "data/metadata-fetch-index.json",
          JSON.stringify({
            records,
            done,
            total: queue.length,
            cached,
            failed,
          }),
        );
        console.log(
          JSON.stringify({ done, total: queue.length, cached, failed }),
        );
      }
    }
  }),
);
await writeFile(
  "data/metadata-fetch-index.json",
  JSON.stringify({ records, done, total: queue.length, cached, failed }),
);
console.log(
  JSON.stringify({ done, total: queue.length, cached, failed, complete: true }),
);
