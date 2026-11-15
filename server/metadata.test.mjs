import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { enrichCatalog } from "./catalog.mjs";
test("bibliographic enrichment is exposed without changing personal notes, reading state or file identity", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "bibliography-"));
  try {
    await mkdir(path.join(root, "data"));
    const metadata = {
      checkedAt: "2026-11-15",
      work: { title: "A trégua", authors: ["Primo Levi"] },
      editions: [
        {
          title: "A trégua",
          publisher: "Companhia das Letras",
          isbn13: ["9788580869002"],
          scope: "local",
        },
      ],
      sources: [
        {
          url: "https://openlibrary.org/isbn/9788580869002",
          label: "Open Library",
          fields: ["publisher", "isbn13"],
        },
      ],
      gaps: ["firstPublicationYear"],
    };
    await writeFile(
      path.join(root, "data/metadata.json"),
      JSON.stringify({ version: 1, books: { "v1-1": metadata } }),
    );
    const [b] = await enrichCatalog(
      root,
      root,
      [
        {
          id: "v1-1",
          title: "A trégua",
          author: "Primo Levi",
          language: "pt",
          initialStatus: "pending",
        },
      ],
      {
        books: {
          "v1-1": {
            status: "reading",
            notes: "Pessoal",
            updatedAt: "2026-11-14",
          },
        },
      },
    );
    assert.deepEqual(b.metadata, metadata);
    assert.equal(b.notes, "Pessoal");
    assert.equal(b.status, "reading");
    assert.equal(b.updatedAt, "2026-11-14");
    assert.deepEqual(b.files, []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
