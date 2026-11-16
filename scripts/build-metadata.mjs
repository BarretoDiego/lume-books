import { readFile, writeFile, readdir, mkdir, rename } from "node:fs/promises";
import path from "node:path";
import {
  text,
  norm,
  validIsbn,
  isbnList,
  normalizeLanguage,
  unique,
  names,
  matchRecord,
  htmlRecords,
  openLibraryRecord,
  list,
} from "../server/bibliography.mjs";
const app = path.resolve(import.meta.dirname, ".."),
  root = path.resolve(app, ".."),
  data = path.join(app, "data"),
  cache = path.join(data, "metadata-cache");
const read = async (p) => JSON.parse(await readFile(p, "utf8"));
const books = (
  await read(path.join(root, "_catalogo/biblioteca-unificada.json"))
).books;
const covers = await read(path.join(data, "capas.json"));
const downloads = (await read(path.join(root, "_catalogo/downloads.json")))
  .items;
const local = await read(path.join(data, "metadata-local-files.json"));
const jobs = await read(path.join(data, "metadata-jobs.json"));
const checkedAt = new Date().toISOString();
const fetched = [];
for (const f of await readdir(cache)) {
  if (!f.endsWith(".json")) continue;
  try {
    fetched.push(await read(path.join(cache, f)));
  } catch {}
}
let trustedTitles = [];
try {
  trustedTitles = await read(path.join(data, "metadata-frontmatter.json"));
} catch {}
for (const book of books) {
  const c = covers[book.id] || {};
  book.aliases = unique(
    [
      ...(book.aliases || []),
      book.verifiedEdition?.title,
      ...(c.matched ? [c.matchedTitle, c.publishedTitle, c.originalTitle] : []),
      ...trustedTitles
        .filter((f) => f.bookId === book.id)
        .map((f) => f.sourceEditionTitle),
    ].filter(Boolean),
  );
}
let reviewed = [];
try {
  reviewed = await read(path.join(data, "metadata-reviewed.json"));
} catch {}
for (const ref of reviewed) {
  const b = books.find((b) => b.id === ref.id);
  if (b && ref.aliases)
    b.aliases = unique([...(b.aliases || []), ...ref.aliases]);
}
const authorMap = new Map();
for (const f of fetched) {
  if (
    !/openlibrary\.org\/authors\//.test(f.url) ||
    f.status !== 200 ||
    !f.bodyFile
  )
    continue;
  try {
    const a = JSON.parse(await readFile(path.join(cache, f.bodyFile), "utf8"));
    if (a.key && a.name) authorMap.set(a.key, a.name);
  } catch {}
}
function ol(data) {
  const r = openLibraryRecord(data);
  if (!r.authors.length)
    r.authors = unique(
      list(data.authors)
        .map((a) => authorMap.get(a.key || a.author?.key))
        .filter(Boolean),
    );
  return r;
}
const byId = new Map(books.map((b) => [b.id, b])),
  index = {},
  rejected = [],
  extraJobs = [];
function allIsbns(value) {
  const raw = typeof value === "string" ? value : JSON.stringify(value || "");
  return unique(
    [...raw.matchAll(/(?:97[89][ -]?)?(?:\d[ -]?){9}[\dXx]/g)]
      .map((m) => validIsbn(m[0]))
      .filter(Boolean),
  );
}
const personNames = (value) =>
  names(value).filter(
    (n) =>
      !/calibre|sigil|adobe|epubto|unknown|desconhecid|microsoft|elivros/i.test(
        n,
      ),
  );
const ownISBN = {};
for (const b of books) {
  ownISBN[b.id] = allIsbns([
    covers[b.id]?.isbn,
    covers[b.id]?.edition,
    b.verifiedEdition?.isbn,
    ...downloads
      .filter((f) => f.id === b.id)
      .map((f) => [f.editionMetadata, f.edition, f.originalDownloadName]),
  ]);
  index[b.id] = {
    checkedAt,
    recordType:
      b.volume === "technical" &&
      /Acervo|Wiki|Portal|Documenta|Curso|Ferramenta/i.test(b.kind || "")
        ? "resource"
        : b.volume === "hq"
          ? "comic"
          : "book",
    work: {
      title: b.title,
      authors: names(String(b.author).split(/\s+e\s+|;/)),
      subjects: unique([...(b.areas || []), b.category].filter(Boolean)),
    },
    editions: [],
    sources: [],
    gaps: [],
    attempts: 0,
  };
  if (b.volume === "technical")
    index[b.id].resource = {
      type: b.kind || "Referência",
      institution: b.author,
      areas: b.areas || [b.category],
      access: [],
      licenses: [],
    };
}
function sourceFor(entry, url, label, kind, fields, method, at = checkedAt) {
  if (!url || !fields.length) return null;
  const safe = /^https?:\/\//.test(url) || url.startsWith("/api/files/");
  if (!safe) return null;
  let src = entry.sources.find(
    (s) =>
      s.url === url &&
      (s.kind === "prior-curation") === (kind === "prior-curation"),
  );
  if (!src) {
    src = {
      id: "s" + (entry.sources.length + 1),
      url,
      label: label || new URL(url, "http://local").hostname,
      kind,
      checkedAt: at,
      fields: [],
      matchMethod: method,
    };
    entry.sources.push(src);
  }
  src.fields = unique([...src.fields, ...fields]);
  return src.id;
}
function addEdition(entry, record, source) {
  const clean = { ...record };
  delete clean.type;
  delete clean.workKeys;
  delete clean.firstCatalogYear;
  delete clean.firstCatalogDate;
  delete clean.people;
  delete clean.places;
  delete clean.periods;
  clean.scope = record.scope || "reference";
  clean.sourceIds = [source];
  for (const key of Object.keys(clean))
    if (
      clean[key] == null ||
      clean[key] === "" ||
      (Array.isArray(clean[key]) && !clean[key].length)
    )
      delete clean[key];
  if (clean.scope === "local" && clean.fileHash) {
    const same = entry.editions.find(
      (e) => e.scope === "local" && e.fileHash === clean.fileHash,
    );
    if (same) {
      const sources = unique([...same.sourceIds, ...clean.sourceIds]);
      Object.assign(same, clean, { sourceIds: sources });
      return;
    }
  }
  const signature = (r) =>
    JSON.stringify([
      r.scope,
      r.fileHash,
      r.title,
      r.publisher,
      r.publicationDate,
      r.pageCount,
      r.format,
      r.isbn13,
      r.isbn10,
    ]);
  const existing = entry.editions.find(
    (e) => signature(e) === signature(clean),
  );
  if (existing) existing.sourceIds = unique([...existing.sourceIds, source]);
  else entry.editions.push(clean);
}
function apply(id, record, src, { linked = false, reviewed = false } = {}) {
  const b = byId.get(id),
    entry = index[id];
  if (!entry) return;
  const match = reviewed
    ? { accepted: true, method: "reviewed-official-reference" }
    : linked
      ? { accepted: true, method: "linked-work" }
      : matchRecord(b, record, ownISBN[id]);
  if (!match.accepted) {
    rejected.push({
      id,
      url: src.finalUrl || src.url,
      title: record.title,
      authors: record.authors,
      reason: match.reason,
    });
    return;
  }
  const fields = Object.keys(record).filter(
    (k) =>
      !["type", "workKeys"].includes(k) &&
      record[k] != null &&
      record[k] !== "" &&
      (!Array.isArray(record[k]) || record[k].length),
  );
  const url = src.finalUrl || src.url;
  const sid = sourceFor(
    entry,
    url,
    src.label || new URL(url).hostname,
    src.kind || "bibliographic",
    fields,
    match.method,
    src.checkedAt,
  );
  if (!sid) return;
  entry.work.subjects = unique([
    ...entry.work.subjects,
    ...(record.subjects || []),
  ]).slice(0, 50);
  if (record.type === "work") {
    if (record.firstCatalogYear && !entry.work.firstCatalogYear) {
      entry.work.firstCatalogYear = record.firstCatalogYear;
      entry.work.firstCatalogYearSource = sid;
    }
    if (record.firstCatalogDate && !entry.work.firstCatalogDate) {
      entry.work.firstCatalogDate = record.firstCatalogDate;
      entry.work.firstCatalogDateSource = sid;
    }
    entry.work.subjects = unique([
      ...entry.work.subjects,
      ...(record.subjects || []),
    ]).slice(0, 50);
    entry.work.availableLanguages = unique([
      ...(entry.work.availableLanguages || []),
      ...(record.languages || []),
    ]);
    if (record.identifiers?.openLibrary)
      entry.work.openLibrary = record.identifiers.openLibrary;
    for (const k of ["places", "periods", "people"])
      if (record[k]?.length)
        entry.work[k] = unique([...(entry.work[k] || []), ...record[k]]).slice(
          0,
          25,
        );
  } else addEdition(entry, record, sid);
  if (record.workKeys?.length)
    for (const key of record.workKeys.filter((key) =>
      /^\/works\/OL\d+W$/.test(key),
    ))
      extraJobs.push({
        url: "https://openlibrary.org" + key + ".json",
        id,
        linked: true,
      });
}
for (const b of books) {
  const c = covers[b.id] || {},
    v = b.verifiedEdition || {};
  const url =
    v.sourceUrl || c.editionSourceUrl || c.bibliographicUrl || c.sourceUrl;
  if (!url || /\.(?:jpe?g|png|webp|svg)(?:\?|$)/i.test(url)) continue;
  const isbns = allIsbns([v.isbn, c.isbn, c.edition]);
  const record = {
    type: "edition",
    title: v.title || c.matchedTitle || b.title,
    authors: names(v.authors || c.matchedAuthors),
    publisher: v.publisher || c.publisher,
    publicationDate: v.year ? String(v.year) : undefined,
    pageCount:
      Number(
        v.pages || c.pages || v.description?.match(/(\d+) p[aá]ginas/i)?.[1],
      ) || undefined,
    languages: list(v.language || c.language)
      .map(normalizeLanguage)
      .filter(Boolean),
    isbn13: isbns.filter((s) => s.length === 13),
    isbn10: isbns.filter((s) => s.length === 10),
  };
  if (
    !record.publisher &&
    !record.publicationDate &&
    !record.pageCount &&
    !isbns.length
  )
    continue;
  apply(b.id, record, {
    url,
    label: "Curadoria bibliográfica anterior",
    kind: "prior-curation",
    checkedAt: c.verifiedAt || c.checkedAt || checkedAt,
  });
}
for (const row of local) {
  const entry = index[row.bookId];
  if (!entry) continue;
  const m = row.metadata || {},
    declared = row.edition || {},
    r = {
      type: "edition",
      scope: "local",
      fileHash: row.fileHash,
      filePath: row.filePath,
      format: row.format,
      title: text(m.title?.[0]) || byId.get(row.bookId).title,
      authors: personNames(m.creator),
      translators:
        row.contributors?.filter((v) => v.role === "trl").map((v) => v.name) ||
        [],
      contributors: personNames(
        row.contributors?.filter((v) => v.role !== "trl").map((v) => v.name) ||
          m.contributor,
      ),
      publisher: text(m.publisher?.[0]) || text(declared.publisher),
      publicationDate:
        m.date?.find((d) => /\b(?:1[5-9]|20)\d{2}/.test(d)) ||
        text(declared.year),
      languages: unique(
        [row.language || m.language?.[0]]
          .map(normalizeLanguage)
          .filter(Boolean),
      ),
      sourceLanguages: unique(
        (m.language || []).map(normalizeLanguage).filter(Boolean),
      ),
      pageCount: row.pageCount,
      isbn13: allIsbns([m.identifier, declared.isbn]).filter(
        (v) => v.length === 13,
      ),
      isbn10: allIsbns([m.identifier, declared.isbn]).filter(
        (v) => v.length === 10,
      ),
      subjects: names(m.subject),
      license: row.license,
      licenseUrl: row.licenseUrl,
    };
  const fields = Object.keys(r).filter(
    (k) => r[k] != null && r[k] !== "" && (!Array.isArray(r[k]) || r[k].length),
  );
  const sid = sourceFor(
    entry,
    row.sourceUrl,
    "Metadados do arquivo local",
    "local-file",
    fields,
    "local-file",
  );
  addEdition(entry, r, sid);
  if (entry.resource && row.license)
    entry.resource.licenses.push({
      name: row.license,
      url: row.licenseUrl || null,
      sourceId: sid,
    });
}
for (const job of fetched) {
  for (const id of job.ids || []) if (index[id]) index[id].attempts++;
  if (job.status !== 200 || !job.bodyFile) continue;
  let body;
  try {
    body = await readFile(path.join(cache, job.bodyFile), "utf8");
  } catch {
    continue;
  }
  let json;
  try {
    json = JSON.parse(body);
  } catch {}
  if (json && job.purposes?.includes("isbn-batch")) {
    for (const [key, value] of Object.entries(json)) {
      const isbn = key.replace(/^ISBN:/, "");
      const r = ol(value);
      for (const id of unique(jobs.isbnOwners[isbn] || []))
        apply(id, r, {
          ...job,
          url: value.url || job.url,
          finalUrl: value.url || job.url,
          label: "Open Library",
          kind: "library-edition",
        });
    }
    continue;
  }
  for (const id of job.ids || []) {
    const b = byId.get(id),
      entry = index[id];
    if (!b) continue;
    if (json?.docs) {
      const candidates = json.docs
        .map(ol)
        .filter((r) => matchRecord(b, r, ownISBN[id]).accepted);
      if (candidates.length) {
        const r = candidates[0];
        apply(id, r, { ...job, label: "Open Library", kind: "library-work" });
        if (r.identifiers?.openLibrary)
          extraJobs.push({
            url:
              "https://openlibrary.org" + r.identifiers.openLibrary + ".json",
            id,
            linked: true,
          });
      }
      continue;
    }
    if (json && /openlibrary\.org/.test(job.url) && json.title) {
      for (const a of list(json.authors)) {
        const k = a.key || a.author?.key;
        if (k && /^\/authors\/OL\d+A$/.test(k) && !authorMap.has(k))
          extraJobs.push({
            url: "https://openlibrary.org" + k + ".json",
            id,
            author: true,
          });
      }
      apply(id, ol(json), {
        ...job,
        label: "Open Library",
        kind: "library-record",
      });
      continue;
    }
    if (json?.items && job.purposes?.includes("openstax-index")) {
      for (const item of json.items)
        if (item.meta?.detail_url)
          extraJobs.push({ url: item.meta.detail_url, id, openstax: true });
      continue;
    }
    if (
      json?.digital_isbn_13 &&
      json?.authors &&
      /openstax\.org/.test(job.url)
    ) {
      const authors = names(json.authors);
      const r = {
        type: "edition",
        title: json.title,
        authors,
        publisher: "OpenStax, Rice University",
        publicationDate: json.publish_date,
        languages: ["en"],
        isbn13: allIsbns([json.digital_isbn_13]),
        format: "PDF",
        license: unique([json.license_name, json.license_version]).join(" "),
        licenseUrl: json.license_url,
      };
      apply(
        id,
        r,
        { ...job, label: "OpenStax · ficha oficial", kind: "publisher" },
        { linked: true },
      );
      entry.work.authors = authors;
      entry.resource = {
        ...entry.resource,
        institution: "OpenStax, Rice University",
        type: "Livro didático",
        access: unique(
          [
            ...(entry.resource?.access || []),
            json.meta?.html_url,
            json.pdf_url,
          ].filter(Boolean),
        ),
        updatedAt: json.updated,
        license: json.license_name,
        licenseUrl: json.license_url,
      };
      entry.work.subjects = unique([
        ...entry.work.subjects,
        ...(json.book_subjects || []).map((s) => s.subject_name),
      ]);
      continue;
    }
    const structured = htmlRecords(body);
    for (const record of structured)
      apply(id, record, {
        ...job,
        label: new URL(job.finalUrl || job.url).hostname,
        kind: "publisher-page",
      });
    if (
      b.volume === "technical" &&
      (!structured.length || entry.recordType === "resource") &&
      /html/.test(job.contentType || "")
    ) {
      const title = text(body.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]);
      const htmlTitle =
        title &&
        !/access denied|forbidden|403|404|just a moment|not found|captcha/i.test(
          title,
        )
          ? title
          : null;
      if (htmlTitle) {
        const sid = sourceFor(
          entry,
          job.finalUrl || job.url,
          new URL(job.finalUrl || job.url).hostname,
          "official-resource",
          ["pageTitle", "accessUrl"],
          "provided-official-url",
          job.checkedAt,
        );
        entry.resource = {
          ...entry.resource,
          pageTitle: htmlTitle,
          access: unique([
            ...(entry.resource?.access || []),
            job.finalUrl || job.url,
          ]),
          sourceId: sid,
        };
      }
    }
  }
}
// A second pass can append linked records without confusing translated titles.
const extraFile = path.join(data, "metadata-extra-records.json");
let extras = [];
try {
  extras = await read(extraFile);
} catch {}
extras = [
  ...new Map(
    [...fetched.filter((r) => r.id), ...extras].map((r) => [
      r.id + "|" + r.url,
      r,
    ]),
  ).values(),
];
for (const extra of extras) {
  if (extra.status !== 200 || !extra.bodyFile) continue;
  let json;
  try {
    json = JSON.parse(await readFile(path.join(cache, extra.bodyFile), "utf8"));
  } catch {
    continue;
  }
  if (extra.openstax) {
    const entry = index[extra.id];
    if (!entry || !json.authors) continue;
    const r = {
      type: "edition",
      title: json.title,
      authors: names(json.authors),
      publisher: "OpenStax, Rice University",
      publicationDate: json.publish_date,
      languages: ["en"],
      isbn13: allIsbns(json.digital_isbn_13),
      format: "PDF",
      license: unique([json.license_name, json.license_version]).join(" "),
      licenseUrl: json.license_url,
    };
    apply(
      extra.id,
      r,
      { ...extra, label: "OpenStax · ficha oficial", kind: "publisher" },
      { linked: true },
    );
    entry.work.authors = r.authors;
    entry.resource = {
      ...entry.resource,
      institution: "OpenStax, Rice University",
      type: "Livro didático",
      access: unique([json.meta?.html_url, json.pdf_url].filter(Boolean)),
      updatedAt: json.updated,
      licenses: [{ name: r.license, url: r.licenseUrl }],
    };
  } else if (extra.editions && json.entries) {
    const wanted = (
      local.find((r) => r.bookId === extra.id)?.language ||
      byId.get(extra.id)?.language ||
      "pt"
    ).slice(0, 2);
    const candidates = json.entries.map(ol).filter((r) => r.title);
    candidates.sort(
      (a, b) =>
        Number(b.languages?.some((l) => l.slice(0, 2) === wanted)) -
          Number(a.languages?.some((l) => l.slice(0, 2) === wanted)) ||
        Number(Boolean(b.pageCount && b.publisher)) -
          Number(Boolean(a.pageCount && a.publisher)),
    );
    for (const r of candidates.slice(0, 6))
      apply(
        extra.id,
        r,
        {
          ...extra,
          url: r.identifiers?.openLibrary
            ? "https://openlibrary.org" + r.identifiers.openLibrary + ".json"
            : extra.url,
          finalUrl: r.identifiers?.openLibrary
            ? "https://openlibrary.org" + r.identifiers.openLibrary + ".json"
            : extra.url,
          label: "Open Library · edição",
          kind: "library-edition",
        },
        { linked: true },
      );
  } else
    apply(
      extra.id,
      ol(json),
      { ...extra, label: "Open Library · obra", kind: "library-work" },
      { linked: extra.linked },
    );
}
for (const ref of reviewed) {
  if (ref.record)
    apply(
      ref.id,
      ref.record,
      {
        url: ref.url,
        label: ref.label,
        kind: ref.kind || "publisher-reviewed",
        checkedAt: ref.checkedAt || checkedAt,
      },
      { reviewed: ref.identityConfirmed === true },
    );
  if (ref.work) {
    const e = index[ref.id];
    const sid = sourceFor(
      e,
      ref.workSourceUrl || ref.url,
      ref.label,
      ref.kind || "publisher-reviewed",
      Object.keys(ref.work),
      "reviewed-official-reference",
      ref.checkedAt || checkedAt,
    );
    Object.assign(e.work, ref.work);
    for (const k of Object.keys(ref.work)) e.work[k + "Source"] = sid;
  }
  if (ref.identityNotes) index[ref.id].identityNotes = list(ref.identityNotes);
  if (ref.resource) {
    const e = index[ref.id];
    if (e) {
      if (ref.recordType) e.recordType = ref.recordType;
      const sid = sourceFor(
        e,
        ref.url,
        ref.label,
        "official-resource",
        Object.keys(ref.resource),
        "reviewed-official-resource",
        ref.checkedAt || checkedAt,
      );
      e.resource = { ...e.resource, ...ref.resource, sourceId: sid };
    }
  }
}
let frontmatter = [];
try {
  frontmatter = await read(path.join(data, "metadata-frontmatter.json"));
} catch {}
for (const f of frontmatter) {
  const e = index[f.bookId];
  if (!e) continue;
  const fields = [
    "sourceEditionTitle",
    "translationSourceLanguage",
    "originalPublicationYear",
  ].filter((k) => f[k]);
  const sid = sourceFor(
    e,
    f.sourceUrl,
    "Ficha de créditos do arquivo local",
    "local-file",
    fields,
    "explicit-frontmatter",
  );
  for (const field of fields) {
    e.work[field] = f[field];
    e.work[field + "Source"] = sid;
  }
}
for (const b of books) {
  const entry = index[b.id];
  if (b.originalYear && b.originalYearSourceUrl) {
    entry.work.originalPublicationYear = b.originalYear;
    entry.work.originalPublicationSource = sourceFor(
      entry,
      b.originalYearSourceUrl,
      "Referência bibliográfica previamente conferida",
      "prior-curation",
      ["originalPublicationYear"],
      "prior-curation",
      covers[b.id]?.verifiedAt || covers[b.id]?.checkedAt || checkedAt,
    );
  }
  const editions = entry.editions;
  const wanted = (b.language || "pt").slice(0, 2);
  const localISBN = new Set(
    editions
      .filter((e) => e.scope === "local")
      .flatMap((e) => [...(e.isbn13 || []), ...(e.isbn10 || [])]),
  );
  const rank = (e) =>
    (e.scope === "local" ? 10000 : 0) +
    ([...(e.isbn13 || []), ...(e.isbn10 || [])].some((i) => localISBN.has(i))
      ? 500
      : 0) +
    (e.languages?.some((l) => l.slice(0, 2) === wanted) ? 200 : 0) +
    (e.sourceIds.some((id) =>
      entry.sources.some((s) => s.id === id && /^publisher/.test(s.kind)),
    )
      ? 100
      : 0) +
    Object.keys(e).length;
  entry.editions = editions.sort((a, b) => rank(b) - rank(a));
  if (entry.recordType !== "resource" || entry.editions.length) {
    if (!editions.some((e) => e.isbn13?.length || e.isbn10?.length))
      entry.gaps.push("isbn");
    if (!editions.some((e) => e.publisher)) entry.gaps.push("publisher");
    if (!editions.some((e) => e.publicationDate))
      entry.gaps.push("editionDate");
    if (!editions.some((e) => e.pageCount)) entry.gaps.push("pageCount");
  }
  if (entry.recordType !== "resource" && !entry.work.originalPublicationYear)
    entry.gaps.push("originalYear");
  if (entry.resource && !entry.sources.some((s) => s.kind !== "local-file"))
    entry.gaps.push("officialSource");
  entry.externalSourceCount = entry.sources.filter(
    (s) => s.kind !== "local-file" && s.kind !== "prior-curation",
  ).length;
  entry.work.subjects = unique(entry.work.subjects);
}
await mkdir(data, { recursive: true });
const output = { version: 1, checkedAt, books: index };
await writeFile(
  path.join(data, "metadata.json.tmp"),
  JSON.stringify(output, null, 2) + "\n",
);
await rename(
  path.join(data, "metadata.json.tmp"),
  path.join(data, "metadata.json"),
);
const distinct = new Map();
for (const j of extraJobs) distinct.set(j.url + "|" + j.id, j);
await writeFile(
  path.join(data, "metadata-extra-jobs.json"),
  JSON.stringify([...distinct.values()], null, 2),
);
const report = {
  checkedAt,
  records: books.length,
  recordsWithExternalSources: Object.values(index).filter(
    (e) => e.externalSourceCount > 0,
  ).length,
  recordsWithLocalEditions: Object.values(index).filter((e) =>
    e.editions.some((ed) => ed.scope === "local"),
  ).length,
  recordsWithIsbn: Object.values(index).filter((e) =>
    e.editions.some((ed) => ed.isbn13?.length || ed.isbn10?.length),
  ).length,
  recordsWithPublisher: Object.values(index).filter((e) =>
    e.editions.some((ed) => ed.publisher),
  ).length,
  recordsWithPages: Object.values(index).filter((e) =>
    e.editions.some((ed) => ed.pageCount),
  ).length,
  recordsWithEditionDate: Object.values(index).filter((e) =>
    e.editions.some((ed) => ed.publicationDate),
  ).length,
  sources: Object.values(index).reduce((n, e) => n + e.sources.length, 0),
  fetched: fetched.length,
  rejected: rejected.length,
  extraRequests: distinct.size,
  pending: Object.entries(index)
    .filter(([, e]) => !e.externalSourceCount)
    .map(([id, e]) => ({ id, title: e.work.title, gaps: e.gaps })),
};
await writeFile(
  path.join(data, "metadata-report.json"),
  JSON.stringify(report, null, 2),
);
await writeFile(
  path.join(data, "metadata-rejected.json"),
  JSON.stringify(rejected, null, 2),
);
console.log(JSON.stringify({ ...report, pending: report.pending.length }));
