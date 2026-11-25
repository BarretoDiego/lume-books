import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { startSyncServer, SyncStore } from "./sync.mjs";

async function setup(t, options = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "kosync-contract-"));
  const config = { username: "fixture-reader", password: randomBytes(18).toString("hex") };
  const store = new SyncStore(path.join(root, "positions.json"));
  let app;
  t.after(async () => {
    await app?.close();
    await rm(root, { recursive: true, force: true });
  });
  app = await startSyncServer({ store, config, port: 0, host: "127.0.0.1", ...options });
  const base = `http://127.0.0.1:${app.port}`;
  const headers = {
    "x-auth-user": config.username,
    "x-auth-key": createHash("md5").update(config.password).digest("hex"),
    "content-type": "application/json",
  };
  return { base, headers, store, put: (payload) => fetch(base + "/syncs/progress", {
    method: "PUT", headers, body: JSON.stringify(payload),
  }) };
}

const position = {
  document: "ba7816bf8f01cfea414140de5dae2223",
  progress: "/body/DocFragment[1]/body/p[2].0",
  percentage: 0,
  device: "KOReader",
  device_id: "fixture-reader-one",
};

test("KOSync oferece healthcheck público e recusa cadastro", async (t) => {
  const { base } = await setup(t);
  const health = await fetch(base + "/healthcheck");
  assert.equal(health.status, 200);
  assert.equal(health.headers.get("content-type"), "application/vnd.koreader.v1+json");
  assert.equal(health.headers.get("cache-control"), "no-store");
  assert.deepEqual(await health.json(), { state: "OK" });
  const signup = await fetch(base + "/users/create", { method: "POST" });
  assert.equal(signup.status, 403);
  assert.equal((await signup.json()).code, 2005);
});

test("KOSync devolve o documento solicitado pelo leitor mesmo ao armazenar um alias canônico", async (t) => {
  const canonical = "91deb78a02dc607b14a076dc71f33c44";
  const { base, headers, put, store } = await setup(t, {
    resolveDocument: async (id) => id === position.document ? canonical : id,
  });
  const saved = await put(position);
  assert.equal(saved.status, 200);
  const ack = await saved.json();
  assert.equal(ack.document, canonical);
  const response = await fetch(base + "/api/syncs/progress/" + position.document, { headers });
  assert.equal(response.status, 200);
  const progress = await response.json();
  assert.equal(progress.document, position.document);
  assert.equal(progress.timestamp, ack.timestamp);
  assert.equal(progress.percentage, 0);
  assert.equal(progress.device_id, position.device_id);
  assert.equal((await store.get(canonical)).progress, position.progress);
  assert.equal(await store.get(position.document), null);
  assert.deepEqual(await fetch(base + "/syncs/progress/unknown", { headers }).then((r) => r.json()), {});
});

test("KOSync rejeita estruturas e limites inválidos sem substituir a posição persistida", async (t) => {
  const { base, headers, put, store } = await setup(t);
  assert.equal((await put(position)).status, 200);
  const saved = await store.get(position.document);
  for (const patch of [
    { locator: { spineIndex: 1.5, charOffset: 0 } },
    { progress: "x".repeat(4097) },
    { device_id: "x".repeat(129) },
    { percentage: -0.01 },
  ]) {
    const response = await put({ ...position, ...patch });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).code, 2003);
  }
  const large = await fetch(base + "/syncs/progress", {
    method: "PUT", headers, body: JSON.stringify({ ...position, unused: "x".repeat(16_384) }),
  });
  assert.equal(large.status, 413);
  assert.deepEqual(await store.get(position.document), saved);
});

test("KOSync rejeita documento numérico no PUT", async (t) => {
  const { put, store } = await setup(t);
  const response = await put({ ...position, document: 123 });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).code, 2003);
  assert.equal(await store.get("123"), null);
});

test("KOSync limita novas tentativas após vinte falhas de autenticação", async (t) => {
  const { base, headers } = await setup(t);
  for (let i = 0; i < 20; i++) {
    const denied = await fetch(base + "/users/auth", { headers: { ...headers, "x-auth-key": "fixture-invalid-key" } });
    assert.equal(denied.status, 401);
    assert.equal((await denied.json()).code, 2001);
  }
  const throttled = await fetch(base + "/users/auth", { headers });
  assert.equal(throttled.status, 429);
});
