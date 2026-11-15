import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import JSZip from "jszip";
const feature = await import("./import-pages.mjs").catch(() => ({}));
const html = `<div class="main-inner"><div class="font-semibold text-2xl">Ensaio sobre a Cegueira<span>🔍</span></div><a href="/search?q=Saramago">Saramago, José</a><a href="/search?q=ePubLibre">ePubLibre, 1995</a><div class="font-semibold text-sm">Portuguese [pt] · EPUB · 0.4MB · 1995</div><div id="cover_aarecord_id__md5:54c5487d1fd40dcb8bf7a2061741209d"><img src="https://example.org/capa.jpg"></div><a class="js-download-link" href="/fast_download/hash/0/0">Servidor 1</a><a href="/fast_download/hash/0/0?viewer=1">Viewer</a><a class="js-download-link" href="/slow_download/hash/0/1">Servidor 2</a><script>globalThis.injected=true</script></div>`;
test("extracts book identity and distinct servers, never runs supplied scripts or treats edition year as original year", () => {
  assert.equal(typeof feature.parseImportPage, "function");
  const p = feature.parseImportPage(
    html,
    "https://example.org/md5/54c5487d1fd40dcb8bf7a2061741209d",
  );
  assert.equal(p.title, "Ensaio sobre a Cegueira");
  assert.deepEqual(p.authors, ["Saramago, José"]);
  assert.equal(p.language, "pt");
  assert.equal(p.format, "EPUB");
  assert.equal(p.md5, "54c5487d1fd40dcb8bf7a2061741209d");
  assert.equal(p.servers.length, 2);
  assert.equal(p.servers[1].url, "https://example.org/slow_download/hash/0/1");
  assert.equal(p.originalYear, undefined);
  assert.equal(globalThis.injected, undefined);
});
test("blocks private addresses, credentials, non-web schemes and mixed DNS answers before connecting", async () => {
  assert.equal(typeof feature.assertPublicUrl, "function");
  for (const url of [
    "file:///etc/passwd",
    "http://127.0.0.1/",
    "http://[::1]/",
    "http://169.254.169.254/",
    "https://user:password@example.org/",
  ])
    await assert.rejects(() => feature.assertPublicUrl(url));
  await assert.rejects(() =>
    feature.assertPublicUrl("http://public.example/", async () => [
      { address: "93.184.216.34", family: 4 },
      { address: "10.0.0.1", family: 4 },
    ]),
  );
});
async function fixture() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "book-import-"));
  const appRoot = path.join(dir, "app");
  await mkdir(path.join(dir, "_catalogo"));
  await mkdir(path.join(appRoot, "data"), { recursive: true });
  await writeFile(
    path.join(dir, "_catalogo/biblioteca-unificada.json"),
    JSON.stringify({
      version: 1,
      books: [
        {
          id: "v1-1",
          number: 1,
          volume: 1,
          title: "Livro existente",
          author: "Outra Autora",
        },
      ],
    }),
  );
  await writeFile(
    path.join(dir, "_catalogo/downloads.json"),
    JSON.stringify({ items: [] }),
  );
  const zip = new JSZip();
  zip.file("mimetype", "application/epub+zip");
  zip.file(
    "META-INF/container.xml",
    '<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>',
  );
  zip.file(
    "OPS/book.opf",
    '<package xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>Livro de Teste</dc:title><dc:creator>Pessoa Autora</dc:creator><dc:language>pt-BR</dc:language></metadata><manifest><item id="c" href="c.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c"/></spine></package>',
  );
  zip.file(
    "OPS/c.xhtml",
    "<html><body><p>Conteúdo válido para ler offline.</p></body></html>",
  );
  return {
    dir,
    appRoot,
    bytes: await zip.generateAsync({ type: "nodebuffer" }),
  };
}
test("tries failed, HTML and corrupt mirrors sequentially, stops after valid EPUB and persists a readable catalog entry", async () => {
  assert.equal(typeof feature.ImportManager, "function");
  const f = await fixture();
  let active = 0,
    maxActive = 0;
  const requested = [];
  const server = http.createServer((req, res) => {
    requested.push(req.url);
    active++;
    maxActive = Math.max(active, maxActive);
    setTimeout(() => {
      if (req.url === "/page") {
        res.setHeader("Content-Type", "text/html");
        res.end(
          '<h1>Livro de Teste</h1><meta name="author" content="Pessoa Autora"><a class="js-download-link" href="/bad">1</a><a class="js-download-link" href="/login">2</a><a class="js-download-link" href="/corrupt.epub">3</a><a class="js-download-link" href="/good.epub">4</a><a class="js-download-link" href="/never.epub">5</a>',
        );
      } else if (req.url === "/bad") {
        res.statusCode = 503;
        res.end("offline");
      } else if (req.url === "/login") {
        res.setHeader("Content-Type", "text/html");
        res.end("<h1>Login</h1>");
      } else {
        res.setHeader("Content-Type", "application/epub+zip");
        res.end(
          req.url === "/corrupt.epub" ? Buffer.from("PK invalid") : f.bytes,
        );
      }
      active--;
    }, 15);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://library.test:${server.address().port}/page`;
  let manager;
  try {
    const policy = async (value) => ({
      url: new URL(value),
      address: "127.0.0.1",
      family: 4,
    });
    manager = new feature.ImportManager({
      appRoot: f.appRoot,
      libraryRoot: f.dir,
      policy,
      render: null,
    });
    const job = await manager.start({ url });
    await manager.queue;
    const done = await manager.get(job.id);
    assert.equal(done.status, "completed", JSON.stringify(done));
    assert.equal(done.attempts.length, 4);
    assert.equal(maxActive, 1);
    assert.ok(!requested.includes("/never.epub"));
    assert.match(
      done.result.path,
      /^livros\/volume-1\/Pessoa Autora - Livro de Teste/,
    );
    assert.equal(
      createHash("sha256")
        .update(await readFile(path.join(f.dir, done.result.path)))
        .digest("hex"),
      createHash("sha256").update(f.bytes).digest("hex"),
    );
    const { readCatalogData, readDownloads, enrichCatalog } =
      await import("./catalog.mjs");
    const catalog = await readCatalogData(f.dir);
    assert.equal(catalog.books.length, 2);
    const enriched = await enrichCatalog(f.dir, f.appRoot, catalog.books, {
      books: {},
    });
    const book = enriched.find((b) => b.id === done.result.bookId);
    assert.equal(book.filePresent, true);
    assert.equal(book.status, "downloaded");
    assert.equal((await readDownloads(f.dir)).length, 1);
    const again = await manager.start({ url });
    await manager.queue;
    assert.equal(
      (await manager.get(again.id)).result.bookId,
      done.result.bookId,
    );
    assert.equal((await readDownloads(f.dir)).length, 1);
    await rm(path.join(f.dir, done.result.path));
    const restore = await manager.start({ url });
    await manager.queue;
    const restored = await manager.get(restore.id);
    assert.equal(restored.status, "completed");
    assert.equal(restored.result.duplicate, false);
    assert.ok(
      (await readFile(path.join(f.dir, restored.result.path))).equals(f.bytes),
    );
    assert.match(restored.result.url, /index=0$/);
  } finally {
    await manager?.close();
    await new Promise((r) => server.close(r));
    await rm(f.dir, { recursive: true, force: true });
  }
});
test("a failed or cancelled job never registers a file, survives reload, and redirects cannot escape the network policy", async () => {
  const f = await fixture();
  let blockedHits = 0;
  const server = http.createServer((req, res) => {
    if (req.url === "/redirect") {
      res.writeHead(302, { Location: "http://private.test/secret" });
      res.end();
    } else {
      res.setHeader("Content-Type", "text/html");
      res.end(
        '<h1>Livro de Teste</h1><meta name="author" content="Pessoa Autora"><a class="js-download-link" href="/redirect">Servidor</a>',
      );
    }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://library.test:${server.address().port}/page`;
  const policy = async (value) => {
    const u = new URL(value);
    if (u.hostname !== "library.test") {
      blockedHits++;
      throw new Error("Blocked private destination");
    }
    return { url: u, address: "127.0.0.1", family: 4 };
  };
  let manager = new feature.ImportManager({
    appRoot: f.appRoot,
    libraryRoot: f.dir,
    policy,
    render: null,
  });
  try {
    const j = await manager.start({ url });
    await manager.queue;
    assert.equal((await manager.get(j.id)).status, "failed");
    assert.equal(blockedHits, 1);
    assert.rejects(() =>
      readFile(path.join(f.dir, "_catalogo/importados-web.json")),
    );
    const cancel = await manager.start({ url });
    await manager.cancel(cancel.id);
    await manager.queue;
    assert.equal((await manager.get(cancel.id)).status, "cancelled");
    await manager.close();
    manager = new feature.ImportManager({
      appRoot: f.appRoot,
      libraryRoot: f.dir,
      policy,
      render: null,
    });
    assert.equal((await manager.get(j.id)).status, "failed");
    assert.equal((await manager.get(cancel.id)).status, "cancelled");
  } finally {
    await manager.close();
    await new Promise((r) => server.close(r));
    await rm(f.dir, { recursive: true, force: true });
  }
});
test("opens the dynamic page after an initial verification response and waits for the actual book and servers", async () => {
  const f = await fixture();
  let pages = 0;
  const server = http.createServer((req, res) => {
    if (req.url === "/good.epub") {
      res.setHeader("Content-Type", "application/epub+zip");
      return res.end(f.bytes);
    }
    res.setHeader("Content-Type", "text/html");
    if (++pages === 1) {
      res.statusCode = 403;
      return res.end("Browser verification");
    }
    res.end(
      `<html><body>Carregando<script>setTimeout(()=>{document.body.innerHTML='<h1>Livro de Teste</h1><meta name="author" content="Pessoa Autora"><a class="js-download-link" href="/good.epub">Servidor dinâmico</a>'},120)</script></body></html>`,
    );
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  let manager;
  try {
    const policy = async (value) => ({
      url: new URL(value),
      address: "127.0.0.1",
      family: 4,
    });
    manager = new feature.ImportManager({
      appRoot: f.appRoot,
      libraryRoot: f.dir,
      policy,
    });
    const j = await manager.start({
      url: `http://library.test:${server.address().port}/page`,
    });
    await manager.queue;
    const done = await manager.get(j.id);
    assert.equal(done.status, "completed", done.message);
    assert.equal(done.page.title, "Livro de Teste");
    assert.equal(done.attempts[0].label, "Servidor dinâmico");
  } finally {
    await manager?.close();
    await new Promise((r) => server.close(r));
    await rm(f.dir, { recursive: true, force: true });
  }
});
test("a complete EPUB with the wrong declared MD5 is rejected without changing the library", async () => {
  const f = await fixture();
  const server = http.createServer((_req, res) => {
    res.setHeader("Content-Type", "application/epub+zip");
    res.end(f.bytes);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  let manager;
  try {
    const policy = async (value) => ({
      url: new URL(value),
      address: "127.0.0.1",
      family: 4,
    });
    manager = new feature.ImportManager({
      appRoot: f.appRoot,
      libraryRoot: f.dir,
      policy,
      render: null,
    });
    const url = `http://library.test:${server.address().port}/md5/00000000000000000000000000000000`;
    const j = await manager.start({
      url,
      html: '<h1>Livro de Teste</h1><meta name="author" content="Pessoa Autora"><a class="js-download-link" href="/file.epub">Arquivo</a>',
    });
    await manager.queue;
    const done = await manager.get(j.id);
    assert.equal(done.status, "failed");
    assert.match(done.attempts[0].error, /checksum MD5/);
    await assert.rejects(() =>
      readFile(path.join(f.dir, "_catalogo/importados-web.json")),
    );
  } finally {
    await manager?.close();
    await new Promise((r) => server.close(r));
    await rm(f.dir, { recursive: true, force: true });
  }
});
test("a configured source session is scoped to its domain and never sent to an unrelated server", async () => {
  const f = await fixture();
  const session = path.join(f.dir, "session.json");
  await writeFile(
    session,
    JSON.stringify({
      cookies: [
        {
          name: "source-session",
          value: "fixture-session",
          domain: ".library.test",
          path: "/",
          secure: false,
          expires: -1,
        },
      ],
    }),
  );
  const prior = process.env.BIBLIOTECA_IMPORT_STORAGE_STATE;
  process.env.BIBLIOTECA_IMPORT_STORAGE_STATE = session;
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push(req.headers.cookie || "");
    res.end("ok");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    const policy = async (value) => ({
      url: new URL(value),
      address: "127.0.0.1",
      family: 4,
    });
    for (const host of ["library.test", "unrelated.test"]) {
      const r = await feature.requestPublic(
        `http://${host}:${server.address().port}/`,
        { policy },
      );
      for await (const _ of r) {
      }
    }
    assert.deepEqual(seen, ["source-session=fixture-session", ""]);
  } finally {
    if (prior === undefined) delete process.env.BIBLIOTECA_IMPORT_STORAGE_STATE;
    else process.env.BIBLIOTECA_IMPORT_STORAGE_STATE = prior;
    await new Promise((r) => server.close(r));
    await rm(f.dir, { recursive: true, force: true });
  }
});
