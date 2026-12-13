import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import {
  buildBibliotecaManifest,
  handleSuiteDiscovery,
  HEALTH_PATH,
  SUITE_MANIFEST_PATH,
} from "./suite-discovery.mjs";

test("buildBibliotecaManifest adheres to the SelfStream discovery contract without secrets", () => {
  const manifest = buildBibliotecaManifest({ version: "1.0.0" });
  assert.equal(manifest.suite, "selfstream");
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.app, "biblioteca");
  assert.equal(manifest.displayName, "Biblioteca");
  assert.equal(manifest.pairing.version, 2);
  assert.equal(manifest.pairing.scheme, "biblioteca://pair");
  assert.equal(manifest.pairing.claimPath, "/v1/pair/claim");
  assert.equal(manifest.healthPath, "/healthz");
  assert.equal(manifest.license, "AGPL-3.0-or-later");
  assert.ok(Array.isArray(manifest.capabilities) && manifest.capabilities.length > 0);
  assert.equal(/tail[0-9a-f]{5,}\.ts\.net/i.test(JSON.stringify(manifest)), false);
});

test("handleSuiteDiscovery serves /.well-known/suite-service.json and /healthz via GET and HEAD", async () => {
  const server = http.createServer((req, res) => {
    const route = new URL(req.url || "/", "http://127.0.0.1").pathname;
    if (handleSuiteDiscovery(req, res, route, { version: "1.0.0" })) return;
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const manifestRes = await fetch(`${baseUrl}${SUITE_MANIFEST_PATH}`);
    assert.equal(manifestRes.status, 200);
    const body = await manifestRes.json();
    assert.equal(body.app, "biblioteca");
    assert.equal(body.license, "AGPL-3.0-or-later");

    const headManifest = await fetch(`${baseUrl}${SUITE_MANIFEST_PATH}`, { method: "HEAD" });
    assert.equal(headManifest.status, 200);

    const healthRes = await fetch(`${baseUrl}${HEALTH_PATH}`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.ok, true);
    assert.equal(health.app, "biblioteca");

    const postRes = await fetch(`${baseUrl}${SUITE_MANIFEST_PATH}`, { method: "POST" });
    assert.equal(postRes.status, 404);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("o servidor principal publica descoberta e saúde mesmo com o acervo indisponível", async () => {
  const { createApp } = await import("./test-fixtures/server.mjs");
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = await mkdtemp(join(tmpdir(), "lume-discovery-"));
  let app;
  try {
    app = await createApp({
      libraryRoot: join(dir, "acervo-indisponivel"), stateFile: join(dir, "state.json"),
      port: 0, quiet: true, publicUrl: "https://books.example.org",
    });
    const response = await fetch(app.url + SUITE_MANIFEST_PATH);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const manifest = await response.json();
    assert.equal(manifest.suite, "selfstream");
    assert.equal(manifest.links.web, "https://books.example.org");
    const health = await fetch(app.url + manifest.healthPath);
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { ok: true, app: manifest.app, version: manifest.version });
    assert.equal((await fetch(app.url + manifest.healthPath, { method: "HEAD" })).status, 200);
  } finally {
    await app?.close();
    await rm(dir, { recursive: true, force: true });
  }
});
