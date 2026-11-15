import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  cp,
  rm,
  symlink,
} from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  readCatalog,
  safeFile,
  describeEdition,
  enrichCatalog,
  readLegacyCatalog,
  validateCanonicalBooks,
  validateReadingRoutes,
} from "./catalog.mjs";
import { StateStore, validateBackup, validateProgress } from "./state.mjs";
import { createApp } from "./index.mjs";
import { validateCrop, cropMetadata } from "./covers.mjs";

const appRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const libraryRoot = path.resolve(appRoot, "..");
const fixture = () => mkdtemp(path.join(appRoot, "data/.test-"));

test("API expõe somente o percurso Nordeste com etapas e referências válidas sem alterar o acompanhamento", async () => {
  const dir = await fixture();
  let app;
  try {
    const books = (await readLegacyCatalog(libraryRoot))
      .slice(0, 2)
      .map((book) => ({
        ...book,
        collection: "Nordeste",
        region: "Nordeste",
      }));
    const route = {
      id: "nordeste",
      title: "Nordeste: história, literatura e cultura",
      bookIds: books.map((book) => book.id),
      objective: "Uma leitura por vez.",
      stages: [
        {
          order: 2,
          title: "Segunda etapa",
          bookIds: [books[1].id],
          attention: "Nota.",
        },
        {
          order: 1,
          title: "Primeira etapa",
          bookIds: [books[0].id],
          sourcesText: "Fonte informada.",
        },
      ],
    };
    const document = {
      version: 1,
      books,
      routes: [{ id: "outro", privateField: "Não expor" }, route],
    };
    assert.deepEqual(
      validateReadingRoutes(document, books)[0].stages.map(
        (stage) => stage.order,
      ),
      [1, 2],
    );
    assert.throws(
      () =>
        validateReadingRoutes({ ...document, routes: [route, route] }, books),
      /duplicado/,
    );
    assert.throws(
      () =>
        validateReadingRoutes(
          {
            routes: [
              {
                ...route,
                stages: [{ order: 1, title: "Inválida", bookIds: ["hq-999"] }],
              },
            ],
          },
          books,
        ),
      /referência/,
    );
    const catalogFile = path.join(dir, "source.json");
    const stateFile = path.join(dir, "estado.json");
    const state = '{"version":1,"updatedAt":null,"books":{}}\n';
    await writeFile(catalogFile, JSON.stringify(document));
    await writeFile(stateFile, state);
    app = await createApp({
      libraryRoot,
      appRoot,
      catalogFile,
      stateFile,
      port: 0,
      quiet: true,
    });
    const response = await fetch(app.url + "/api/catalog");
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.books.length, 2);
    assert.equal(data.books[0].region, "Nordeste");
    assert.equal(data.routes.length, 1);
    assert.equal(data.routes[0].id, "nordeste");
    assert.equal(data.routes[0].stages[0].sourcesText, "Fonte informada.");
    assert.equal(data.routes[0].privateField, undefined);
    assert.equal(await readFile(stateFile, "utf8"), state);
  } finally {
    await app?.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("HTML da aplicação não fica em cache para impedir bundles antigos após uma publicação", async () => {
  const dir = await fixture();
  let app;
  try {
    app = await createApp({
      libraryRoot,
      appRoot,
      stateFile: path.join(dir, "estado.json"),
      port: 0,
      quiet: true,
    });
    const response = await fetch(app.url + "/?v=cache-regression");
    assert.equal(response.status, 200);
    assert.match(response.headers.get("cache-control"), /no-store/);
    assert.match(response.headers.get("cache-control"), /max-age=0/);
    assert.match(await response.text(), /\/assets\/index-.*\.js/);
  } finally {
    await app?.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("fonte JSON tem prioridade e aceita novos IDs sem renumerar registros legados; fonte inválida não cai silenciosamente no README", async () => {
  const dir = await fixture();
  try {
    await mkdir(path.join(dir, "_catalogo"));
    await cp(path.join(libraryRoot, "README.md"), path.join(dir, "README.md"));
    await cp(
      path.join(libraryRoot, "_catalogo/biblioteca_pessoal_volume1.tsv"),
      path.join(dir, "_catalogo/biblioteca_pessoal_volume1.tsv"),
    );
    const legacy = await readLegacyCatalog(libraryRoot);
    assert.equal((await readCatalog(dir)).length, legacy.length);
    const existing = legacy.find((book) => book.id === "v1-2");
    const added = {
      ...existing,
      id: "v2-139",
      number: 139,
      volume: 2,
      title: "Nova obra de teste",
      initialStatus: "read",
      initialNotes: "Nota da fonte",
      aliases: ["Outro nome de teste"],
    };
    const file = path.join(dir, "_catalogo/biblioteca-unificada.json");
    await writeFile(
      file,
      JSON.stringify({
        version: 1,
        books: [existing, added],
        routes: [],
        resources: [],
      }),
    );
    const unified = await readCatalog(dir);
    assert.deepEqual(
      unified.map((book) => book.id),
      ["v1-2", "v2-139"],
    );
    assert.equal(unified[1].initialStatus, "read");
    assert.equal(unified[1].aliases[0], "Outro nome de teste");
    assert.throws(
      () => validateCanonicalBooks({ version: 1, books: [existing, existing] }),
      /duplicados/,
    );
    await writeFile(file, "{ JSON incompleto");
    await assert.rejects(() => readCatalog(dir), /JSON do catálogo unificado/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("QA com override canônico preserva arquivo de acompanhamento byte a byte e mantém notas pessoais acima das iniciais", async () => {
  const dir = await fixture();
  let app;
  try {
    const seed = (await readLegacyCatalog(libraryRoot)).find(
      (book) => book.id === "v1-2",
    );
    const added = {
      ...seed,
      id: "v2-139",
      number: 139,
      volume: 2,
      title: "Nova obra de teste",
      initialStatus: "read",
      initialNotes: "Nota inicial da planilha",
    };
    const source = path.join(dir, "staging.json");
    await writeFile(
      source,
      JSON.stringify({
        version: 1,
        books: [
          { ...seed, initialNotes: "Não substituir a nota pessoal" },
          added,
        ],
      }),
    );
    const stateFile = path.join(dir, "estado.json");
    const original =
      '{\n  "version": 1,\n  "updatedAt": null,\n  "books": { "v1-2": { "status": "reading", "notes": "Minha nota pessoal" } }\n}\n';
    await writeFile(stateFile, original);
    app = await createApp({
      libraryRoot,
      appRoot,
      stateFile,
      catalogFile: source,
      port: 0,
      quiet: true,
    });
    const response = await fetch(app.url + "/api/catalog").then((result) =>
      result.json(),
    );
    assert.equal(response.books.length, 2);
    assert.equal(response.books[0].id, "v1-2");
    assert.equal(response.books[0].status, "reading");
    assert.equal(response.books[0].notes, "Minha nota pessoal");
    assert.equal(response.books[1].status, "read");
    assert.equal(response.books[1].notes, "Nota inicial da planilha");
    assert.equal(await readFile(stateFile, "utf8"), original);
  } finally {
    await app?.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("importa o catálogo completo com autores, categorias e IDs estáveis", async () => {
  const books = await readCatalog(libraryRoot);
  assert.ok(books.length > 0);
  assert.equal(new Set(books.map((book) => book.id)).size, books.length);
  assert.equal(
    books.find((book) => book.id === "v1-2").title,
    "Papéis avulsos",
  );
  assert.ok(books.every((book) => book.author && book.category));
  assert.ok(!books.some((book) => book.title.includes("📥")));
});

test("gravações concorrentes preservam todos os status, notas e persistem ao reabrir", async () => {
  const dir = await fixture();
  try {
    const file = path.join(dir, "estado.json"),
      store = new StateStore(file);
    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        store.update((state) => ({
          ...state,
          books: {
            ...state.books,
            ["v1-" + i]: { status: "read", notes: "Nota " + i },
          },
        })),
      ),
    );
    const reopened = await new StateStore(file).read();
    assert.equal(Object.keys(reopened.books).length, 20);
    assert.equal(reopened.books["v1-19"].notes, "Nota 19");
    assert.ok(reopened.updatedAt);
    assert.equal(JSON.parse(await readFile(file, "utf8")).version, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("valida status, tamanho de notas e identidade das obras no backup", () => {
  assert.throws(() => validateProgress({ status: "not-real", notes: "" }));
  assert.throws(() =>
    validateProgress({ status: "read", notes: "x".repeat(5001) }),
  );
  assert.throws(() =>
    validateBackup(
      { version: 1, books: { unknown: { status: "read", notes: "" } } },
      new Set(["v1-1"]),
    ),
  );
  assert.equal(validateProgress({ status: null, notes: "Nota" }).status, null);
});

test("edições em texto ou objeto do manifesto são apresentadas sem causar falha da UI", () => {
  assert.equal(
    describeEdition({
      publisher: "Edições Câmara",
      series: "Prazer de Ler",
      year: 2019,
    }),
    "Edições Câmara · Prazer de Ler · 2019",
  );
  assert.equal(describeEdition("Edição revista"), "Edição revista");
  assert.equal(describeEdition(undefined), null);
});

test("viewport da capa preserva limites da arte original e rejeita cortes inválidos", () => {
  const crop = { x: 134, y: 28, width: 484, height: 690 };
  assert.deepEqual(validateCrop(crop, { width: 750, height: 750 }), crop);
  assert.throws(() =>
    validateCrop({ ...crop, x: -1 }, { width: 750, height: 750 }),
  );
  assert.throws(() =>
    validateCrop({ ...crop, height: 800 }, { width: 750, height: 750 }),
  );
  assert.throws(() =>
    validateCrop({ ...crop, width: Number.NaN }, { width: 750, height: 750 }),
  );
  assert.equal(
    cropMetadata({ width: 750, height: 750, crop }).crop.height,
    690,
  );
});

test("capa editorial preferida substitui folha de rosto local sem alterar o arquivo do livro", async () => {
  const dir = await fixture();
  try {
    const application = path.join(dir, "app");
    await mkdir(path.join(dir, "_catalogo/capas"), { recursive: true });
    await mkdir(path.join(application, "public/covers"), { recursive: true });
    await mkdir(path.join(application, "data"), { recursive: true });
    await writeFile(
      path.join(dir, "_catalogo/capas/local.png"),
      "local-cover-test",
    );
    await writeFile(
      path.join(application, "public/covers/editorial.png"),
      "editorial-cover-test",
    );
    await writeFile(
      path.join(dir, "_catalogo/downloads.json"),
      JSON.stringify({
        items: [{ id: "v1-2", coverPath: "_catalogo/capas/local.png" }],
      }),
    );
    const entry = {
      file: "public/covers/editorial.png",
      source: "Editora conferida",
      sourceUrl: "https://editora.example/livro",
    };
    await writeFile(
      path.join(application, "data/capas.json"),
      JSON.stringify({ "v1-2": entry }),
    );
    const books = (await readCatalog(libraryRoot)).filter(
      (book) => book.id === "v1-2",
    );
    const initial = await enrichCatalog(dir, application, books, { books: {} });
    assert.equal(initial[0].cover.source, "Capa do arquivo local");
    await writeFile(
      path.join(application, "data/capas.json"),
      JSON.stringify({ "v1-2": { ...entry, preferred: true } }),
    );
    const preferred = await enrichCatalog(dir, application, books, {
      books: {},
    });
    assert.equal(preferred[0].cover.source, "Editora conferida");
    assert.equal(
      await readFile(path.join(dir, "_catalogo/capas/local.png"), "utf8"),
      "local-cover-test",
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("detecção de arquivos distingue obras cujo título começa pelo nome do autor", async () => {
  const dir = await fixture();
  try {
    await mkdir(path.join(dir, "livros"));
    await mkdir(path.join(dir, "_catalogo"));
    const original =
      "livros/Ailton Krenak - Ideias para adiar o fim do mundo.epub";
    const copy =
      "livros/Ailton Krenak - Ideias para adiar o fim do mundo - cópia.epub";
    const future = "livros/Ailton Krenak - Futuro ancestral.epub";
    for (const filename of [original, copy, future])
      await writeFile(
        path.join(dir, filename),
        "fixture de associação de arquivo",
      );
    await writeFile(
      path.join(dir, "_catalogo/downloads.json"),
      JSON.stringify({
        items: [{ id: "v1-38", path: original }],
      }),
    );
    const books = [
      {
        id: "v1-38",
        title: "Ideias para adiar o fim do mundo",
        author: "Ailton Krenak",
      },
      {
        id: "v3-23",
        title: "Ailton Krenak: encontros",
        author: "Ailton Krenak; organização de Sérgio Cohn",
      },
      {
        id: "v3-24",
        title: "Ailton Krenak: Futuro ancestral",
        author: "Ailton Krenak",
      },
    ];
    const catalog = await enrichCatalog(dir, appRoot, books, { books: {} });
    assert.deepEqual(
      catalog[1].files,
      [],
      "Encontros não possui arquivo local",
    );
    assert.deepEqual(
      catalog[2].files.map((file) => file.path),
      [future],
    );
    assert.deepEqual(
      catalog[0].files.map((file) => file.path).sort(),
      [original, copy].sort(),
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("arquivo associado no manifesto não é emprestado a uma obra de título semelhante", async () => {
  const dir = await fixture();
  try {
    await mkdir(path.join(dir, "livros"));
    await mkdir(path.join(dir, "_catalogo"));
    const filename = "livros/Euclides da Cunha - Os sertões.epub";
    await writeFile(
      path.join(dir, filename),
      "fixture de associação explícita",
    );
    await writeFile(
      path.join(dir, "_catalogo/downloads.json"),
      JSON.stringify({
        items: [{ id: "v1-21", path: filename }],
      }),
    );
    const books = [
      { id: "v1-21", title: "Os sertões", author: "Euclides da Cunha" },
      {
        id: "hq-99",
        title: "Os sertões: a luta (HQ)",
        author: "Euclides da Cunha; adaptação",
      },
    ];
    const catalog = await enrichCatalog(dir, appRoot, books, { books: {} });
    assert.deepEqual(
      catalog[0].files.map((file) => file.path),
      [filename],
    );
    assert.deepEqual(
      catalog[1].files,
      [],
      "A adaptação não recebe o arquivo do clássico",
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("bloqueia travessia de caminhos e arquivos que escapam por link simbólico", async () => {
  const dir = await fixture();
  try {
    await mkdir(path.join(dir, "livros"));
    await writeFile(path.join(dir, "privado.txt"), "privado");
    await writeFile(path.join(dir, "livros/livro.epub"), "livro");
    await symlink(
      path.join(dir, "privado.txt"),
      path.join(dir, "livros/atalho.epub"),
    );
    assert.equal(await safeFile(dir, "privado.txt", ["livros"]), null);
    assert.equal(
      await safeFile(dir, "livros/../privado.txt", ["livros"]),
      null,
    );
    assert.equal(
      await safeFile(dir, path.join(dir, "livros/livro.epub"), ["livros"]),
      null,
    );
    assert.equal(await safeFile(dir, "livros/atalho.epub", ["livros"]), null);
    assert.equal(
      (await safeFile(dir, "livros/livro.epub", ["livros"])).bytes,
      5,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("API persiste após reinício, reconhece manifesto novo, protege origem e arquivos", async () => {
  const dir = await fixture();
  let app;
  try {
    await mkdir(path.join(dir, "_catalogo"));
    await mkdir(path.join(dir, "livros"));
    await cp(path.join(libraryRoot, "README.md"), path.join(dir, "README.md"));
    await cp(
      path.join(libraryRoot, "_catalogo/biblioteca_pessoal_volume1.tsv"),
      path.join(dir, "_catalogo/biblioteca_pessoal_volume1.tsv"),
    );
    await writeFile(
      path.join(dir, "livros/Machado de Assis - Papéis avulsos.epub"),
      "epub-test",
    );
    await writeFile(path.join(dir, "privado.txt"), "não servir");
    const stateFile = path.join(dir, "estado.json");
    app = await createApp({
      libraryRoot: dir,
      appRoot,
      stateFile,
      port: 0,
      quiet: true,
    });
    let response = await fetch(app.url + "/api/books/v1-2", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        status: "reading",
        notes: "Persistência confirmada",
      }),
    });
    assert.equal(response.status, 200);
    await app.close();
    app = await createApp({
      libraryRoot: dir,
      appRoot,
      stateFile,
      port: 0,
      quiet: true,
    });
    let data = await fetch(app.url + "/api/catalog").then((r) => r.json());
    assert.equal(
      data.books.find((book) => book.id === "v1-2").status,
      "reading",
    );
    assert.equal(
      data.books.find((book) => book.id === "v1-2").notes,
      "Persistência confirmada",
    );
    await writeFile(
      path.join(dir, "_catalogo/downloads.json"),
      JSON.stringify({
        version: 1,
        items: [
          { id: "v1-2", path: "livros/Machado de Assis - Papéis avulsos.epub" },
          { id: "v1-1", path: "privado.txt" },
        ],
      }),
    );
    data = await fetch(app.url + "/api/catalog").then((r) => r.json());
    assert.equal(
      data.books.find((book) => book.id === "v1-2").filePresent,
      true,
    );
    assert.equal(
      data.books.find((book) => book.id === "v1-2").status,
      "reading",
    );
    assert.equal(
      data.books.find((book) => book.id === "v1-1").filePresent,
      false,
    );
    response = await fetch(app.url + "/api/files/v1-2");
    assert.equal(await response.text(), "epub-test");
    assert.match(response.headers.get("content-disposition"), /attachment/);
    assert.equal((await fetch(app.url + "/api/files/v1-1")).status, 404);
    assert.equal(
      (await fetch(app.url + "/api/files/..%2Fprivado.txt")).status,
      404,
    );
    assert.equal(
      (
        await fetch(app.url + "/api/books/v1-2", {
          method: "PATCH",
          headers: {
            Origin: "https://site-externo.example",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ status: "read", notes: "" }),
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await fetch(app.url + "/api/books/v1-2", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: "wrong", notes: "" }),
        })
      ).status,
      400,
    );
    const backup = await fetch(app.url + "/api/backup").then((r) => r.json());
    assert.equal(backup.books["v1-2"].status, "reading");
    assert.equal(
      (
        await fetch(app.url + "/api/backup", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            version: 1,
            books: { "v1-2": { status: "read", notes: "Restaurada" } },
          }),
        })
      ).status,
      200,
    );
    data = await fetch(app.url + "/api/catalog").then((r) => r.json());
    assert.equal(
      data.books.find((book) => book.id === "v1-2").notes,
      "Restaurada",
    );
  } finally {
    await app?.close();
    await rm(dir, { recursive: true, force: true });
  }
});
