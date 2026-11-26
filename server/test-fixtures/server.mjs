// Starts the Lume Books server for runtime tests. The Go binary is the
// default server process; BIBLIOTECA_TEST_RUNTIME=node keeps the legacy hub
// available for comparison and rollback checks.
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

import { createApp as createNodeApp } from "../index.mjs";
import { ReaderStore } from "../reader.mjs";
import { StateStore } from "../state.mjs";

export const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const testRuntime = process.env.BIBLIOTECA_TEST_RUNTIME || "go";

let built;
/** Builds server-go/cmd/lume-books once per test process. */
export function goBinary() {
  if (process.env.BIBLIOTECA_GO_BINARY) return process.env.BIBLIOTECA_GO_BINARY;
  if (!built) {
    built = path.join(mkdtempSync(path.join(tmpdir(), "lume-books-bin-")), "lume-books");
    execFileSync("go", ["build", "-o", built, "./cmd/lume-books"], {
      cwd: path.join(repositoryRoot, "server-go"), stdio: ["ignore", "inherit", "inherit"],
    });
  }
  return built;
}

/** Spawns the Go server with the createApp option names. */
export async function createGoApp({
  libraryRoot, appRoot = repositoryRoot, stateFile, readerStateFile, port = 0, quiet = true,
  enableSync = false, syncPort = 0, publicUrl, catalogFile, buildDir, env: extra = {},
} = {}) {
  const env = { ...process.env };
  for (const name of ["BIBLIOTECA_STATE_FILE", "BIBLIOTECA_READER_STATE_FILE", "BIBLIOTECA_APP_ROOT", "BIBLIOTECA_SYNC_ENABLED"]) delete env[name];
  Object.assign(env, {
    BIBLIOTECA_APP_ROOT: appRoot, PORT: String(port), BIBLIOTECA_SYNC_PORT: String(syncPort),
    BIBLIOTECA_KOSYNC_HOST: "127.0.0.1", BIBLIOTECA_SYNC_ENABLED: enableSync ? "1" : "0",
    BIBLIOTECA_READY_JSON: "1", BIBLIOTECA_QUIET: quiet ? "1" : "0",
  });
  const set = (name, value) => { if (value === undefined || value === null) delete env[name]; else env[name] = String(value); };
  if (libraryRoot !== undefined) set("BIBLIOTECA_LIBRARY_ROOT", libraryRoot);
  set("BIBLIOTECA_STATE_FILE", stateFile);
  set("BIBLIOTECA_READER_STATE_FILE", readerStateFile);
  if (publicUrl !== undefined) set("BIBLIOTECA_PUBLIC_URL", publicUrl);
  if (catalogFile !== undefined) set("BIBLIOTECA_CATALOG_FILE", catalogFile ? path.resolve(appRoot, catalogFile) : "");
  if (buildDir !== undefined) set("BIBLIOTECA_BUILD_DIR", buildDir);
  Object.assign(env, extra);
  const child = spawn(goBinary(), [], { cwd: appRoot, env, stdio: ["ignore", "pipe", "inherit"] });
  const exited = once(child, "exit");
  const lines = createInterface({ input: child.stdout });
  const ready = await Promise.race([
    once(lines, "line").then(([line]) => JSON.parse(line)),
    exited.then(([code]) => { throw new Error(`lume-books exited before starting (${code})`); }),
  ]);
  const trackingFile = stateFile || path.join(appRoot, "data/estado.json");
  const readerFile = readerStateFile || (stateFile ? stateFile + ".leitura.json" : path.join(appRoot, "data/leitura.json"));
  let closing;
  return {
    runtime: "go",
    pid: child.pid,
    url: ready.url,
    syncPort: enableSync ? ready.syncPort : undefined,
    store: new StateStore(trackingFile),
    readerStore: new ReaderStore(readerFile),
    close() {
      closing ||= (async () => {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
        await exited;
        lines.close();
      })();
      return closing;
    },
  };
}

/** createApp with the selected runtime. */
export async function createApp(options = {}) {
  if (testRuntime === "node") return createNodeApp(options);
  return createGoApp(options);
}
