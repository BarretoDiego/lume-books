import {
  randomBytes,
  scrypt as derive,
  timingSafeEqual,
  createHmac,
} from "node:crypto";
import { promisify } from "node:util";
const scrypt = promisify(derive);
const same = (a, b) => a.length === b.length && timingSafeEqual(a, b);
export const sessionCookie = "biblioteca_session";
export async function passwordConfiguration(password) {
  if (
    typeof password !== "string" ||
    password.length < 8 ||
    password.length > 256
  )
    throw Error("Use uma senha de 8 a 256 caracteres.");
  const salt = randomBytes(16).toString("hex");
  return {
    salt,
    digest: (await scrypt(password, salt, 64)).toString("hex"),
    sessionKey: randomBytes(32).toString("base64url"),
  };
}
export class PasswordSessions {
  constructor(
    configuration,
    { now = Date.now, lifetime = 365 * 24 * 60 * 60 * 1000 } = {},
  ) {
    this.config = configuration;
    this.now = now;
    this.lifetime = lifetime;
    this.failures = new Map();
  }
  sign(value) {
    return createHmac("sha256", this.config.sessionKey)
      .update(value)
      .digest("base64url");
  }
  async login(password) {
    if (!this.config || typeof password !== "string" || password.length > 256)
      return null;
    const candidate = await scrypt(password, this.config.salt, 64);
    if (!same(candidate, Buffer.from(this.config.digest, "hex"))) return null;
    const value = Buffer.from(
      JSON.stringify({
        expires: this.now() + this.lifetime,
        nonce: randomBytes(18).toString("base64url"),
      }),
    ).toString("base64url");
    return value + "." + this.sign(value);
  }
  valid(token) {
    if (!this.config || typeof token !== "string" || token.length > 1024)
      return false;
    try {
      const [value, signature, ...extra] = token.split(".");
      if (
        extra.length ||
        !signature ||
        !same(Buffer.from(signature), Buffer.from(this.sign(value)))
      )
        return false;
      const data = JSON.parse(Buffer.from(value, "base64url"));
      return Number.isSafeInteger(data.expires) && data.expires > this.now();
    } catch {
      return false;
    }
  }
  request(req) {
    const match = (req.headers.cookie || "")
      .split(";")
      .map((s) => s.trim())
      .find((s) => s.startsWith(sessionCookie + "="));
    return this.valid(match?.slice(sessionCookie.length + 1));
  }
  async handle(req, res, pathname, authenticated = this.request(req)) {
    const send = (status, data) => {
      res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(JSON.stringify(data));
      return true;
    };
    if (pathname === "/api/access" && ["GET", "HEAD"].includes(req.method))
      return send(200, {
        canWrite: authenticated,
        ...(this.config ? { canAuthenticate: true } : {}),
      });
    if (pathname !== "/api/session") return false;
    if (
      req.headers.origin &&
      !["http://" + req.headers.host, "https://" + req.headers.host].includes(
        req.headers.origin,
      )
    )
      return send(403, { error: "Origem não autorizada." });
    if (req.method === "DELETE") {
      res.setHeader("Set-Cookie", this.cookie(req, null));
      return send(200, { canWrite: false });
    }
    if (req.method !== "POST")
      return send(405, { error: "Método não permitido." });
    if (!this.config)
      return send(503, {
        error: "A senha do portal ainda não foi configurada.",
      });
    const ip = req.socket.remoteAddress,
      now = this.now();
    let failed = this.failures.get(ip);
    if (failed && now - failed.at > 60000) {
      this.failures.delete(ip);
      failed = null;
    }
    if (failed?.count >= 10)
      return send(429, { error: "Muitas tentativas. Aguarde um minuto." });
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 4096) return send(413, { error: "Pedido grande demais." });
      chunks.push(chunk);
    }
    let value;
    try {
      value = JSON.parse(Buffer.concat(chunks).toString());
    } catch {
      return send(400, { error: "Pedido inválido." });
    }
    const token = await this.login(value?.password);
    if (!token) {
      if (this.failures.size > 1000) this.failures.clear();
      this.failures.set(ip, {
        count: (failed?.count || 0) + 1,
        at: failed?.at || now,
      });
      return send(401, { error: "Senha incorreta." });
    }
    this.failures.delete(ip);
    res.setHeader("Set-Cookie", this.cookie(req, token));
    return send(200, { canWrite: true });
  }
  cookie(req, token) {
    const secure =
      req.headers["x-forwarded-proto"] === "https" ||
      !/^localhost(?::\d+)?$|^127\.0\.0\.1(?::\d+)?$|^\[::1\](?::\d+)?$/.test(
        req.headers.host || "",
      );
    return `${sessionCookie}=${token || ""}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${token ? Math.floor(this.lifetime / 1000) : 0}${secure ? "; Secure" : ""}`;
  }
}
