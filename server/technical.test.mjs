import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { validateCanonicalBooks, readCatalogData } from "./catalog.mjs";
import { createApp } from "./index.mjs";

test("referências técnicas permanecem fora do planejamento mesmo com flag de inclusão recebida", () => {
  const [technical, literature] = validateCanonicalBooks({
    version: 1,
    books: [
      {
        id: "zero-1",
        volume: "technical",
        title: "Curso de referência",
        author: "Instituição",
        timelineEligible: true,
        areas: ["Matemática", "Energia"],
        kind: "Curso",
      },
      { id: "v1-1", volume: 1, title: "Romance", author: "Autoria" },
    ],
  });
  assert.equal(technical.timelineEligible, false);
  assert.deepEqual(technical.areas, ["Matemática", "Energia"]);
  assert.equal(literature.timelineEligible, true);
  assert.throws(
    () =>
      validateCanonicalBooks({
        version: 1,
        books: [{ ...technical, id: "v5-1" }],
      }),
    /divergem/,
  );
});

test("Biblioteca Zero mantém referências compartilhadas e acompanhamento persistente isolado", async () => {
  const root = path.resolve("..");
  const file = path.join(root, "_catalogo/biblioteca-zero.preparacao.json");
  const catalog = await readCatalogData(root, { canonicalPath: file });
  assert.equal(catalog.books.length, 432);
  const technical = catalog.books.filter((book) => book.volume === "technical");
  assert.equal(technical.length, 72);
  assert.ok(technical.every((book) => book.timelineEligible === false));
  assert.deepEqual(technical.find((book) => book.id === "zero-11").areas, [
    "Ciências fundamentais",
    "Energia e eletricidade",
  ]);
  assert.equal(catalog.technicalGuide.length, 4);
  assert.equal(
    catalog.volumeGroups.find((group) => group.volume === 3).bookCount,
    60,
  );
  const temp = await mkdtemp(path.resolve("data/.technical-test-"));
  let app;
  try {
    const stateFile = path.join(temp, "estado.json");
    app = await createApp({
      catalogFile: file,
      stateFile,
      port: 0,
      quiet: true,
    });
    let response = await fetch(app.url + "/api/books/zero-11", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "read", notes: "Estudo por consulta" }),
    });
    assert.equal(response.status, 200);
    await app.close();
    app = await createApp({
      catalogFile: file,
      stateFile,
      port: 0,
      quiet: true,
    });
    const api = await fetch(app.url + "/api/catalog").then((r) => r.json());
    const resource = api.books.find((book) => book.id === "zero-11");
    assert.equal(resource.status, "read");
    assert.equal(resource.notes, "Estudo por consulta");
    assert.equal(resource.timelineEligible, false);
    assert.equal(api.technicalGuide.length, 4);
    const backup = await fetch(app.url + "/api/backup").then((r) => r.json());
    response = await fetch(app.url + "/api/backup", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(backup),
    });
    assert.equal(response.status, 200);
  } finally {
    await app?.close();
    await rm(temp, { recursive: true, force: true });
  }
});
