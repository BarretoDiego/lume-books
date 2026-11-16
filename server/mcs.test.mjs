import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { mergeMcs } from "../scripts/import-mcs.mjs";
const curation = JSON.parse(
  await readFile(new URL("../curation/mcs.json", import.meta.url)),
);
function fixture() {
  return {
    version: 1,
    books: [
      ...curation.entries
        .filter((e) => e.existingId)
        .map((e, i) => ({
          id: e.existingId,
          title: e.title,
          author: e.author,
          volume: Number(e.existingId[1]),
          number: Number(e.existingId.split("-")[1]),
          sources: [
            { url: "https://example.org/existing", label: "Fonte anterior" },
          ],
          curatedGroups: ["Seleção pessoal"],
          initialStatus: i === 0 ? "read" : "reading",
          initialNotes: "Minha anotação preservada",
          readingNotes: "Notas de leitura anteriores",
          priority: i === 0,
          timelineEligible: i !== 1,
          files: [{ path: "local.epub" }],
        })),
      {
        id: "v2-281",
        number: 281,
        volume: 2,
        title: "Outra obra",
        author: "Outra pessoa",
        sources: [],
        initialStatus: "pending",
      },
      {
        id: "hq-43",
        number: 43,
        volume: "hq",
        title: "Outra HQ",
        author: "Outra pessoa",
        sources: [],
        initialStatus: "pending",
      },
    ],
  };
}
test("imports every mentioned work, reuses six IDs and keeps comics separate", () => {
  const before = fixture(),
    { document, report } = mergeMcs(before, curation);
  assert.equal(report.mentioned, 38);
  assert.equal(report.added.length, 32);
  assert.equal(report.reused.length, 6);
  assert.equal(document.books.length, before.books.length + 32);
  assert.equal(new Set(report.mappings.map((m) => m.id)).size, 38);
  assert.equal(report.mappings.filter((m) => m.shelf === "comics").length, 3);
  assert.equal(
    document.books.find((b) => b.musicCurationKey === "desterro").author,
    "Ferréz; Alexandre de Maio",
  );
  for (const { id } of report.added) {
    const b = document.books.find((b) => b.id === id);
    assert.equal(b.initialStatus, "pending");
    assert.equal(b.timelineEligible, false);
    assert.equal(b.priority, false);
    assert.ok(b.curatedGroups.includes(curation.collection));
  }
});
test("merging is idempotent and preserves statuses, files, notes and existing planning", () => {
  const before = fixture(),
    first = mergeMcs(before, curation),
    second = mergeMcs(first.document, curation);
  assert.deepEqual(second.document, first.document);
  assert.equal(second.report.added.length, 0);
  assert.deepEqual(before, fixture());
  for (const original of before.books) {
    const actual = first.document.books.find((b) => b.id === original.id);
    for (const [key, value] of Object.entries(original)) {
      if (["sources", "curatedGroups"].includes(key)) {
        for (const item of value)
          assert.ok(
            actual[key].some((v) => JSON.stringify(v) === JSON.stringify(item)),
          );
      } else assert.deepEqual(actual[key], value, key + " of " + original.id);
    }
  }
});
test("thematic suggestions and indirect references do not become artist recommendations", () => {
  const { document } = mergeMcs(fixture(), curation);
  for (const artist of ["DK 47", "MC Marechal"])
    for (const b of document.books.filter((b) =>
      b.musicReferences?.some((r) => r.artist === artist),
    )) {
      assert.equal(b.musicReferences[0].relation, "inspired");
      assert.equal(b.musicReferences[0].verified, false);
    }
  assert.equal(
    document.books.find((b) => b.musicCurationKey === "malcolm")
      .musicReferences[0].relation,
    "indirect",
  );
  const ubuntu = document.books.find((b) => b.musicCurationKey === "ubuntu");
  assert.equal(ubuntu.identityUnresolved, true);
  assert.match(ubuntu.readingNotes, /confirmar/);
  assert.equal(ubuntu.metadata, undefined);
  assert.equal(
    document.books.find((b) => b.musicCurationKey === "habibi")
      .musicReferences[0].relation,
    "reading",
  );
});
test("missing existing records fail instead of creating duplicates", () => {
  const document = fixture();
  document.books = document.books.filter((b) => b.id !== "v1-65");
  assert.throws(() => mergeMcs(document, curation), /Existing record missing/);
});
