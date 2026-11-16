import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import http from "node:http";
import { createHash } from "node:crypto";
import JSZip from "jszip";
import { StateStore } from "./state.mjs";
const feature = await import("./xteink.mjs").catch(() => ({}));
const fixture = async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "xteink-"));
  await mkdir(path.join(root, "livros"));
  const bytes = Buffer.from("unchanged-test-epub-bytes");
  await writeFile(path.join(root, "livros/test.epub"), bytes);
  const hash = createHash("sha256").update(bytes).digest("hex");
  const books = [
    {
      id: "v9-1",
      title: "Livro & <teste>",
      author: 'Autora "A"',
      language: "pt-BR",
      volume: 9,
      files: [
        {
          path: "livros/test.epub",
          name: "test.epub",
          format: "EPUB",
          bytes: bytes.length,
          sha256: hash,
        },
      ],
    },
    {
      id: "v9-2",
      title: "PDF",
      author: "B",
      language: "pt-BR",
      volume: 9,
      files: [{ path: "livros/file.pdf", format: "PDF" }],
    },
    {
      id: "v9-3",
      title: "English",
      author: "C",
      language: "en-US",
      volume: 9,
      files: [
        {
          path: "livros/test.epub",
          format: "EPUB",
          bytes: bytes.length,
          sha256: hash,
        },
      ],
    },
  ];
  return { root, bytes, books };
};
test("OPDS exposes actual EPUBs, escapes XML, filters language and never publishes private notes", async () => {
  assert.equal(typeof feature.opdsFeed, "function");
  const f = await fixture();
  try {
    f.books[0].notes = "private";
    const xml = feature.opdsFeed(
      f.books,
      new URL("https://books.example/opds/epub?lang=pt-BR"),
    );
    assert.match(xml, /application\/epub\+zip/);
    assert.match(xml, /Livro &amp; &lt;teste&gt;/);
    assert.match(xml, /https:\/\/books.example\/api\/files\/v9-1\?index=0/);
    assert.doesNotMatch(xml, /private|<title>PDF<|<title>English</);
    const search = feature.opdsFeed(
      f.books,
      new URL("https://books.example/opds/epub?q=Autora"),
    );
    assert.match(search, /v9-1/);
    assert.doesNotMatch(search, /<title>English</);
  } finally {
    await rm(f.root, { recursive: true });
  }
});
test("SD bundle preserves EPUB bytes and separates first-setup credentials from normal book transfers", async () => {
  assert.equal(typeof feature.XteinkLibrary, "function");
  const f = await fixture();
  const manager = new feature.XteinkLibrary({
    libraryRoot: f.root,
    appRoot: path.resolve("."),
    stateFile: path.join(f.root, "device.json"),
    getBooks: async () => f.books,
    getSyncConfig: async () => ({
      username: "fixture-user",
      password: "fixture-secret",
    }),
    publicUrl: "https://books.example",
  });
  try {
    const job = await manager.start({
      kind: "bundle",
      bookIds: ["v9-1"],
      includeConfig: true,
    });
    await manager.idle();
    const done = (await manager.state()).jobs.find((j) => j.id === job.id);
    assert.equal(done.status, "complete", done.error);
    const z = await JSZip.loadAsync(
      await readFile(await manager.output(done.id)),
    );
    assert.deepEqual(
      await z.file("Biblioteca/test.epub").async("nodebuffer"),
      f.bytes,
    );
    const config = JSON.parse(
      await z
        .file("Primeira configuracao/.crosspoint/koreader.json")
        .async("string"),
    );
    assert.equal(config.serverUrl, "https://books.example");
    assert.equal(config.matchMethod, 1);
    assert.equal(config.password, "fixture-secret");
    assert.ok(!z.file(".crosspoint/koreader.json"));
    assert.ok(!z.file("estado.json"));
    const second = await manager.start({ kind: "bundle", bookIds: ["v9-1"] });
    await manager.idle();
    const normal = await JSZip.loadAsync(
      await readFile(await manager.output(second.id)),
    );
    assert.ok(
      !Object.keys(normal.files).some((s) => s.includes("koreader.json")),
    );
    await assert.rejects(
      manager.start({ kind: "bundle", bookIds: ["../../bad"] }),
    );
  } finally {
    await manager.close();
    await rm(f.root, { recursive: true });
  }
});
test("device pairing rejects internet/localhost targets and recognizes only X4 Pro before uploading", async () => {
  assert.equal(typeof feature.deviceAddress, "function");
  for (const value of [
    "http://127.0.0.1",
    "http://169.254.169.254",
    "https://example.com",
    "http://10.0.0.2/other",
    "http://user:pass@192.168.1.2",
  ])
    assert.throws(() => feature.deviceAddress(value));
  assert.equal(feature.deviceAddress("192.168.4.1"), "http://192.168.4.1");
  assert.equal(
    feature.deviceAddress("http://192.168.1.8"),
    "http://192.168.1.8",
  );
  assert.throws(() => feature.checkDevice({ device: "X4", version: "1.6.1" }));
  assert.equal(
    feature.checkDevice({ device: "Xteink X4 Pro", version: "1.6.1" }).model,
    "x4pro",
  );
});
test("Wi-Fi transfer keeps existing files and verifies new bytes using the real device HTTP contract", async () => {
  assert.equal(typeof feature.sendDeviceFiles, "function");
  const requests = [];
  const server = http.createServer(async (req, res) => {
    requests.push(req.url);
    res.setHeader("content-type", "application/json");
    if (req.url === "/api/status")
      return res.end(JSON.stringify({ device: "X4Pro", version: "1.6.1" }));
    if (req.url.startsWith("/api/files"))
      return res.end(
        JSON.stringify([
          { name: "existing.epub", isDirectory: false, size: 8 },
        ]),
      );
    if (req.url.startsWith("/mkdir")) return res.end("created");
    if (req.url.startsWith("/download")) return res.end("NEW-BYTES");
    if (req.url.startsWith("/upload")) {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const text = Buffer.concat(chunks).toString();
      assert.ok(text.includes("new.epub"));
      assert.ok(text.includes("NEW-BYTES"));
      return res.end("File uploaded successfully: new.epub");
    }
    res.statusCode = 404;
    res.end("{}");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    const url = "http://127.0.0.1:" + server.address().port;
    const result = await feature.sendDeviceFiles(
      "192.168.4.1",
      [
        { name: "existing.epub", bytes: Buffer.from("OLD-FILE") },
        { name: "new.epub", bytes: Buffer.from("NEW-BYTES") },
      ],
      {
        requestFetch: (target, init) => {
          const u = new URL(target);
          return fetch(url + u.pathname + u.search, init);
        },
      },
    );
    assert.equal(result.sent, 1);
    assert.equal(result.skipped, 1);
    assert.ok(!requests.some((r) => r.includes("overwrite")));
    assert.equal(requests.filter((r) => r.startsWith("/upload")).length, 1);
  } finally {
    await new Promise((r) => server.close(r));
  }
});
test("native progress updates reading status without erasing notes or reopening a finished book", async () => {
  assert.equal(typeof feature.applyNativeStatus, "function");
  const root = await mkdtemp(path.join(os.tmpdir(), "device-progress-"));
  try {
    const store = new StateStore(path.join(root, "state.json"));
    await store.update((s) => ({
      ...s,
      books: {
        "v9-1": {
          status: "owned",
          notes: "Keep this",
          updatedAt: "2020-01-01",
        },
      },
    }));
    await feature.applyNativeStatus(store, "v9-1", 0.4);
    assert.equal((await store.read()).books["v9-1"].status, "reading");
    assert.equal((await store.read()).books["v9-1"].notes, "Keep this");
    await feature.applyNativeStatus(store, "v9-1", 1);
    assert.equal((await store.read()).books["v9-1"].status, "read");
    await feature.applyNativeStatus(store, "v9-1", 0.2);
    assert.equal((await store.read()).books["v9-1"].status, "read");
  } finally {
    await rm(root, { recursive: true });
  }
});
test("native progress retains catalog initial notes when no manual state existed", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "device-initial-note-"));
  try {
    const store = new StateStore(path.join(root, "state.json"));
    await feature.applyNativeStatus(
      store,
      "v9-2",
      0.2,
      "Original catalog note",
    );
    assert.equal(
      (await store.read()).books["v9-2"].notes,
      "Original catalog note",
    );
  } finally {
    await rm(root, { recursive: true });
  }
});
test("profile changes enforce revisions and survive restart without changing book progress", async () => {
  const f = await fixture();
  const opts = {
    libraryRoot: f.root,
    appRoot: path.resolve("."),
    stateFile: path.join(f.root, "device.json"),
    getBooks: async () => f.books,
    getSyncConfig: async () => ({ username: "x", password: "y" }),
  };
  const m = new feature.XteinkLibrary(opts);
  try {
    const p = {
      model: "x4pro",
      variant: "unknown",
      installed: "unknown",
      version: "",
      address: "",
      received: false,
      expectedUpdatedAt: null,
    };
    await m.saveProfile(p);
    await assert.rejects(
      m.saveProfile({ ...p, received: true }),
      (e) => e.status === 409,
    );
    const second = new feature.XteinkLibrary(opts);
    assert.equal((await second.state()).profile.received, false);
    assert.equal((await second.state()).profile.variant, "unknown");
    await second.close();
  } finally {
    await m.close();
    await rm(f.root, { recursive: true });
  }
});
test("adding the library OPDS preserves other catalogs and does not add it twice", async () => {
  assert.equal(typeof feature.configureDeviceCatalog, "function");
  const servers = [
      { index: 0, name: "Other", url: "http://other/opds", hasPassword: true },
    ],
    writes = [];
  const requestFetch = async (url, init = {}) => {
    if (url.endsWith("/api/status"))
      return Response.json({ device: "X4Pro", version: "1.6.1" });
    if (init.method === "POST") {
      const value = JSON.parse(init.body);
      writes.push(value);
      servers.push({ index: servers.length, ...value });
      return new Response("saved");
    }
    return Response.json(servers);
  };
  await feature.configureDeviceCatalog(
    "192.168.4.1",
    "https://books.example/opds/epub",
    { requestFetch },
  );
  await feature.configureDeviceCatalog(
    "192.168.4.1",
    "https://books.example/opds/epub",
    { requestFetch },
  );
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0], {
    name: "Minha biblioteca",
    url: "https://books.example/opds/epub",
  });
  assert.equal(servers[0].name, "Other");
  assert.equal(servers[0].hasPassword, true);
});
test("removing a generated package preserves the source EPUB and rejects removal while active", async () => {
  const f = await fixture();
  const m = new feature.XteinkLibrary({
    libraryRoot: f.root,
    appRoot: path.resolve("."),
    stateFile: path.join(f.root, "device.json"),
    getBooks: async () => f.books,
    getSyncConfig: async () => ({ username: "a", password: "b" }),
  });
  try {
    assert.equal(typeof m.remove, "function");
    let resume;
    m.queue = new Promise((resolve) => {
      resume = resolve;
    });
    const j = await m.start({ kind: "bundle", bookIds: ["v9-1"] });
    try {
      await assert.rejects(m.remove(j.id), /Cancele o preparo/);
    } finally {
      resume();
    }
    await m.idle();
    const file = await m.output(j.id);
    await m.remove(j.id);
    await assert.rejects(readFile(file));
    assert.deepEqual(
      await readFile(path.join(f.root, "livros/test.epub")),
      f.bytes,
    );
    assert.equal((await m.state()).jobs.length, 0);
  } finally {
    await m.close();
    await rm(f.root, { recursive: true });
  }
});
test("firmware checks select only a stable X4 Pro asset with a trusted upstream checksum", () => {
  assert.equal(typeof feature.selectFirmwareRelease, "function");
  const release = {
    tag_name: "v1.6.2",
    published_at: "2026-11-16T00:00:00Z",
    draft: false,
    prerelease: false,
    html_url: "https://github.com/uxjulia/CrossInk/releases/tag/v1.6.2",
    assets: [
      {
        name: "firmware-x4-classic-v1.6.2.bin",
        size: 200,
        digest: "sha256:" + "a".repeat(64),
        browser_download_url:
          "https://github.com/uxjulia/CrossInk/releases/download/v1.6.2/classic.bin",
      },
      {
        name: "firmware-x4-pro-v1.6.2.bin",
        size: 100,
        digest: "sha256:" + "b".repeat(64),
        browser_download_url:
          "https://github.com/uxjulia/CrossInk/releases/download/v1.6.2/pro.bin",
      },
    ],
  };
  const selected = feature.selectFirmwareRelease("crossink", release);
  assert.equal(selected.sha256, "b".repeat(64));
  assert.equal(selected.model, "x4pro");
  assert.equal(selected.assetFile, "firmware-x4-pro-v1.6.2.bin");
  assert.throws(() =>
    feature.selectFirmwareRelease("crossink", { ...release, prerelease: true }),
  );
  assert.throws(() =>
    feature.selectFirmwareRelease("crossink", {
      ...release,
      assets: [release.assets[0]],
    }),
  );
  assert.throws(() =>
    feature.selectFirmwareRelease("crossink", {
      ...release,
      assets: [
        {
          ...release.assets[1],
          browser_download_url: "https://attacker.example/fw.bin",
        },
      ],
    }),
  );
});
