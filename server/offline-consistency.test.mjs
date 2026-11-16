import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { StateStore, updateBookProgress } from "./state.mjs";
test("a status change preserves existing notes and repeated delivery is idempotent", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "library-cas-"));
  try {
    const store = new StateStore(path.join(dir, "state.json"));
    const first = await updateBookProgress(store, "v1-1", {
      status: "reading",
      notes: "Manter nota",
      expectedUpdatedAt: null,
      clientMutationId: "11111111-1111-4111-8111-111111111111",
    });
    const second = await updateBookProgress(store, "v1-1", {
      status: "read",
      expectedUpdatedAt: first.progress.updatedAt,
      clientMutationId: "22222222-2222-4222-8222-222222222222",
    });
    assert.equal(second.progress.notes, "Manter nota");
    const before = await store.read();
    await updateBookProgress(store, "v1-1", {
      status: "read",
      expectedUpdatedAt: first.progress.updatedAt,
      clientMutationId: "22222222-2222-4222-8222-222222222222",
    });
    assert.deepEqual(await store.read(), before);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
test("an older offline change cannot overwrite a newer change from another device", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "library-cas-"));
  try {
    const store = new StateStore(path.join(dir, "state.json"));
    await updateBookProgress(store, "v1-1", {
      status: "read",
      notes: "Outra alteração",
      expectedUpdatedAt: null,
    });
    await assert.rejects(
      updateBookProgress(store, "v1-1", {
        status: "reading",
        expectedUpdatedAt: null,
      }),
      (e) => e.status === 409 && e.current.status === "read",
    );
    assert.equal((await store.read()).books["v1-1"].notes, "Outra alteração");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("offline web progress cannot replace a newer native-device position", async () => {
  const { SyncStore } = await import("./sync.mjs");
  const dir = await mkdtemp(path.join(os.tmpdir(), "library-native-cas-"));
  try {
    const store = new SyncStore(path.join(dir, "sync.json"));
    const value = {
      document: "testdoc",
      progress: "/chapter/1",
      percentage: 0.1,
      device: "KOReader",
    };
    const first = await store.put(value);
    await store.put({ ...value, progress: "/chapter/6", percentage: 0.6 });
    await assert.rejects(
      store.put(
        { ...value, progress: "/chapter/4", percentage: 0.4 },
        { expectedTimestamp: first.timestamp },
      ),
      (error) => error.status === 409,
    );
    assert.equal((await store.get("testdoc")).percentage, 0.6);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
