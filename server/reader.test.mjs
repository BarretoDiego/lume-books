import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createApp } from "./test-fixtures/server.mjs";
import { writeLegacyLibrary } from "./test-fixtures/legacy-library.mjs";
import {
  ReaderStore,
  validateReaderSettings,
  validateAnnotation,
} from "./reader.mjs";

test("leitor conserva posição por versão do arquivo, anotações concorrentes e ajustes após reiniciar", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "biblioteca-reader-"));
  try {
    const file = path.join(dir, "leitura.json");
    const store = new ReaderStore(file);
    const key = "a".repeat(64);
    const position = {
      cfi: "epubcfi(/6/2!/4/2:12)",
      href: "cap1.xhtml",
      chapter: "Primeiro capítulo",
      percentage: 0.37,
    };
    const annotation = (id) => ({
      type: "highlight",
      id,
      cfi: position.cfi,
      label: "Um trecho",
      text: "Texto selecionado",
      note: "Minha nota",
      color: "yellow",
    });
    await Promise.all([
      store.settings({ fontSize: 24, theme: "night" }),
      store.change("v1-2", key, { type: "position", value: position }),
      store.change("v1-2", key, {
        type: "upsert",
        value: annotation("destaque-1"),
      }),
      store.change("v1-2", key, {
        type: "upsert",
        value: annotation("destaque-2"),
      }),
    ]);
    const restarted = new ReaderStore(file);
    const saved = await restarted.get("v1-2", key);
    assert.equal(saved.settings.fontSize, 24);
    assert.equal(saved.settings.theme, "night");
    assert.deepEqual(saved.reading.position, position);
    assert.equal(saved.reading.annotations.length, 2);
    assert.equal(
      (await restarted.get("v1-2", "b".repeat(64))).reading.position,
      null,
    );
    const backup = await restarted.backup();
    await restarted.change("v1-2", key, { type: "remove", id: "destaque-1" });
    assert.equal(
      (await restarted.get("v1-2", key)).reading.annotations.length,
      1,
    );
    await restarted.restore(backup, new Set(["v1-2"]));
    assert.equal(
      (await restarted.get("v1-2", key)).reading.annotations.length,
      2,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
test("leitor rejeita ajustes inválidos, cores arbitrárias, anotações enormes e backups de outra aplicação", async () => {
  assert.throws(() => validateReaderSettings({ fontSize: 1000 }), /intervalo/);
  assert.throws(
    () => validateReaderSettings({ theme: "url(javascript:1)" }),
    /Opção/,
  );
  assert.throws(
    () => validateReaderSettings({ customText: "red; display:none" }),
    /cor/,
  );
  assert.throws(
    () => validateReaderSettings({ unknown: true }),
    /desconhecido/,
  );
  assert.throws(
    () => validateReaderSettings({ constructor: "#ffffff" }),
    /desconhecido/,
  );
  assert.throws(
    () =>
      validateAnnotation({
        type: "bookmark",
        id: "teste-123",
        cfi: "epubcfi()",
        label: "",
      }),
    /Posição/,
  );
  assert.throws(
    () =>
      validateAnnotation({
        type: "highlight",
        id: "teste-123",
        cfi: "epubcfi(/6/2)",
        label: "",
        text: "a".repeat(5000),
      }),
    /Trecho/,
  );
  const store = new ReaderStore("unused");
  assert.throws(
    () => store.restore({ version: 1, books: {} }, new Set()),
    /backup/,
  );
});

test("API do leitor salva sem alterar o acompanhamento, rejeita PDF/índice inválido e versões divergentes", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "biblioteca-reader-api-"));
  const stateFile = path.join(dir, "estado.json");
  const original = JSON.stringify({
    version: 1,
    books: { "v1-2": { status: "read", notes: "Nota pessoal preservada" } },
  });
  await writeFile(stateFile, original);
  let app;
  try {
    await writeLegacyLibrary(dir);
    await mkdir(path.join(dir, "livros"));
    await writeFile(path.join(dir, "livros/Machado de Assis - Papéis avulsos.epub"), "EPUB fixture");
    await writeFile(path.join(dir, "livros/Autoria fictícia - Caderno em PDF.pdf"), "%PDF-fixture");
    await writeFile(path.join(dir, "_catalogo/downloads.json"), JSON.stringify({ items: [
      { id: "v1-2", path: "livros/Machado de Assis - Papéis avulsos.epub" },
      { id: "v1-13", path: "livros/Autoria fictícia - Caderno em PDF.pdf" },
    ] }));
    app = await createApp({ libraryRoot: dir, stateFile, port: 0, quiet: true });
    const url = app.url + "/api/reader/books/v1-2?index=0";
    const first = await fetch(url);
    assert.equal(first.status, 200);
    const reading = await first.json();
    assert.match(reading.fileKey, /^[a-f\d]{64}$/);
    assert.equal(reading.reading.position, null);
    const patch = (url, body, headers = {}) =>
      fetch(url, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify(body),
      });
    const position = {
      cfi: "epubcfi(/6/2!/4/2:2)",
      href: "cap1.xhtml",
      chapter: "Teste",
      percentage: 0.21,
    };
    assert.equal(
      (await patch(url, { type: "position", value: position })).status,
      409,
    );
    assert.equal(
      (
        await patch(url + "&fileKey=" + reading.fileKey, {
          type: "position",
          value: position,
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await patch(app.url + "/api/reader/settings", {
          fontSize: 23,
          theme: "sepia",
        })
      ).status,
      200,
    );
    assert.equal(
      (await patch(app.url + "/api/reader/settings", { fontSize: 100 })).status,
      400,
    );
    assert.equal(
      (
        await patch(
          app.url + "/api/reader/settings",
          { fontSize: 22 },
          { Origin: "https://outside.invalid" },
        )
      ).status,
      403,
    );
    assert.equal(
      (await fetch(app.url + "/api/reader/books/v1-2?index=-1")).status,
      404,
    );
    assert.equal(
      (await fetch(app.url + "/api/reader/books/v1-13?index=0")).status,
      404,
    );
    assert.equal(
      (await fetch(app.url + "/api/reader/books/v1-999999")).status,
      404,
    );
    const reopened = await (await fetch(url)).json();
    assert.equal(reopened.settings.fontSize, 23);
    assert.deepEqual(reopened.reading.position, position);
    assert.equal(await readFile(stateFile, "utf8"), original);
    assert.equal(path.dirname(app.readerStore.store.file), dir);
  } finally {
    await app?.close();
    await rm(dir, { recursive: true, force: true });
  }
});
