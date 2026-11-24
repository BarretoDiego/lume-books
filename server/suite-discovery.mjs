import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_APP_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

export const SUITE_MANIFEST_PATH = "/.well-known/suite-service.json";
export const HEALTH_PATH = "/healthz";

export function readAppVersion(appRoot = DEFAULT_APP_ROOT) {
  try {
    const raw = readFileSync(path.join(appRoot, "package.json"), "utf8");
    const parsed = JSON.parse(raw);
    return typeof parsed.version === "string" && parsed.version.trim()
      ? parsed.version.trim()
      : "1.0.0";
  } catch {
    return "1.0.0";
  }
}

/**
 * Manifesto público de descoberta da Barreto Personal Suite.
 * Não expõe segredos, URLs pessoais hardcoded nem dados privados.
 */
export function buildBibliotecaManifest({
  version = readAppVersion(),
  publicUrl,
} = {}) {
  const links = {
    repository: "https://github.com/BarretoDiego/biblioteca",
  };
  if (typeof publicUrl === "string" && /^https?:\/\//i.test(publicUrl)) {
    links.web = publicUrl.replace(/\/$/, "");
  }

  return {
    suite: "barreto-suite",
    schemaVersion: 1,
    app: "biblioteca",
    displayName: "Biblioteca",
    version,
    pairing: {
      version: 2,
      scheme: "biblioteca://pair",
      claimPath: "/v1/pair/claim",
    },
    capabilities: [
      "catalog",
      "epub-reader",
      "audiobooks",
      "kosync",
      "opds",
      "offline-sync",
    ],
    healthPath: HEALTH_PATH,
    license: "AGPL-3.0-or-later",
    links,
  };
}

/**
 * Trata `GET/HEAD /.well-known/suite-service.json` e `GET/HEAD /healthz`.
 * Retorna `true` se respondeu à requisição, `false` caso contrário.
 */
export function handleSuiteDiscovery(req, res, route, options = {}) {
  if (!["GET", "HEAD"].includes(req.method || "")) return false;

  if (route === SUITE_MANIFEST_PATH) {
    const payload = JSON.stringify(buildBibliotecaManifest(options));
    res.writeHead(200, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end(req.method === "HEAD" ? undefined : payload);
    return true;
  }

  if (route === HEALTH_PATH) {
    const version = options.version || readAppVersion(options.appRoot);
    const payload = JSON.stringify({ ok: true, app: "biblioteca", version });
    res.writeHead(200, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end(req.method === "HEAD" ? undefined : payload);
    return true;
  }

  return false;
}
