import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateCanonicalBooks } from "../server/catalog.mjs";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export function mergeMcs(document, curation) {
  const next = structuredClone(document),
    report = {
      collection: curation.collection,
      mentioned: curation.entries.length,
      added: [],
      reused: [],
      mappings: [],
    };
  const norm = (s) =>
    String(s)
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  let number = Math.max(
      0,
      ...next.books.filter((b) => b.volume === 2).map((b) => b.number),
    ),
    hq = Math.max(
      0,
      ...next.books.filter((b) => b.volume === "hq").map((b) => b.number),
    );
  for (const entry of curation.entries) {
    let book = entry.existingId
      ? next.books.find((b) => b.id === entry.existingId)
      : next.books.find(
          (b) =>
            b.musicCurationKey === entry.key ||
            (norm(b.title) === norm(entry.title) &&
              norm(b.author) === norm(entry.author)),
        );
    if (entry.existingId && !book)
      throw Error("Existing record missing: " + entry.existingId);
    if (book) {
      report.reused.push({ id: book.id, title: book.title });
    } else {
      const comic = entry.shelf === "comics",
        n = comic ? ++hq : ++number;
      book = {
        id: comic ? "hq-" + n : "v2-" + n,
        number: n,
        volume: comic ? "hq" : 2,
        title: entry.title,
        originalTitle: entry.title,
        author: entry.author,
        category: entry.category,
        collection: curation.collection,
        description: entry.description,
        language: "pt-BR",
        initialStatus: "pending",
        timelineEligible: false,
        priority: false,
        kind: comic ? "Quadrinhos" : "Livro",
        sourceOrigin: "Curadoria do proprietário — A Biblioteca dos MCs",
        inUnified: true,
        aliases: [],
        sources: [],
        musicCurationKey: entry.key,
      };
      if (entry.referenceEdition) {
        const { sourceUrl, ...edition } = entry.referenceEdition;
        book.metadata = {
          checkedAt: curation.requestedAt,
          recordType: "book",
          work: {
            title: book.title,
            authors: book.author.split(";").map((author) => author.trim()),
            subjects: book.category.split(";").map((subject) => subject.trim()),
          },
          editions: [
            {
              scope: "reference",
              title: book.title,
              ...edition,
              sourceIds: ["edition-checked"],
            },
          ],
          sources: [
            {
              id: "edition-checked",
              url: sourceUrl,
              label: "Ficha da edição consultada",
              kind: "catalog",
              checkedAt: curation.requestedAt,
              fields: Object.keys(edition),
            },
          ],
          gaps: [],
          identityNotes: [],
        };
      }
      next.books.push(book);
      report.added.push({ id: book.id, title: book.title });
    }
    book.curatedGroups = [
      ...new Set([
        ...(book.curatedGroups || []),
        curation.collection,
        "MCs · " + entry.artist,
      ]),
    ];
    book.musicPriority = entry.priority;
    book.musicReferences = [
      ...(book.musicReferences || []).filter(
        (r) => r.collection !== curation.collection,
      ),
      {
        collection: curation.collection,
        artist: entry.artist,
        relation: entry.relation,
        verified: entry.reference.verified,
        note: entry.reference.note,
        sourceUrl: entry.reference.url || null,
        providedBy: "Pesquisa enviada pelo proprietário",
        checkedAt: curation.requestedAt,
      },
    ];
    if (entry.identityUnresolved) {
      book.identityUnresolved = true;
      book.readingNotes = entry.reference.note;
    }
    for (const source of [
      { url: entry.officialUrl, label: "Ficha da editora" },
      { url: entry.reference.url, label: "Relação com " + entry.artist },
    ].filter((s) => s.url))
      if (!book.sources.some((s) => s.url === source.url))
        book.sources.push(source);
    report.mappings.push({
      key: entry.key,
      id: book.id,
      title: book.title,
      author: book.author,
      shelf: book.volume === "hq" ? "comics" : "books",
      priority: entry.priority,
    });
  }
  if (
    new Set(report.mappings.map((m) => m.id)).size !== curation.entries.length
  )
    throw Error("Two titles mapped to one record.");
  validateCanonicalBooks(next);
  return { document: next, report };
}
if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const c = JSON.parse(await readFile(path.join(root, "curation/mcs.json"))),
    doc = JSON.parse(
      await readFile(path.join(root, "../_catalogo/biblioteca-unificada.json")),
    ),
    merged = mergeMcs(doc, c);
  const output = path.join(root, "data/mcs-staging");
  await mkdir(output, { recursive: true });
  await writeFile(
    output + "/catalog.json",
    JSON.stringify(merged.document, null, 2) + "\n",
  );
  await writeFile(
    output + "/report.json",
    JSON.stringify(merged.report, null, 2) + "\n",
  );
  console.log(
    JSON.stringify({
      mentioned: merged.report.mentioned,
      added: merged.report.added.length,
      reused: merged.report.reused.length,
      total: merged.document.books.length,
    }),
  );
}
