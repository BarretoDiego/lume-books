// Parity harness: starts the Node hub and the Go server against copies of
// the same fixture and compares status, the headers that matter and the
// body of every route on both listeners (private application and public
// KOSync/portal), then the state files each one wrote.
//
//   node --test server-go/test/hub-parity.mjs
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { createApp as createNodeApp } from "../../server/index.mjs";
import { documentDigests } from "../../server/sync.mjs";
import { PasswordSessions } from "../../server/web-auth.mjs";
import { createGoApp } from "../../server/test-fixtures/server.mjs";
import { account, copyFixture, freePort, webPassword, writeFixture } from "./fixture.mjs";

const md5 = (value) => createHash("md5").update(value).digest("hex");
const sha = (value) => createHash("sha256").update(value).digest("hex");
const isoDate = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;
const volatileNumbers = new Set(["timestamp", "sharedTimestamp"]);

// Differences accepted on purpose. Each entry states what Go must return.
const knownDifferences = {
  // net/http rejects a request target with an invalid percent-escape before
  // any handler runs; the hub answered 500 "URI malformed". Both refuse it.
  "static malformed escape": (go) => go.status === 400,
};

// Statuses the Node hub must produce, so the comparison cannot pass when
// both sides fail the same way.
const expectedStatus = {
  "suite manifest": 200, "portal suite manifest": 200, "catalog authenticated": 200, "file range": 206, "file unsatisfiable range": 416, "file invalid range": 416,
  "pdf inline": 200, "audio book index": 200, "reader position": 200, "reader shared position": 200,
  "reader shared position conflict": 409, "book patch": 200, "book patch conflict": 409, "backup restore": 200,
  "native progress put": 200, "native auth rejected": 401, "portal catalog anonymous": 200, "portal write anonymous": 403,
  "portal write basic": 200, "portal admin basic": 303, "book patch anonymous": 401, "foreign host": 403,
  "static traversal": 403, "static SPA route": 200, "xteink profile": 200, "xteink profile conflict": 409,
  "audio approve": 200, "audio prepare unapproved": 409, "session login": 200, "portal file range": 206,
};

const compared = ["content-type", "cache-control", "content-range", "accept-ranges", "content-disposition",
  "x-content-type-options", "x-frame-options", "referrer-policy", "cross-origin-opener-policy",
  "cross-origin-embedder-policy", "cross-origin-resource-policy", "www-authenticate", "location"];

/** Replaces values that legitimately differ between two runs. */
export function normalize(value, key = "") {
  if (Array.isArray(value)) return value.map((item) => normalize(item));
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, normalize(v, k)]));
  if (typeof value === "string" && isoDate.test(value)) return "<date>";
  if (typeof value === "string") return volatileText(value);
  if (typeof value === "number" && volatileNumbers.has(key)) return "<timestamp>";
  if (key === "password" && typeof value === "string") return value;
  return value;
}

/** Ports and copy mtimes differ between the two installations. */
function volatileText(text) {
  return text.replace(/((?:127\.0\.0\.1|\d+\.\d+\.\d+\.\d+)):\d{2,5}/g, "$1:<port>")
    .replace(/(\/api\/covers\/[^?"]+\?v=)\d+-/g, "$1<mtime>-");
}

function cookieShape(value) {
  if (!value) return null;
  const [pair, ...attributes] = value.split(";").map((part) => part.trim());
  const [name, token] = pair.split("=");
  return { name, empty: token === "", attributes: attributes.map((a) => a.toLowerCase()).sort() };
}

async function snapshot(response, method) {
  const headers = Object.fromEntries(compared.map((name) => [name, response.headers.get(name)]));
  const vary = response.headers.get("vary");
  headers.vary = vary ? [...new Set(vary.split(",").map((v) => v.trim().toLowerCase()))].sort().join(", ") : null;
  headers.cookie = cookieShape(response.headers.get("set-cookie"));
  const raw = Buffer.from(await response.arrayBuffer());
  const type = response.headers.get("content-type") || "";
  let body;
  if (method === "HEAD") body = raw.length;
  else if (/json/.test(type) && raw.length) {
    try { body = normalize(JSON.parse(raw.toString("utf8"))); } catch { body = { invalidJSON: raw.toString("utf8") }; }
  } else if (/xml/.test(type)) body = volatileText(raw.toString("utf8"));
  else {
    body = { bytes: raw.length, sha256: sha(raw) };
    if ((response.status === 200 || response.status === 206) && raw.length) headers["content-length"] = response.headers.get("content-length");
  }
  return { status: response.status, headers, body };
}

function requests({ cookie, basic, native, document, filename }) {
  const json = { "content-type": "application/json" };
  const auth = { Cookie: cookie };
  const authJSON = { ...auth, ...json };
  const list = [];
  const app = (name, path, options = {}) => list.push({ name, listener: "app", path, ...options });
  const sync = (name, path, options = {}) => list.push({ name, listener: "sync", path, ...options });

  app("health", "/healthz");
  app("health HEAD", "/healthz", { method: "HEAD" });
  app("suite manifest", "/.well-known/suite-service.json");
  app("access anonymous", "/api/access");
  app("access authenticated", "/api/access", { headers: auth });
  app("foreign host", "/api/catalog", { host: "evil.example" });
  app("foreign origin", "/api/catalog", { headers: { Origin: "https://evil.example" } });
  app("catalog anonymous", "/api/catalog");
  app("catalog authenticated", "/api/catalog", { headers: auth });
  app("catalog HEAD", "/api/catalog", { method: "HEAD", headers: auth });
  app("file", "/api/files/v1-1?index=0", { headers: auth });
  app("file HEAD", "/api/files/v1-1", { method: "HEAD", headers: auth });
  app("file range", "/api/files/v1-1?index=0", { headers: { ...auth, Range: "bytes=0-99" } });
  app("file suffix range", "/api/files/v1-1", { headers: { ...auth, Range: "bytes=-50" } });
  app("file open range", "/api/files/v1-1", { headers: { ...auth, Range: "bytes=100-" } });
  app("file clamped range", "/api/files/v1-1", { headers: { ...auth, Range: "bytes=10-99999999" } });
  app("file invalid range", "/api/files/v1-1", { headers: { ...auth, Range: "bytes=abc" } });
  app("file unsatisfiable range", "/api/files/v1-1", { headers: { ...auth, Range: "bytes=99999999-" } });
  app("file multi range", "/api/files/v1-1", { headers: { ...auth, Range: "bytes=0-1,5-6" } });
  app("pdf inline", "/api/files/v1-2?index=1&inline=1");
  app("pdf attachment", "/api/files/v1-2?index=1");
  app("file anonymous", "/api/files/v1-3");
  app("file unknown book", "/api/files/v9-9");
  app("file bad index", "/api/files/v1-1?index=7");
  app("file fractional index", "/api/files/v1-1?index=0.5");
  app("file encoded id", "/api/files/v1%2D1");
  app("file traversal id", "/api/files/..%2F..%2Fetc%2Fpasswd");
  app("cover local", "/api/covers/v1-1");
  app("cover missing", "/api/covers/v1-4");
  app("cover unknown", "/api/covers/v9-1");
  app("public cover", "/covers/v1-1.jpg");
  app("public cover missing", "/covers/zzz.jpg");
  app("technical package", "/api/offline/technical/all.zip");
  app("technical package range", "/api/offline/technical/all.zip", { headers: { Range: "bytes=0-9" } });
  app("technical package missing", "/api/offline/technical/epub.zip");
  app("opds", "/opds");
  app("opds epub search", "/opds/epub?q=obra&lang=pt-BR&section=1&page=1");
  app("opds page 2", "/opds/epub?page=2");
  app("opensearch", "/opds/search.xml");
  app("simulator info", "/api/simulator");
  app("simulator asset missing", "/simulator-assets/private.json");
  app("simulator page", "/simulador/");
  app("xteink info", "/api/xteink/info");
  app("xteink state", "/api/xteink", { headers: auth });
  app("xteink firmware not ready", "/api/xteink/firmware/crossink");
  app("xteink profile invalid", "/api/xteink/profile", { method: "PATCH", headers: authJSON, body: { model: "x4" } });
  app("xteink profile", "/api/xteink/profile", { method: "PATCH", headers: authJSON, body: { model: "x4pro", variant: "international", installed: "stock", version: "1.0", address: "192.168.4.1:80", received: true, expectedUpdatedAt: null } });
  app("xteink profile conflict", "/api/xteink/profile", { method: "PATCH", headers: authJSON, body: { model: "x4pro", variant: "international", installed: "stock", version: "1.0", address: "", received: true, expectedUpdatedAt: null } });
  app("xteink profile public address", "/api/xteink/profile", { method: "PATCH", headers: authJSON, body: { model: "x4pro", variant: "unknown", installed: "unknown", version: "", address: "8.8.8.8", received: false } });
  app("xteink job invalid", "/api/xteink/jobs", { method: "POST", headers: authJSON, body: { kind: "other" } });
  app("xteink job bad selection", "/api/xteink/jobs", { method: "POST", headers: authJSON, body: { kind: "bundle", bookIds: ["x"] } });
  app("xteink job no epub", "/api/xteink/jobs", { method: "POST", headers: authJSON, body: { kind: "bundle", bookIds: ["hq-1"] } });
  app("xteink pdf invalid", "/api/xteink/jobs", { method: "POST", headers: authJSON, body: { kind: "pdf", layout: "fit", page: 0 } });
  app("xteink pdf not pdf", "/api/xteink/jobs", { method: "POST", headers: authJSON, body: { kind: "pdf", layout: "fit", page: 1, bookId: "v1-1", fileIndex: 0 } });
  app("xteink job output unknown", "/api/xteink/jobs/00000000-0000-0000-0000-000000000000/file", { headers: auth });
  app("xteink job remove unknown", "/api/xteink/jobs/00000000-0000-0000-0000-000000000000", { method: "DELETE", headers: auth });
  app("xteink job cancel", "/api/xteink/jobs/00000000-0000-0000-0000-000000000000/cancel", { method: "POST", headers: auth });
  app("audio samples anonymous", "/api/audio/samples");
  app("audio samples", "/api/audio/samples", { headers: auth });
  app("audio sample wav", "/api/audio/samples/kokoro-dora.wav", { headers: { Range: "bytes=0-15" } });
  app("audio approve invalid", "/api/audio/voices/kokoro-dora", { method: "POST", headers: authJSON, body: { approved: "yes" } });
  app("audio approve", "/api/audio/voices/kokoro-dora", { method: "POST", headers: authJSON, body: { approved: true } });
  app("audio book index", "/api/audio/books/v1-1", { headers: auth });
  app("audio book cached index", "/api/audio/books/v1-1?voice=qwen-narrativa", { headers: auth });
  app("audio book anonymous", "/api/audio/books/v1-1");
  app("audio book unknown voice", "/api/audio/books/v1-1?voice=other", { headers: auth });
  app("audio book pdf", "/api/audio/books/v1-2?index=1", { headers: auth });
  app("audio prepare unapproved", "/api/audio/books/v1-1?voice=qwen-narrativa", { method: "POST", headers: authJSON, body: { start: 0 } });
  app("audio prepare foreign language", "/api/audio/books/v1-5", { method: "POST", headers: authJSON, body: { start: 0 } });
  app("audio prepare bad start", "/api/audio/books/v1-1", { method: "POST", headers: authJSON, body: { start: 99999 } });
  app("audio align nothing ready", "/api/audio/books/v1-1", { method: "POST", headers: authJSON, body: { action: "align" } });
  app("audio body too large", "/api/audio/books/v1-1", { method: "POST", headers: authJSON, body: { start: 0, pad: "x".repeat(2000) } });
  app("audio stream missing", "/api/audio/stream/" + "a".repeat(64) + "/kokoro-dora/1.m4a");
  app("sync config", "/api/sync/config", { headers: auth });
  app("sync config anonymous", "/api/sync/config");
  app("sync book", "/api/sync/books/v1-1", { headers: auth });
  app("sync book anonymous", "/api/sync/books/v1-1");
  app("sync book post", "/api/sync/books/v1-1", { method: "POST", headers: authJSON, body: { spineIndex: 2, charOffset: 42, percentage: 0.25 } });
  app("sync book post audio", "/api/sync/books/v1-1", { method: "POST", headers: authJSON, body: { spineIndex: 1, percentage: 0.3, medium: "audio" } });
  app("sync book post invalid", "/api/sync/books/v1-1", { method: "POST", headers: authJSON, body: { spineIndex: 1.5, percentage: 0.3 } });
  app("sync book post bad locator", "/api/sync/books/v1-1", { method: "POST", headers: authJSON, body: { spineIndex: 1, charOffset: -1, percentage: 0.3 } });
  app("sync book post invalid JSON", "/api/sync/books/v1-1", { method: "POST", headers: authJSON, raw: "{" });
  app("sync book post anonymous", "/api/sync/books/v1-1", { method: "POST", headers: json, body: { spineIndex: 1, percentage: 0.3 } });
  app("sync book missing", "/api/sync/books/hq-1", { headers: auth });
  app("sync backup", "/api/sync/backup", { headers: auth });
  app("reader book", "/api/reader/books/v1-1", { headers: auth });
  app("reader book anonymous", "/api/reader/books/v1-1");
  app("reader book not epub", "/api/reader/books/v1-2?index=1", { headers: auth });
  app("reader stale file key", "/api/reader/books/v1-1?fileKey=" + "b".repeat(64), { method: "PATCH", headers: authJSON, body: { type: "position" } });
  const key = "a".repeat(64);
  const position = { cfi: "epubcfi(/6/4!/4/2)", href: "Text/c 1.xhtml", chapter: "Capítulo", percentage: 0.5, spineIndex: 1, charOffset: 10 };
  app("reader position", `/api/reader/books/v1-1?fileKey=${key}`, { method: "PATCH", headers: authJSON, body: { type: "position", value: position, clientMutationId: "mutation-0000000001" } });
  app("reader position repeated", `/api/reader/books/v1-1?fileKey=${key}`, { method: "PATCH", headers: authJSON, body: { type: "position", value: position, clientMutationId: "mutation-0000000001" } });
  app("reader position stale revision", `/api/reader/books/v1-1?fileKey=${key}`, { method: "PATCH", headers: authJSON, body: { type: "position", value: position, expectedUpdatedAt: "2020-01-01T00:00:00.000Z" } });
  app("reader shared position conflict", `/api/reader/books/v1-1?fileKey=${key}`, { method: "PATCH", headers: authJSON, body: { type: "position", value: position, share: true, expectedSharedTimestamp: 1 } });
  app("reader shared position", `/api/reader/books/v1-1?fileKey=${key}`, { method: "PATCH", headers: authJSON, body: { type: "position", value: { ...position, spineIndex: 2 }, share: true, clientMutationId: "mutation-0000000002" } });
  app("reader invalid position", `/api/reader/books/v1-1?fileKey=${key}`, { method: "PATCH", headers: authJSON, body: { type: "position", value: { ...position, cfi: "nope" } } });
  app("reader invalid percentage", `/api/reader/books/v1-1?fileKey=${key}`, { method: "PATCH", headers: authJSON, body: { type: "position", value: { ...position, percentage: 2 } } });
  app("reader annotation", `/api/reader/books/v1-1?fileKey=${key}`, { method: "PATCH", headers: authJSON, body: { type: "upsert", value: { id: "note-0001", type: "highlight", cfi: "epubcfi(/6/2!/4)", label: "Trecho", text: "texto", note: "", color: "green" } } });
  app("reader annotation invalid color", `/api/reader/books/v1-1?fileKey=${key}`, { method: "PATCH", headers: authJSON, body: { type: "upsert", value: { id: "note-0002", type: "bookmark", cfi: "epubcfi(/6/2!/4)", label: "x", color: "red" } } });
  app("reader annotation remove", `/api/reader/books/v1-1?fileKey=${key}`, { method: "PATCH", headers: authJSON, body: { type: "remove", id: "note-0001" } });
  app("reader unknown action", `/api/reader/books/v1-1?fileKey=${key}`, { method: "PATCH", headers: authJSON, body: { type: "other" } });
  app("reader book after edits", "/api/reader/books/v1-1", { headers: auth });
  app("reader settings", "/api/reader/settings", { method: "PATCH", headers: authJSON, body: { theme: "night", fontSize: 24, clientMutationId: "settings-000000001" } });
  app("reader settings invalid", "/api/reader/settings", { method: "PATCH", headers: authJSON, body: { fontSize: 99 } });
  app("reader settings unknown", "/api/reader/settings", { method: "PATCH", headers: authJSON, body: { zoom: 1 } });
  app("reader settings color", "/api/reader/settings", { method: "PATCH", headers: authJSON, body: { customText: "#12345g" } });
  app("reader settings conflict", "/api/reader/settings", { method: "PATCH", headers: authJSON, body: { theme: "paper", expectedUpdatedAt: "2000-01-01T00:00:00.000Z" } });
  app("reader settings bad mutation", "/api/reader/settings", { method: "PATCH", headers: authJSON, body: { theme: "paper", clientMutationId: "x" } });
  app("reader backup", "/api/reader/backup", { headers: auth });
  app("reader restore invalid", "/api/reader/backup", { method: "PUT", headers: authJSON, body: { version: 1 } });
  app("reader restore", "/api/reader/backup", { method: "PUT", headers: authJSON, body: { version: 1, source: "biblioteca-reader", settings: { theme: "sepia" }, books: { [`v1-1:${key}`]: { position, annotations: [] } } } });
  app("reader restore unknown book", "/api/reader/backup", { method: "PUT", headers: authJSON, body: { version: 1, source: "biblioteca-reader", settings: {}, books: { [`v9-1:${key}`]: { annotations: [] } } } });
  app("book patch", "/api/books/v1-1", { method: "PATCH", headers: authJSON, body: { status: "reading", notes: "lendo", clientMutationId: "book-mutation-00001" } });
  app("book patch repeated", "/api/books/v1-1", { method: "PATCH", headers: authJSON, body: { status: "read", clientMutationId: "book-mutation-00001" } });
  app("book patch conflict", "/api/books/v1-3", { method: "PATCH", headers: authJSON, body: { status: "read", expectedUpdatedAt: null } });
  app("book patch invalid status", "/api/books/v1-3", { method: "PATCH", headers: authJSON, body: { status: "lost" } });
  app("book patch long notes", "/api/books/v1-3", { method: "PATCH", headers: authJSON, body: { notes: "x".repeat(5001) } });
  app("book patch not object", "/api/books/v1-3", { method: "PATCH", headers: authJSON, body: [1] });
  app("book patch unknown", "/api/books/v9-9", { method: "PATCH", headers: authJSON, body: {} });
  app("book patch anonymous", "/api/books/v1-3", { method: "PATCH", headers: json, body: {} });
  app("backup", "/api/backup", { headers: auth });
  app("backup restore invalid", "/api/backup", { method: "PUT", headers: authJSON, body: { version: 2 } });
  app("backup restore unknown", "/api/backup", { method: "PUT", headers: authJSON, body: { version: 1, books: { "v9-9": { status: null, notes: "" } } } });
  app("backup restore", "/api/backup", { method: "PUT", headers: authJSON, body: { version: 1, books: { "v1-3": { status: "read", notes: "restaurado" } } } });
  app("catalog after edits", "/api/catalog", { headers: auth });
  app("session wrong password", "/api/session", { method: "POST", headers: json, body: { password: "wrong-password" } });
  app("session login", "/api/session", { method: "POST", headers: json, body: { password: webPassword } });
  app("session logout", "/api/session", { method: "DELETE" });
  app("session GET", "/api/session");
  app("unknown api", "/api/nope", { headers: auth });
  app("unknown api write", "/api/nope", { method: "POST", headers: auth });
  app("static index", "/");
  app("static index file", "/index.html");
  app("static asset", "/assets/app.js");
  app("static asset range", "/assets/app.js", { headers: { Range: "bytes=5-20" } });
  app("static service worker", "/sw.js");
  app("static manifest", "/manifest.webmanifest");
  app("static SPA route", "/livros/v1-1");
  app("static dotfile", "/.hidden");
  app("static missing asset", "/assets/missing.png");
  app("static traversal", "/..%2f..%2fpackage.json");
  app("static dot segments", "/assets/../index.html");
  app("static encoded dot segments", "/%2e%2e/package.json");
  app("static malformed escape", "/%zz.js");
  app("static HEAD", "/assets/app.js", { method: "HEAD" });
  app("static POST", "/", { method: "POST", headers: auth });

  sync("native health", "/healthcheck");
  sync("native health api prefix", "/api/healthcheck");
  sync("native register disabled", "/users/create", { method: "POST" });
  sync("native auth", "/users/auth", { headers: native });
  sync("native auth rejected", "/users/auth", { headers: { ...native, "x-auth-key": "bad" } });
  sync("native progress empty", `/syncs/progress/${filename}`, { headers: native });
  sync("native progress put", "/syncs/progress", { method: "PUT", headers: { ...native, ...json }, body: { document: filename, progress: "/body/DocFragment[3]/body", percentage: 0.4, device: "KOReader", device_id: "fixture" } });
  sync("native progress put invalid", "/syncs/progress", { method: "PUT", headers: { ...native, ...json }, body: { document: filename, progress: "", percentage: 0.4, device: "KOReader" } });
  sync("native progress get", `/syncs/progress/${filename}`, { headers: native });
  sync("native progress by content", `/syncs/progress/${document}`, { headers: native });
  sync("native not found", "/syncs/other", { headers: native });
  sync("portal catalog anonymous", "/api/catalog");
  sync("portal catalog basic", "/api/catalog", { headers: { Authorization: basic } });
  sync("portal catalog cookie", "/api/catalog", { headers: auth });
  sync("portal reader anonymous", "/api/reader/books/v1-1");
  sync("portal audio anonymous", "/api/audio/books/v1-1");
  sync("portal sync anonymous", "/api/sync/books/v1-1");
  sync("portal sync config anonymous", "/api/sync/config");
  sync("portal sync config", "/api/sync/config", { headers: { Authorization: basic } });
  sync("portal write anonymous", "/api/books/v1-1", { method: "PATCH", headers: json, body: { status: "read" } });
  sync("portal write basic", "/api/books/v1-4", { method: "PATCH", headers: { Authorization: basic, ...json }, body: { notes: "via portal" } });
  sync("portal foreign origin", "/api/catalog", { headers: { Origin: "https://evil.example" } });
  sync("portal admin anonymous", "/admin");
  sync("portal admin basic", "/admin", { headers: { Authorization: basic } });
  sync("portal access", "/api/access");
  sync("portal access cookie", "/api/access", { headers: auth });
  sync("portal file range", "/api/files/v1-1", { headers: { Range: "bytes=0-31" } });
  sync("portal file", "/api/files/v1-2?index=1&inline=1");
  sync("portal opds", "/opds/epub");
  sync("portal static", "/");
  sync("portal suite manifest", "/.well-known/suite-service.json");
  sync("portal session login", "/api/session", { method: "POST", headers: json, body: { password: webPassword } });
  sync("portal session wrong", "/api/session", { method: "POST", headers: json, body: { password: "nope-nope" } });
  return list;
}

function deepDiff(a, b, at = "$") {
  if (JSON.stringify(a) === JSON.stringify(b)) return [];
  if (a && b && typeof a === "object" && typeof b === "object" && Array.isArray(a) === Array.isArray(b)) {
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])];
    return keys.flatMap((key) => deepDiff(a[key], b[key], `${at}.${key}`));
  }
  if (typeof a === "string" && typeof b === "string") {
    let i = 0;
    while (i < a.length && a[i] === b[i]) i++;
    return [`  ${at} differs at ${i}: node=${JSON.stringify(a.slice(Math.max(0, i - 60), i + 100))} go=${JSON.stringify(b.slice(Math.max(0, i - 60), i + 100))}`];
  }
  const show = (value) => { const text = JSON.stringify(value); return text && text.length > 160 ? text.slice(0, 160) + "…" : text; };
  return [`  ${at}: node=${show(a)} go=${show(b)}`];
}

/** A minimal fetch over node:http that keeps every header, Host included. */
function send(target, method, headers, body) {
  return new Promise((resolve, reject) => {
    const req = http.request(target, { method, headers, agent: false }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        const data = Buffer.concat(chunks);
        const get = (name) => {
          const value = res.headers[name.toLowerCase()];
          return value === undefined ? null : Array.isArray(value) ? value.join(", ") : value;
        };
        resolve({ status: res.statusCode, headers: { get }, arrayBuffer: async () => data });
      });
      res.on("error", reject);
    });
    req.on("error", reject);
    req.end(body);
  });
}

async function run(server, list) {
  const results = [];
  for (const request of list) {
    const base = request.listener === "app" ? server.url : `http://127.0.0.1:${server.syncPort}`;
    const headers = { ...(request.headers || {}) };
    if (request.host) headers.Host = request.host;
    const response = await send(base + request.path, request.method || "GET", headers,
      request.raw ?? (request.body === undefined ? undefined : JSON.stringify(request.body)));
    results.push(await snapshot(response, request.method || "GET"));
  }
  return results;
}

const stateFiles = (stateFile) => ({
  tracking: stateFile, progress: stateFile + ".sync.json", reader: stateFile + ".leitura.json",
  quality: stateFile + ".audio-quality.json", xteink: stateFile + ".xteink.json",
});

function readState(file) {
  try { return normalize(JSON.parse(readFileSync(file, "utf8"))); } catch (error) { return error.code; }
}

test("Go answers every hub route like the Node hub on both listeners", { timeout: 180_000 }, async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "lume-parity-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const base = await writeFixture(path.join(dir, "base"));
  const nodeFixture = await copyFixture(path.join(dir, "base"), path.join(dir, "node"));
  const goFixture = await copyFixture(path.join(dir, "base"), path.join(dir, "go"));
  const config = JSON.parse(readFileSync(base.stateFile + ".sync-config.json", "utf8"));
  const cookie = "biblioteca_session=" + await new PasswordSessions(config.webAccess).login(webPassword);
  const digests = await documentDigests(path.join(base.libraryRoot, "livros", "Obra 1.epub"));
  const context = {
    cookie, basic: "Basic " + Buffer.from(account.username + ":" + account.password).toString("base64"),
    native: { "x-auth-user": account.username, "x-auth-key": md5(account.password) },
    document: digests.content, filename: digests.filename,
  };
  const list = requests(context);
  const options = (fixture) => ({ ...fixture, quiet: true, enableSync: true, catalogFile: undefined, buildDir: "dist" });

  const node = await createNodeApp({ ...options(nodeFixture), port: await freePort(), syncPort: await freePort(), syncImplementation: "node" });
  let nodeResults;
  try { nodeResults = await run(node, list); } finally { await node.close(); }
  const go = await createGoApp({ ...options(goFixture), port: await freePort(), syncPort: await freePort() });
  let goResults;
  try { goResults = await run(go, list); } finally { await go.close(); }

  const differences = [];
  list.forEach((request, i) => {
    if (expectedStatus[request.name] !== undefined)
      assert.equal(nodeResults[i].status, expectedStatus[request.name], `hub status for ${request.name}`);
    if (request.name === "suite manifest" || request.name === "portal suite manifest") {
      assert.equal(goResults[i].body.suite, "selfstream", request.name);
    }
    if (knownDifferences[request.name]) {
      assert.ok(knownDifferences[request.name](goResults[i]), `known difference for ${request.name}`);
      return;
    }
    try {
      assert.deepEqual(goResults[i], nodeResults[i]);
    } catch {
      differences.push({ request: `${request.listener} ${request.method || "GET"} ${request.path} (${request.name})`, node: nodeResults[i], go: goResults[i] });
    }
  });
  const nodeState = stateFiles(nodeFixture.stateFile), goState = stateFiles(goFixture.stateFile);
  for (const name of Object.keys(nodeState)) {
    const expected = readState(nodeState[name]), actual = readState(goState[name]);
    try { assert.deepEqual(actual, expected); } catch { differences.push({ request: `state file ${name}`, node: expected, go: actual }); }
  }
  const audioIndex = (fixture) => readState(path.join(path.dirname(fixture.stateFile), "audio", "books", "a".repeat(64), "index.json"));
  try { assert.deepEqual(audioIndex(goFixture), audioIndex(nodeFixture)); } catch { differences.push({ request: "audio index.json", node: audioIndex(nodeFixture), go: audioIndex(goFixture) }); }

  const statuses = {};
  for (const result of nodeResults) statuses[result.status] = (statuses[result.status] || 0) + 1;
  t.diagnostic(`hub statuses: ${JSON.stringify(statuses)}`);
  t.diagnostic(`compared ${list.length} requests and ${Object.keys(nodeState).length + 1} state files`);
  if (differences.length) {
    for (const difference of differences) t.diagnostic(difference.request + "\n" + deepDiff(difference.node, difference.go).slice(0, 12).join("\n"));
    assert.fail(`${differences.length} parity differences:\n${differences.map((d) => d.request).join("\n")}`);
  }
});
