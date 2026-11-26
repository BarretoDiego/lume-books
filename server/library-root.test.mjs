import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { resolveLibraryRoot } from "./index.mjs";
import { safeFile } from "./catalog.mjs";

test("BIBLIOTECA_LIBRARY_ROOT substitui a raiz do acervo e mantém o padrão sem a variável", () => {
  const appRoot = path.join(os.tmpdir(), "biblioteca", "catalogo-web");
  assert.equal(resolveLibraryRoot({}, appRoot), path.dirname(appRoot));
  assert.equal(
    resolveLibraryRoot({ BIBLIOTECA_LIBRARY_ROOT: "   " }, appRoot),
    path.dirname(appRoot),
  );
  assert.equal(
    resolveLibraryRoot({ BIBLIOTECA_LIBRARY_ROOT: "/srv/dados/suite/biblioteca" }, appRoot),
    path.resolve("/srv/dados/suite/biblioteca"),
  );
  assert.equal(
    resolveLibraryRoot({ BIBLIOTECA_LIBRARY_ROOT: "acervo" }, appRoot),
    path.resolve("acervo"),
  );
});

test("safeFile continua confinado à raiz configurada", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "biblioteca-root-"));
  try {
    const root = path.join(temp, "dados", "biblioteca");
    const outside = path.join(temp, "fora");
    await mkdir(path.join(root, "livros"), { recursive: true });
    await mkdir(outside, { recursive: true });
    await writeFile(path.join(root, "livros", "obra.epub"), "epub");
    await writeFile(path.join(outside, "segredo.epub"), "x");
    await symlink(path.join(outside, "segredo.epub"), path.join(root, "livros", "fuga.epub"));

    const libraryRoot = resolveLibraryRoot({ BIBLIOTECA_LIBRARY_ROOT: root });
    const ok = await safeFile(libraryRoot, "livros/obra.epub", ["livros"]);
    assert.equal(ok?.relativePath, path.join("livros", "obra.epub"));
    assert.equal(await safeFile(libraryRoot, "livros/fuga.epub", ["livros"]), null);
    assert.equal(await safeFile(libraryRoot, "../fora/segredo.epub", ["livros"]), null);
    assert.equal(await safeFile(libraryRoot, path.join(outside, "segredo.epub"), ["livros"]), null);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
