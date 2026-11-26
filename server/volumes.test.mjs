import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  readCatalogData,
  validateCanonicalBooks,
  validateReadingRoutes,
} from "./catalog.mjs";
import { createApp } from "./test-fixtures/server.mjs";

const appRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const libraryRoot = path.resolve(appRoot, "..");
const source = () => ({
  version: 1,
  books: [
    {
      id: "v1-65",
      volume: 1,
      inUnified: false,
      title: "O povo brasileiro",
      author: "Darcy Ribeiro",
    },
    {
      id: "v3-1",
      volume: 3,
      title: "Livro do terceiro volume",
      author: "Autor",
    },
    { id: "v4-1", volume: 4, title: "Livro do quarto volume", author: "Autor" },
    {
      id: "hq-40",
      volume: "hq",
      sourceVolume: 4,
      title: "HQ do quarto volume",
      author: "Autor",
    },
  ],
  volumeMemberships: { "v1-65": [1, 3] },
  sourceMappings: [
    { id: "v1-65", sourceId: "V3-015", title: "O povo brasileiro" },
  ],
  volumeDefinitions: [
    { volume: 3, label: "Volume 3", subtitle: "Conhecimento e sociedade" },
  ],
});

test("grupos de volume derivam do volume próprio, associação adicional e origem da HQ sem duplicar obras", async () => {
  const dir = await mkdtemp(path.join(appRoot, "data/.volumes-test-"));
  try {
    const canonicalPath = path.join(dir, "catalogo.json");
    const original = JSON.stringify(source());
    await writeFile(canonicalPath, original);
    const catalog = await readCatalogData(libraryRoot, { canonicalPath });
    assert.equal(catalog.books.length, 4);
    assert.equal(catalog.books[0].inUnified, true);
    assert.ok(catalog.books[0].aliases.includes("V3-015"));
    assert.deepEqual(
      catalog.books.map((book) => book.volumeGroups),
      [[1, 3], [3], [4], [4]],
    );
    assert.deepEqual(
      catalog.volumeGroups.map(({ volume, bookCount, comicCount }) => ({
        volume,
        bookCount,
        comicCount,
      })),
      [
        { volume: 1, bookCount: 1, comicCount: 0 },
        { volume: 3, bookCount: 2, comicCount: 0 },
        { volume: 4, bookCount: 1, comicCount: 1 },
      ],
    );
    assert.equal(catalog.volumeGroups[1].subtitle, "Conhecimento e sociedade");
    assert.equal(await readFile(canonicalPath, "utf8"), original);
    for (const volumeMemberships of [
      { "v3-999": [3] },
      { "v1-65": [0, 3] },
      { "v1-65": [3, 3] },
    ]) {
      await writeFile(
        canonicalPath,
        JSON.stringify({ ...source(), volumeMemberships }),
      );
      await assert.rejects(
        () => readCatalogData(libraryRoot, { canonicalPath }),
        /volume|associação/i,
      );
    }
    assert.throws(
      () =>
        validateCanonicalBooks({
          version: 1,
          books: [{ ...source().books[1], id: "v4-1" }],
        }),
      /divergem/,
    );
    assert.equal(
      validateCanonicalBooks({
        version: 1,
        books: [{ ...source().books[1], id: "v12-1", volume: 12 }],
      }).length,
      1,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("somente os dois percursos autorizados são expostos, com validação por ID e etapas genéricas", () => {
  const books = source().books;
  const route = (id) => ({
    id,
    title: "Percurso de teste",
    bookIds: ["v3-1", "v4-1"],
    stages: [{ order: 1, title: "Etapa", bookIds: ["v3-1", "v4-1"] }],
  });
  const routes = validateReadingRoutes(
    {
      routes: [
        route("nordeste"),
        route("volumes-3-4"),
        { id: "outro", privateField: true },
      ],
    },
    books,
  );
  assert.deepEqual(
    routes.map((item) => item.id),
    ["nordeste", "volumes-3-4"],
  );
  assert.throws(
    () =>
      validateReadingRoutes(
        { routes: [route("volumes-3-4"), route("volumes-3-4")] },
        books,
      ),
    /duplicad/,
  );
  assert.throws(
    () =>
      validateReadingRoutes(
        { routes: [{ ...route("volumes-3-4"), bookIds: ["v3-999"] }] },
        books,
      ),
    /válid/,
  );
});

test("API e restauração dos dois backups aceitam IDs V3/V4 e preservam o estado pessoal na leitura", async () => {
  const dir = await mkdtemp(path.join(appRoot, "data/.volumes-test-"));
  let app;
  try {
    const catalogFile = path.join(dir, "catalogo.json");
    const stateFile = path.join(dir, "estado.json");
    const readerStateFile = path.join(dir, "leitura.json");
    const original =
      '{"version":1,"updatedAt":null,"books":{"v1-65":{"status":"reading","notes":"Minha nota"}}}\n';
    await writeFile(catalogFile, JSON.stringify(source()));
    await writeFile(stateFile, original);
    app = await createApp({
      libraryRoot,
      appRoot,
      catalogFile,
      stateFile,
      readerStateFile,
      port: 0,
      quiet: true,
    });
    const catalog = await fetch(app.url + "/api/catalog").then((response) =>
      response.json(),
    );
    assert.equal(
      catalog.volumeGroups.find((group) => group.volume === 4).comicCount,
      1,
    );
    assert.equal(
      catalog.books.find((book) => book.id === "v1-65").notes,
      "Minha nota",
    );
    assert.equal(await readFile(stateFile, "utf8"), original);
    const progress = {
      version: 1,
      books: {
        "v3-1": { status: "reading", notes: "Terceiro" },
        "v4-1": { status: "read", notes: "Quarto" },
      },
    };
    assert.equal(
      (
        await fetch(app.url + "/api/backup", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(progress),
        })
      ).status,
      200,
    );
    const saved = await fetch(app.url + "/api/backup").then((response) =>
      response.json(),
    );
    assert.equal(saved.books["v4-1"].notes, "Quarto");
    for (const id of ["v3-1", "v4-1"])
      await app.readerStore.change(id, "a".repeat(64), {
        type: "position",
        value: {
          cfi: "epubcfi(/6/2!/4/2:12)",
          href: "cap1.xhtml",
          chapter: "Capítulo",
          percentage: 0.37,
        },
      });
    const backup = await fetch(app.url + "/api/reader/backup").then(
      (response) => response.json(),
    );
    assert.equal(
      (
        await fetch(app.url + "/api/reader/backup", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(backup),
        })
      ).status,
      200,
    );
    assert.equal(
      (await app.readerStore.get("v3-1", "a".repeat(64))).reading.position
        .percentage,
      0.37,
    );
    assert.equal(
      (await app.readerStore.get("v4-1", "a".repeat(64))).reading.position
        .percentage,
      0.37,
    );
  } finally {
    await app?.close();
    await rm(dir, { recursive: true, force: true });
  }
});
