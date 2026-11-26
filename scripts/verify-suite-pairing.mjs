import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { chromium, expect } from "@playwright/test";
import { createGoApp, repositoryRoot } from "../server/test-fixtures/server.mjs";

const temp = await mkdtemp(path.join(os.tmpdir(), "lume-pair-ui-"));
let proxy;
let app;
let browser;
try {
  // Exercise the TLS-facing PWA without the real Tailnet or library.
  const key = path.join(temp, "key.pem");
  const cert = path.join(temp, "cert.pem");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key,
    "-out", cert, "-subj", "/CN=127.0.0.1", "-days", "1"], { stdio: "ignore" });
  const certificate = await readFile(cert);
  proxy = https.createServer({ key: await readFile(key), cert: certificate }, (request, response) => {
    const upstream = http.request({
      hostname: "127.0.0.1", port: app.syncPort, path: request.url, method: request.method,
      headers: { ...request.headers, "x-forwarded-proto": "https" },
    }, reply => {
      response.writeHead(reply.statusCode, reply.headers);
      reply.pipe(response);
    });
    upstream.on("error", () => { response.writeHead(502); response.end(); });
    request.pipe(upstream);
  });
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  const origin = "https://127.0.0.1:" + proxy.address().port;
  const fingerprint = new X509Certificate(certificate).fingerprint256.replaceAll(":", "").toLowerCase();

  await mkdir(path.join(temp, "_catalogo"));
  await writeFile(path.join(temp, "_catalogo", "biblioteca-unificada.json"), JSON.stringify({
    version: 1, books: [{ id: "v1-1", title: "Livro de teste", author: "Autora", volume: 1 }],
  }));
  const stateFile = path.join(temp, "state.json");
  const username = "fixture";
  const password = "fixture-owner-password";
  await writeFile(stateFile + ".sync-config.json", JSON.stringify({ version: 1, username, password }));
  app = await createGoApp({
    appRoot: repositoryRoot, libraryRoot: temp, stateFile, enableSync: true,
    publicUrl: origin, env: { BIBLIOTECA_PAIR_TLS_FP: fingerprint },
  });
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  const adminContext = await browser.newContext({ ignoreHTTPSErrors: true });
  const readerContext = await browser.newContext({ ignoreHTTPSErrors: true });
  const owner = await adminContext.newPage();
  const basic = "Basic " + Buffer.from(username + ":" + password).toString("base64");
  await owner.route(origin + "/**", route => route.continue({
    headers: { ...route.request().headers(), Authorization: basic },
  }));
  await owner.goto(origin);
  await owner.locator(".library-options > summary").click();
  await owner.getByText("Pareamento da suíte", { exact: true }).click();
  const inviteResponse = owner.waitForResponse(response => response.url().endsWith("/v1/admin/pair/secret"));
  await owner.getByRole("button", { name: "Gerar QR de pareamento" }).click();
  const invite = await (await inviteResponse).json();
  assert.ok(invite.uri.startsWith("lume-books://pair"));
  const qr = owner.getByAltText("QR de pareamento do Lume Books");
  await expect(qr).toBeVisible();
  await expect(qr).toHaveAttribute("src", invite.qr);
  const qrLink = new URL(invite.browserUrl);
  assert.equal(qrLink.origin, origin);
  assert.equal(new URLSearchParams(qrLink.hash.slice(1)).get("suite-pair"), invite.uri);

  const reader = await readerContext.newPage();
  await reader.goto(invite.browserUrl);
  const dialog = reader.getByRole("dialog");
  await expect(dialog).toBeVisible();
  assert.equal(new URL(reader.url()).origin, origin);
  assert.equal(new URL(reader.url()).hash, "");
  await dialog.getByLabel("Nome do aparelho").fill("PWA de teste");
  await dialog.getByRole("button", { name: "Conectar", exact: true }).click();
  const ownerCode = owner.locator(".suite-pair-invite").filter({ hasText: "PWA de teste" }).locator("strong").last();
  await expect(ownerCode).toHaveText(/^\d{3} \d{3}$/);
  await expect(dialog.locator("strong")).toHaveText(await ownerCode.textContent());
  await owner.getByRole("button", { name: "Aprovar leitura" }).click();
  await expect(dialog.getByText("Aparelho pareado para leitura.")).toBeVisible({ timeout: 12000 });

  const session = (await readerContext.cookies()).find(cookie => cookie.name === "lume_device");
  assert.ok(session?.httpOnly && session.secure);
  assert.equal((await reader.request.get(origin + "/api/sync/config")).status(), 403);
  assert.equal((await reader.request.get(origin + "/v1/library/catalog")).status(), 200);
  await owner.getByRole("button", { name: "Revogar" }).click();
  await expect(owner.getByRole("button", { name: "Revogar" })).toHaveCount(0);
  assert.equal((await reader.request.get(origin + "/v1/pair")).status(), 401);
  console.log("PWA HTTPS: QR, convite, comparação de código, aprovação só leitura e revogação conferidos.");
} finally {
  await browser?.close();
  if (proxy) await new Promise(resolve => proxy.close(resolve));
  await app?.close();
  await rm(temp, { recursive: true, force: true });
}
