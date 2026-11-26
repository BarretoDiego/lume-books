import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  simulatorAsset,
  simulatorInfo,
  isolatedHeaders,
} from "./simulator.mjs";
import { createApp } from "./test-fixtures/server.mjs";
import { publicApi } from "./sync.mjs";
test("simulator serves only pinned assets with verified bytes and exposes no private data paths", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "simulator-assets-"));
  try {
    await mkdir(path.join(root, "data/simulator-runtime"), { recursive: true });
    const license = await readFile("third_party/reader-simulator/LICENSE");
    const file = path.join(
      root,
      "data/simulator-runtime/LICENSE-simulator.txt",
    );
    await writeFile(file, license);
    assert.equal(await simulatorAsset(root, "LICENSE-simulator.txt"), file);
    for (const input of [
      "../estado.json",
      "/etc/passwd",
      "manifest.json",
      "../../.env",
      "frames/unknown.png",
    ])
      assert.equal(await simulatorAsset(root, input), null);
    await writeFile(file, Buffer.alloc(license.length, 65));
    assert.equal(await simulatorAsset(root, "LICENSE-simulator.txt"), null);
    const info = await simulatorInfo(root);
    assert.equal(info.builds.length, 2);
    assert.ok(info.builds.every((b) => b.model === "X4 Pro" && !b.ready));
    assert.equal(info.physicalHardware, false);
  } finally {
    await rm(root, { recursive: true });
  }
});
test("simulator document has isolated headers for real WebAssembly threads while the library keeps its normal policy", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "simulator-headers-"));
  let app;
  try {
    await mkdir(path.join(root, "dist"), { recursive: true });
    await writeFile(
      path.join(root, "dist/index.html"),
      "<title>Simulator fixture</title>",
    );
    app = await createApp({
      appRoot: root,
      libraryRoot: root,
      stateFile: path.join(root, "state.json"),
      port: 0,
      quiet: true,
    });
    for (const p of ["/simulador/", "/simulador"]) {
      const r = await fetch(app.url + p);
      assert.equal(r.status, 200);
      for (const [k, v] of Object.entries(isolatedHeaders))
        assert.equal(r.headers.get(k), v);
    }
    const normal = await fetch(app.url + "/");
    assert.equal(normal.headers.get("Cross-Origin-Opener-Policy"), null);
    const info = await fetch(app.url + "/api/simulator");
    assert.equal(info.status, 200);
    assert.equal((await info.json()).builds.length, 2);
    assert.equal(publicApi("/api/simulator"), true);
    assert.equal(
      (await fetch(app.url + "/simulator-assets/private.json")).status,
      404,
    );
  } finally {
    await app?.close();
    await rm(root, { recursive: true });
  }
});
