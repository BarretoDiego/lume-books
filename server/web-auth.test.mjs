import test from "node:test";
import assert from "node:assert/strict";
import { passwordConfiguration, PasswordSessions } from "./web-auth.mjs";
test("password is verified on the server and sessions survive a server restart", async () => {
  const configuration = await passwordConfiguration("fixture-password");
  assert.equal(
    JSON.stringify(configuration).includes("fixture-password"),
    false,
  );
  const auth = new PasswordSessions(configuration);
  assert.equal(await auth.login("wrong"), null);
  const token = await auth.login("fixture-password");
  assert.ok(token);
  assert.equal(new PasswordSessions(configuration).valid(token), true);
  assert.equal(auth.valid(token.slice(0, -1) + "x"), false);
  assert.equal(auth.valid("garbage"), false);
});
test("sessions expire, cannot be forged and are revoked by replacing the password configuration", async () => {
  let now = 1000;
  const config = await passwordConfiguration("fixture-password");
  const auth = new PasswordSessions(config, { now: () => now, lifetime: 100 });
  const token = await auth.login("fixture-password");
  now = 1200;
  assert.equal(auth.valid(token), false);
  assert.equal(
    new PasswordSessions(await passwordConfiguration("another-password")).valid(
      token,
    ),
    false,
  );
});

test("public login issues a private cookie, rejects foreign origins and enforces the password on writes", async () => {
  const http = await import("node:http");
  const { startSyncServer, SyncStore } = await import("./sync.mjs");
  const { mkdtemp, rm } = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const dir = await mkdtemp(path.join(os.tmpdir(), "library-session-"));
  let writes = 0;
  const upstream = http.createServer((req, res) => {
    if (req.method === "PATCH") writes++;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
  let proxy;
  try {
    proxy = await startSyncServer({
      store: new SyncStore(path.join(dir, "sync.json")),
      config: {
        username: "old-owner",
        password: "old-secret",
        webAccess: await passwordConfiguration("fixture-password"),
      },
      host: "127.0.0.1",
      port: 0,
      proxyTarget: "http://127.0.0.1:" + upstream.address().port,
    });
    const base = "http://127.0.0.1:" + proxy.port;
    assert.equal(
      (await fetch(base + "/api/books/v1-1", { method: "PATCH" })).status,
      403,
    );
    assert.equal(writes, 0);
    assert.equal(
      (
        await fetch(base + "/api/session", {
          method: "POST",
          headers: { origin: "https://foreign.example" },
          body: JSON.stringify({ password: "fixture-password" }),
        })
      ).status,
      403,
    );
    assert.equal(
      (await fetch(base + "/api/session", { method: "POST", body: "null" }))
        .status,
      401,
    );
    const login = await fetch(base + "/api/session", {
      method: "POST",
      body: JSON.stringify({ password: "fixture-password" }),
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get("set-cookie");
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Strict/);
    assert.doesNotMatch(cookie, /fixture-password/);
    const headers = { cookie: cookie.split(";")[0] };
    assert.equal(
      (await fetch(base + "/api/access", { headers }).then((r) => r.json()))
        .canWrite,
      true,
    );
    assert.equal(
      (await fetch(base + "/api/books/v1-1", { method: "PATCH", headers }))
        .status,
      200,
    );
    assert.equal(writes, 1);
  } finally {
    await proxy?.close();
    await new Promise((r) => upstream.close(r));
    await rm(dir, { recursive: true, force: true });
  }
});
