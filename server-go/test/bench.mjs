// Benchmark of the Node hub against the Go server on the same synthetic
// installation: resident memory when idle and after load, and p50/p95
// latency for the catalog JSON, the OPDS feed and a ranged file request.
//
//   node server-go/test/bench.mjs [--books 300] [--requests 400] [--concurrency 8]
import { execFileSync, spawn } from "node:child_process";
import { readFileSync, rmSync, mkdtempSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

import { PasswordSessions } from "../../server/web-auth.mjs";
import { goBinary } from "../../server/test-fixtures/server.mjs";
import { copyFixture, freePort, webPassword, writeFixture } from "./fixture.mjs";

const argument = (name, fallback) => {
  const index = process.argv.indexOf("--" + name);
  return index > 0 ? Number(process.argv[index + 1]) : fallback;
};
const books = argument("books", 300), total = argument("requests", 400), concurrency = argument("concurrency", 8);
const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const rss = (pid) => Number(execFileSync("ps", ["-o", "rss=", "-p", String(pid)]).toString().trim()) / 1024;

function serverEnv(fixture, port, syncPort) {
  const env = { ...process.env, PORT: String(port), BIBLIOTECA_SYNC_PORT: String(syncPort), BIBLIOTECA_KOSYNC_HOST: "127.0.0.1",
    BIBLIOTECA_APP_ROOT: fixture.appRoot, BIBLIOTECA_LIBRARY_ROOT: fixture.libraryRoot, BIBLIOTECA_STATE_FILE: fixture.stateFile,
    BIBLIOTECA_READY_JSON: "1", BIBLIOTECA_QUIET: "1" };
  delete env.BIBLIOTECA_PUBLIC_URL;
  return env;
}

async function startNode(fixture) {
  const port = await freePort(), syncPort = await freePort();
  const code = `const { createApp } = await import(${JSON.stringify(path.join(repository, "server/index.mjs"))});
    const app = await createApp({ appRoot: ${JSON.stringify(fixture.appRoot)}, libraryRoot: ${JSON.stringify(fixture.libraryRoot)},
      stateFile: ${JSON.stringify(fixture.stateFile)}, port: ${port}, syncPort: ${syncPort}, enableSync: true, quiet: true });
    console.log(JSON.stringify({ url: app.url, syncPort: app.syncPort }));
    process.on("SIGTERM", () => app.close().then(() => process.exit(0)));`;
  return start(spawn(process.execPath, ["--input-type=module", "-e", code], { env: serverEnv(fixture, port, syncPort), stdio: ["ignore", "pipe", "inherit"] }));
}

async function startGo(fixture) {
  const port = await freePort(), syncPort = await freePort();
  return start(spawn(goBinary(), [], { cwd: fixture.appRoot, env: serverEnv(fixture, port, syncPort), stdio: ["ignore", "pipe", "inherit"] }));
}

async function start(child) {
  const [line] = await new Promise((resolve, reject) => {
    createInterface({ input: child.stdout }).once("line", (value) => resolve([value]));
    child.once("exit", (status) => reject(new Error("server exited " + status)));
  });
  return { child, ...JSON.parse(line) };
}

const agent = new http.Agent({ keepAlive: true, maxSockets: concurrency });
function get(url, headers) {
  return new Promise((resolve, reject) => {
    const began = process.hrtime.bigint();
    http.get(url, { agent, headers }, (res) => {
      res.resume();
      res.on("end", () => {
        if (res.statusCode >= 300) reject(new Error(`${url} answered ${res.statusCode}`));
        else resolve(Number(process.hrtime.bigint() - began) / 1e6);
      });
    }).on("error", reject);
  });
}

async function load(url, headers) {
  for (let i = 0; i < 20; i++) await get(url, headers);
  const times = [];
  let next = 0;
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (next < total) { next++; times.push(await get(url, headers)); }
  }));
  times.sort((a, b) => a - b);
  const at = (q) => times[Math.min(times.length - 1, Math.floor(q * times.length))];
  return { p50: at(0.5), p95: at(0.95) };
}

async function measure(name, server, cookie) {
  await sleep(1500);
  const idle = rss(server.child.pid);
  const cases = {
    "GET /api/catalog": [server.url + "/api/catalog", { Cookie: cookie }],
    "GET /opds/epub": [server.url + "/opds/epub", {}],
    "GET /api/files (Range 64 KiB)": [server.url + "/api/files/v1-1", { Range: "bytes=0-65535" }],
  };
  const latency = {};
  for (const [label, [url, headers]] of Object.entries(cases)) latency[label] = await load(url, headers);
  const loaded = rss(server.child.pid);
  server.child.kill("SIGTERM");
  await new Promise((resolve) => server.child.once("exit", resolve));
  return { name, idle, loaded, latency };
}

const dir = mkdtempSync(path.join(tmpdir(), "lume-bench-"));
try {
  process.stderr.write(`Preparing ${books} books…\n`);
  await writeFixture(path.join(dir, "base"), { books });
  const nodeFixture = await copyFixture(path.join(dir, "base"), path.join(dir, "node"));
  const goFixture = await copyFixture(path.join(dir, "base"), path.join(dir, "go"));
  const config = JSON.parse(readFileSync(nodeFixture.stateFile + ".sync-config.json", "utf8"));
  const cookie = "biblioteca_session=" + await new PasswordSessions(config.webAccess).login(webPassword);
  goBinary();
  const results = [await measure("Node", await startNode(nodeFixture), cookie), await measure("Go", await startGo(goFixture), cookie)];
  const fmt = (value) => value.toFixed(1);
  console.log(`Synthetic library: ${books} books, ${total} requests per route, concurrency ${concurrency}, ${process.platform}/${process.arch}, Node ${process.version}.\n`);
  console.log("| Server | RSS idle (MiB) | RSS after load (MiB) | " + Object.keys(results[0].latency).map((k) => `${k} p50 / p95 (ms)`).join(" | ") + " |");
  console.log("|---|---|---|" + Object.keys(results[0].latency).map(() => "---").join("|") + "|");
  for (const result of results)
    console.log(`| ${result.name} | ${fmt(result.idle)} | ${fmt(result.loaded)} | ` +
      Object.values(result.latency).map(({ p50, p95 }) => `${fmt(p50)} / ${fmt(p95)}`).join(" | ") + " |");
} finally {
  agent.destroy();
  rmSync(dir, { recursive: true, force: true });
}
