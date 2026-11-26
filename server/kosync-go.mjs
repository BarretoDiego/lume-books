import http from "node:http";
import { spawn } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { createInterface } from "node:readline";

const controlHeader = "x-kosync-control";
const local = "127.0.0.1";

function safeToken(value, expected) {
  const data = Buffer.from(typeof value === "string" ? value : "");
  return data.length === expected.length && timingSafeEqual(data, expected);
}

async function controlBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 16_384) throw new Error("Pedido grande demais.");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function send(res, status, payload) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(payload));
}


function waitReady(child, lifetime) {
  const lines = createInterface({ input: child.stdout });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error("O processo KOSync Go não iniciou a tempo.")), 10_000);
    const stop = () => {
      clearTimeout(timer);
      lines.close();
    };
    lines.once("line", (line) => {
      stop();
      try {
        const ready = JSON.parse(line);
        if (
          !Number.isInteger(ready.port) || ready.port <= 0 || ready.port > 65535 ||
          !Number.isInteger(ready.controlPort) || ready.controlPort <= 0 || ready.controlPort > 65535
        ) throw new Error("Portas inválidas reportadas pelo KOSync Go.");
        resolve(ready);
      } catch (error) { reject(error); }
    });
    lifetime.then(({ error, code, signal }) => {
      stop();
      reject(error || new Error(`KOSync Go encerrou antes de iniciar (${code ?? signal ?? "desconhecido"}).`));
    });
  });
}

export async function startGoSyncServer({
  binary, stateFile, configFile, trackingFile, readerFile, port, host = "0.0.0.0", proxyTarget,
  resolveDocument, onNativeProgress, resolveAsset, opdsCatalog, catalogSummary, libraryRoot, appRoot, catalogFile, publicAddress, quiet,
}) {
  await access(binary, constants.X_OK);
  const token = randomBytes(32).toString("base64url");
  const tokenBytes = Buffer.from(token);
  const callback = http.createServer(async (req, res) => {
    if (req.method !== "POST" || !safeToken(req.headers[controlHeader], tokenBytes)) {
      return send(res, 403, { error: "forbidden" });
    }
    try {
      const value = await controlBody(req);
      if (req.url === "/resolve") return send(res, 200, { document: await resolveDocument(value.document) });
      if (req.url === "/asset") return send(res, 200, await resolveAsset(value));
      if (req.url === "/catalog-summary") return send(res, 200, await catalogSummary());
      if (req.url === "/opds") return send(res, 200, await opdsCatalog(value));
      if (req.url === "/project") {
        await onNativeProgress(value);
        return send(res, 200, { ok: true });
      }
      return send(res, 404, { error: "not_found" });
    } catch {
      return send(res, 500, { error: "Não foi possível atualizar o progresso do leitor." });
    }
  });
  await new Promise((resolve, reject) => {
    callback.once("error", reject);
    callback.listen(0, local, resolve);
  });
  const child = spawn(binary, [], {
    env: {
      ...process.env,
      BIBLIOTECA_KOSYNC_HOST: host,
      BIBLIOTECA_SYNC_PORT: String(port),
      BIBLIOTECA_KOSYNC_STATE: stateFile,
      BIBLIOTECA_KOSYNC_TRACKING_FILE: trackingFile,
      BIBLIOTECA_KOSYNC_READER_FILE: readerFile,
      BIBLIOTECA_KOSYNC_CONFIG: configFile,
      BIBLIOTECA_KOSYNC_PROXY: proxyTarget ?? "",
      BIBLIOTECA_KOSYNC_LIBRARY_ROOT: libraryRoot,
      BIBLIOTECA_KOSYNC_APP_ROOT: appRoot,
      BIBLIOTECA_KOSYNC_CATALOG_FILE: catalogFile ?? "",
      BIBLIOTECA_KOSYNC_PUBLIC_URL: publicAddress ?? "",
      BIBLIOTECA_KOSYNC_CONTROL_TOKEN: token,
      BIBLIOTECA_KOSYNC_CALLBACK: `http://${local}:${callback.address().port}`,
    },
    stdio: ["ignore", "pipe", quiet ? "ignore" : "inherit"],
  });
  const lifetime = new Promise((resolve) => {
    child.once("error", (error) => resolve({ error }));
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
  let closed;
  function close() {
    if (!closed) {
      closed = (async () => {
        child.kill("SIGTERM");
        await lifetime;
        await new Promise((resolve) => callback.close(resolve));
      })();
    }
    return closed;
  }
  try {
    const ready = await waitReady(child, lifetime);
    async function request(path, options = {}) {
      const res = await fetch(`http://${local}:${ready.controlPort}${path}`, {
        method: options.method,
        headers: {
          [controlHeader]: token,
          ...(options.body ? { "content-type": "application/json" } : {}),
        },
        body: options.body && JSON.stringify(options.body),
        redirect: "error",
        signal: AbortSignal.timeout(30_000),
      });
      const result = await res.json();
      if (!res.ok) throw Object.assign(new Error(result.error), { status: res.status, current: result.current });
      return result;
    }
    function stateStore(path) {
      let queue = Promise.resolve();
      return {
        async read() {
          return (await request(path)).state;
        },
        update(change) {
          const operation = queue.then(async () => {
            for (let attempt = 0; attempt < 8; attempt++) {
              const { state, revision } = await request(path);
              const next = await change(state);
              if (next === state) return state;
              next.updatedAt = new Date().toISOString();
              try {
                return await request(path, { method: "PUT", body: { state: next, revision } });
              } catch (error) {
                if (error.status !== 409 || attempt === 7) throw error;
              }
            }
          });
          queue = operation.catch(() => {});
          return operation;
        },
      };
    }
    return {
      port: ready.port,
      trackingStore: stateStore("/tracking"),
      readerStateStore: stateStore("/reader-state"),
      close,
      syncStore: {
        get: (doc) => request("/progress?document=" + encodeURIComponent(doc)),
        put: (value, metadata = {}) => request("/progress", { method: "PUT", body: { value, metadata } }),
        store: { read: () => request("/state") },
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
