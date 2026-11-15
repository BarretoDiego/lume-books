import { load } from "cheerio";
import http from "node:http";
import https from "node:https";
import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { createWriteStream } from "node:fs";
import {
  readFile,
  writeFile,
  mkdir,
  rename,
  unlink,
  stat,
  access,
} from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { gunzipSync, brotliDecompressSync, inflateSync } from "node:zlib";
import path from "node:path";
import JSZip from "jszip";
import { DOMParser } from "@xmldom/xmldom";
import { StateStore } from "./state.mjs";
import { readCatalogData, readDownloads } from "./catalog.mjs";
import {
  text,
  names,
  unique,
  matchRecord,
  normalizeLanguage,
  htmlRecords,
  isbnList,
} from "./bibliography.mjs";
const exec = promisify(execFile);
const fail = (message, status = 400) =>
  Object.assign(new Error(message), { status });
const terminal = new Set(["completed", "failed", "cancelled", "interrupted"]);
const blocked = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.168.0.0", 16],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
])
  blocked.addSubnet(network, prefix, "ipv4");
const publicIP = (ip) =>
  isIP(ip) === 4
    ? !blocked.check(ip, "ipv4")
    : isIP(ip) === 6 && /^[23]/i.test(ip) && !/^2001:(?:db8|0):/i.test(ip);
export async function assertPublicUrl(
  value,
  resolve = (host) => lookup(host, { all: true, verbatim: true }),
) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw fail("Informe um endereço HTTP ou HTTPS válido.");
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    (url.port && !["80", "443"].includes(url.port))
  )
    throw fail("Endereço não permitido para importação.");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (/(^|\.)(localhost|local|internal|onion)$/.test(host))
    throw fail("Endereços internos não podem ser importados.");
  const answers = isIP(host)
    ? [{ address: host, family: isIP(host) }]
    : await resolve(host);
  if (!answers.length || answers.some((a) => !publicIP(a.address)))
    throw fail("O endereço aponta para uma rede interna ou reservada.");
  return { url, address: answers[0].address, family: answers[0].family };
}
async function sessionCookie(url) {
  const file = process.env.BIBLIOTECA_IMPORT_STORAGE_STATE;
  if (!file) return "";
  const state = JSON.parse(await readFile(file, "utf8"));
  return (state.cookies || [])
    .filter((c) => {
      const domain = String(c.domain || "")
        .replace(/^\./, "")
        .toLowerCase();
      const same =
        url.hostname === domain ||
        (String(c.domain || "").startsWith(".") &&
          url.hostname.endsWith("." + domain));
      const p = c.path || "/";
      const matchesPath =
        url.pathname === p ||
        url.pathname.startsWith(p.endsWith("/") ? p : p + "/");
      return (
        same &&
        matchesPath &&
        (!c.secure || url.protocol === "https:") &&
        (!c.expires || c.expires < 0 || c.expires > Date.now() / 1000)
      );
    })
    .map((c) => c.name + "=" + c.value)
    .join("; ");
}
export async function requestPublic(
  value,
  {
    policy = assertPublicUrl,
    signal,
    headers = {},
    redirects = 0,
    followRedirects = true,
    allowErrorResponse = false,
  } = {},
) {
  if (redirects > 8) throw fail("Redirecionamentos em excesso.");
  const target = await policy(value);
  signal?.throwIfAborted();
  const cookie = await sessionCookie(target.url);
  const response = await new Promise((resolve, reject) => {
    const req = (target.url.protocol === "https:" ? https : http).request(
      target.url,
      {
        method: "GET",
        signal,
        headers: {
          "User-Agent": "Mozilla/5.0 Biblioteca/1.0",
          "Accept-Encoding": "identity",
          ...(cookie ? { Cookie: cookie } : {}),
          ...headers,
        },
        lookup: (_host, options, cb) =>
          cb(
            null,
            options.all
              ? [{ address: target.address, family: target.family }]
              : target.address,
            target.family,
          ),
      },
      resolve,
    );
    req.setTimeout(35000, () =>
      req.destroy(fail("O servidor não respondeu a tempo.")),
    );
    req.on("error", reject);
    req.end();
  });
  response.url = target.url.href;
  if (
    [301, 302, 303, 307, 308].includes(response.statusCode) &&
    response.headers.location
  ) {
    if (!followRedirects) return response;
    response.destroy();
    return requestPublic(new URL(response.headers.location, target.url).href, {
      policy,
      signal,
      redirects: redirects + 1,
    });
  }
  if (
    !allowErrorResponse &&
    (response.statusCode < 200 || response.statusCode >= 300)
  ) {
    response.destroy();
    throw fail("Servidor respondeu HTTP " + response.statusCode + ".");
  }
  return response;
}
async function htmlBody(response, max = 6 * 1024 * 1024) {
  let size = 0;
  const chunks = [];
  try {
    for await (const chunk of response) {
      size += chunk.length;
      if (size > max) throw fail("Página de origem grande demais.");
      chunks.push(chunk);
    }
    let b = Buffer.concat(chunks);
    const encoding = response.headers["content-encoding"];
    if (encoding === "gzip") b = gunzipSync(b, { maxOutputLength: max });
    if (encoding === "br")
      b = brotliDecompressSync(b, { maxOutputLength: max });
    if (encoding === "deflate") b = inflateSync(b, { maxOutputLength: max });
    const charset =
      (response.headers["content-type"] || "").match(
        /charset=([^;\s]+)/i,
      )?.[1] || "utf-8";
    try {
      return new TextDecoder(charset).decode(b);
    } catch {
      return b.toString("utf8");
    }
  } finally {
    response.destroy();
  }
}
const webUrl = (value, base) => {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const u = new URL(value, base);
    return ["http:", "https:"].includes(u.protocol) &&
      !u.username &&
      !u.password
      ? u.href
      : null;
  } catch {
    return null;
  }
};
export function parseImportPage(html, url) {
  const $ = load(html);
  $("script,style,noscript").remove();
  const top = $(".main-inner").first();
  const scope = top.length ? top : $.root();
  const schema = htmlRecords(html).find((r) => r.title && r.authors?.length);
  let title =
    text(
      scope
        .find(".text-2xl.font-semibold")
        .first()
        .clone()
        .children("span")
        .remove()
        .end()
        .text(),
    ) ||
    text($("h1").first().text()) ||
    schema?.title ||
    text($('meta[property="og:title"]').attr("content"));
  const links = scope.find('a[href*="/search?q="]');
  let authors = names(schema?.authors || []);
  if (!authors.length) {
    const a =
      links.toArray().find((e) => /user-edit/.test($(e).html() || "")) ||
      links.toArray().find((e) => !$(e).closest(".text-2xl").length);
    if (a) authors = [text($(a).text())];
  }
  if (!authors.length)
    authors = names($('meta[name="author"]').attr("content"));
  const plain = scope.text();
  const language = normalizeLanguage(
    plain.match(/\[([a-z]{2}(?:-[A-Za-z]{2})?)\]/)?.[1] ||
      $('meta[property="book:language"]').attr("content") ||
      schema?.languages?.[0],
  );
  const format = plain.match(/\b(EPUB|PDF)\b/i)?.[1]?.toUpperCase() || null;
  const md5 =
    url.match(/\/md5\/([a-f0-9]{32})/i)?.[1] ||
    html.match(/cover_aarecord_id__md5:([a-f0-9]{32})/i)?.[1] ||
    null;
  const servers = [];
  const seen = new Set();
  scope.find("a[href]").each((_i, e) => {
    const a = $(e),
      href = a.attr("href");
    const resolved = webUrl(href, url);
    if (!resolved) return;
    const u = new URL(resolved);
    if (
      u.searchParams.has("viewer") ||
      u.searchParams.has("no_redirect") ||
      u.searchParams.has("short") ||
      u.searchParams.has("ip")
    )
      return;
    if (!(
      a.hasClass("js-download-link") ||
      a.attr("download") !== undefined ||
      /\.(epub|pdf)(?:$|\?)/i.test(u.pathname + u.search) ||
      /^(GET|Baixar(?: arquivo)?|Download(?: now)?|Download file|Get file)$/i.test(
        text(a.text()),
      )
    ))
      return;
    if (/\/view\b|\/torrents?\b|\.onion\b/.test(u.href) || seen.has(u.href))
      return;
    seen.add(u.href);
    servers.push({
      url: u.href,
      label: text(a.text()).slice(0, 120) || "Servidor " + (servers.length + 1),
    });
  });
  const cover = webUrl(
    scope
      .find('[id^="cover_aarecord_id"] img, img[itemprop="image"]')
      .first()
      .attr("src") || $('meta[property="og:image"]').attr("content"),
    url,
  );
  const edition = text(
    links
      .toArray()
      .map((e) => text($(e).text()))
      .find((v) => /,\s*(?:19|20)\d{2}$/.test(v)) || "",
  );
  return {
    title,
    authors,
    language,
    format,
    md5: md5?.toLowerCase(),
    cover,
    edition,
    servers: servers.slice(0, 60),
    sourceUrl: url,
  };
}
const binary = (response) =>
  /epub|application\/(?:pdf|octet-stream|zip|x-download|force-download|download)/i.test(
    response.headers["content-type"] || "",
  ) ||
  /attachment/i.test(response.headers["content-disposition"] || "") ||
  /\.(epub|pdf)$/i.test(new URL(response.url).pathname);
export async function renderImportPage(
  url,
  { policy = assertPublicUrl, signal, timeout = 25000 } = {},
) {
  const { chromium } = await import("playwright");
  let executablePath = process.env.BIBLIOTECA_IMPORT_CHROMIUM;
  if (!executablePath) {
    const installed =
      "~/Library/Caches/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-mac-arm64/chrome-headless-shell";
    if (
      await access(installed)
        .then(() => true)
        .catch(() => false)
    )
      executablePath = installed;
  }
  const browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
  });
  const close = () => void browser.close().catch(() => {});
  signal?.addEventListener("abort", close, { once: true });
  try {
    const context = await browser.newContext({
      serviceWorkers: "block",
      ...(process.env.BIBLIOTECA_IMPORT_STORAGE_STATE
        ? { storageState: process.env.BIBLIOTECA_IMPORT_STORAGE_STATE }
        : {}),
    });
    await context.routeWebSocket("**/*", (ws) => ws.close());
    await context.addInitScript(() => {
      Object.defineProperty(window, "RTCPeerConnection", {
        value: undefined,
        writable: false,
      });
    });
    const direct = [];
    await context.route("**/*", async (route) => {
      try {
        const req = route.request();
        if (
          !["GET", "HEAD"].includes(req.method()) ||
          !["document", "script", "stylesheet", "xhr", "fetch"].includes(
            req.resourceType(),
          )
        )
          return await route.abort();
        const requestHeaders = await req.allHeaders();
        const response = await requestPublic(req.url(), {
          followRedirects: false,
          allowErrorResponse: true,
          policy,
          signal,
          headers: {
            Accept: requestHeaders.accept || "*/*",
            ...(requestHeaders.cookie ? { Cookie: requestHeaders.cookie } : {}),
          },
        });
        if (
          response.statusCode >= 300 &&
          response.statusCode < 400 &&
          response.headers.location
        ) {
          response.destroy();
          return await route.fulfill({
            status: response.statusCode,
            headers: { location: response.headers.location },
            body: "",
          });
        }
        if (binary(response)) {
          direct.push({
            url: response.url,
            label: "Arquivo identificado na página",
          });
          response.destroy();
          return await route.fulfill({
            status: 200,
            contentType: "text/html",
            body:
              '<a download href="' +
              response.url.replaceAll("&", "&amp;").replaceAll('"', "&quot;") +
              '">Baixar arquivo</a>',
          });
        }
        const body = await htmlBody(response);
        const headers = Object.fromEntries(
          Object.entries(response.headers)
            .filter(([, v]) => v != null)
            .map(([k, v]) => [k, Array.isArray(v) ? v.join("\n") : String(v)]),
        );
        for (const k of [
          "content-length",
          "content-encoding",
          "transfer-encoding",
          "content-security-policy-report-only",
        ])
          delete headers[k];
        headers["content-type"] =
          (headers["content-type"] || "text/html").replace(
            /;\s*charset=[^;]+/i,
            "",
          ) + "; charset=utf-8";
        await route.fulfill({ status: response.statusCode, headers, body });
      } catch {
        await route.abort().catch(() => {});
      }
    });
    const page = await context.newPage();
    await page
      .goto(url, { waitUntil: "domcontentloaded", timeout })
      .catch(() => {});
    await page
      .waitForFunction(
        () =>
          Boolean(
            document.querySelector(
              'a.js-download-link, a[download], a[href$=".epub"], a[href$=".pdf"]',
            ),
          ),
        null,
        { timeout, signal },
      )
      .catch(() => {});
    signal?.throwIfAborted();
    const result = parseImportPage(
      await page.content(),
      page.url().startsWith("http") ? page.url() : url,
    );
    result.servers.unshift(...direct);
    return result;
  } finally {
    signal?.removeEventListener("abort", close);
    await browser.close();
  }
}
const parser = (xml) =>
  new DOMParser({ onError: () => {} }).parseFromString(xml, "application/xml");
const descendants = (doc, name) =>
  Array.from(doc.getElementsByTagNameNS("*", name));
export async function inspectImportFile(file) {
  const bytes = await readFile(file);
  const hashes = {
    sha256: createHash("sha256").update(bytes).digest("hex"),
    md5: createHash("md5").update(bytes).digest("hex"),
  };
  if (bytes.subarray(0, 2).toString() === "PK") {
    let zip;
    try {
      zip = await JSZip.loadAsync(bytes);
    } catch {
      throw fail("O EPUB está incompleto ou corrompido.");
    }
    const entries = Object.values(zip.files);
    if (
      entries.length > 20000 ||
      entries.reduce((n, e) => n + (e._data?.uncompressedSize || 0), 0) >
        512 * 1024 * 1024
    )
      throw fail("EPUB excede o limite de conteúdo descompactado.");
    for (const e of entries)
      if (!e.dir) {
        const data = await e.async("nodebuffer");
        const crc = (await import("node:zlib")).crc32(data);
        if (crc >>> 0 !== e._data.crc32 >>> 0)
          throw fail("O EPUB falhou na verificação de integridade.");
      }
    if (
      (await zip.file("mimetype")?.async("string")) !== "application/epub+zip"
    )
      throw fail("O arquivo recebido não é um EPUB.");
    const container = parser(
      (await zip.file("META-INF/container.xml")?.async("string")) || "",
    );
    const opf = descendants(container, "rootfile")[0]?.getAttribute(
      "full-path",
    );
    if (!opf || !zip.file(opf))
      throw fail("O EPUB não possui o índice de leitura.");
    const doc = parser(await zip.file(opf).async("string"));
    const read = (name) =>
      unique(descendants(doc, name).map((e) => e.textContent));
    const manifest = new Map(
      descendants(doc, "item").map((e) => [e.getAttribute("id"), e]),
    );
    const spine = descendants(doc, "itemref");
    const relative = (href) =>
      path.posix.normalize(
        path.posix.join(
          path.posix.dirname(opf),
          decodeURIComponent(href.split("#")[0]),
        ),
      );
    if (
      !spine.length ||
      spine.some(
        (e) =>
          !zip.file(
            relative(
              manifest.get(e.getAttribute("idref"))?.getAttribute("href") || "",
            ),
          ),
      )
    )
      throw fail("O EPUB possui capítulos ausentes.");
    if (zip.file("META-INF/encryption.xml")) {
      const encryption = await zip
        .file("META-INF/encryption.xml")
        .async("string");
      if (
        descendants(parser(encryption), "EncryptionMethod").some(
          (e) =>
            ![
              "http://www.idpf.org/2008/embedding",
              "http://ns.adobe.com/pdf/enc#RC",
            ].includes(e.getAttribute("Algorithm")),
        )
      )
        throw fail(
          "O EPUB está protegido por DRM e não pode ser lido no portal.",
        );
    }
    const coverId = descendants(doc, "meta")
      .find((e) => e.getAttribute("name") === "cover")
      ?.getAttribute("content");
    const image =
      [...manifest.values()].find(
        (e) =>
          e.getAttribute("id") === coverId ||
          (e.getAttribute("properties") || "").includes("cover-image"),
      ) ||
      [...manifest.values()].find(
        (e) =>
          /image\/(jpeg|png|webp)/.test(e.getAttribute("media-type")) &&
          /cover|capa/i.test(e.getAttribute("href")),
      );
    let cover;
    if (image && zip.file(relative(image.getAttribute("href")))) {
      const data = await zip
        .file(relative(image.getAttribute("href")))
        .async("nodebuffer");
      const ext =
        data[0] === 0xff && data[1] === 0xd8
          ? ".jpg"
          : data.subarray(1, 4).toString() === "PNG"
            ? ".png"
            : data.subarray(8, 12).toString() === "WEBP"
              ? ".webp"
              : null;
      if (ext && data.length < 12 * 1024 * 1024) cover = { bytes: data, ext };
    }
    return {
      ...hashes,
      format: "EPUB",
      title: read("title")[0],
      authors: read("creator").filter(
        (a) =>
          !/calibre|sigil|adobe|unknown|desconhecido|epubto|elivros/i.test(a),
      ),
      isbn13: isbnList(read("identifier")).filter((i) => i.length === 13),
      isbn10: isbnList(read("identifier")).filter((i) => i.length === 10),
      language: normalizeLanguage(read("language")[0]),
      publisher: read("publisher")[0],
      publicationDate: read("date")[0],
      cover,
      quality: {
        structurallyValid: true,
        zipValid: true,
        readingResourcesPresent: true,
        spineItems: spine.length,
      },
    };
  }
  if (bytes.subarray(0, 5).toString() === "%PDF-") {
    const app = path.resolve(import.meta.dirname, "..");
    let python = process.env.BIBLIOTECA_IMPORT_PYTHON;
    for (const p of [
      ".tools/library-venv/bin/python",
      ".tools/offline-venv/bin/python",
    ])
      if (
        !python &&
        (await access(path.join(app, p))
          .then(() => true)
          .catch(() => false))
      )
        python = path.join(app, p);
    const result = await exec(
      python || "python3",
      [
        "-c",
        'import json,sys; from pypdf import PdfReader; r=PdfReader(sys.argv[1]); assert not r.is_encrypted and len(r.pages)>0; r.pages[0]; r.pages[-1]; m=r.metadata or {}; print(json.dumps({"title":m.get("/Title"),"authors":[m.get("/Author")] if m.get("/Author") else [],"pageCount":len(r.pages)}))',
        file,
      ],
      { timeout: 30000, maxBuffer: 1024 * 1024 },
    );
    const m = JSON.parse(result.stdout);
    return {
      ...hashes,
      ...m,
      format: "PDF",
      quality: { structurallyValid: true, pdfValid: true, pages: m.pageCount },
    };
  }
  throw fail(
    "O servidor retornou uma página ou um arquivo que não é EPUB/PDF.",
  );
}
const atomic = async (file, data) => {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = file + "." + randomUUID() + ".tmp";
  await writeFile(tmp, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
  await rename(tmp, file);
};
const publicSource = (value) => {
  const url = new URL(value);
  for (const key of [...url.searchParams.keys()])
    if (
      /token|auth|key|pass|signature|credential|security|policy|expires/i.test(
        key,
      )
    )
      url.searchParams.delete(key);
  return url.href;
};
const safeName = (value) =>
  text(value)
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^\.+|[. ]+$/g, "")
    .slice(0, 100) || "Sem título";
export class ImportManager {
  constructor({
    appRoot,
    libraryRoot,
    dataFile,
    policy = assertPublicUrl,
    render = renderImportPage,
  } = {}) {
    this.appRoot = appRoot;
    this.libraryRoot = libraryRoot;
    this.policy = policy;
    this.render = render;
    this.store = new StateStore(
      dataFile || path.join(appRoot, "data/imports.json"),
    );
    this.queue = Promise.resolve();
    this.controllers = new Map();
    this.ready = this.initialize();
  }
  async initialize() {
    await this.store.update((s) => ({
      ...s,
      books: Object.fromEntries(
        Object.entries(s.books).map(([id, j]) => [
          id,
          terminal.has(j.status)
            ? j
            : {
                ...j,
                status: "interrupted",
                message:
                  "Importação interrompida pelo reinício. Retome para continuar.",
              },
        ]),
      ),
    }));
  }
  async list() {
    await this.ready;
    return Object.values((await this.store.read()).books).sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt),
    );
  }
  async get(id) {
    return (await this.list()).find((j) => j.id === id);
  }
  async update(id, change) {
    await this.store.update((s) => ({
      ...s,
      books: {
        ...s.books,
        [id]: {
          ...s.books[id],
          ...change,
          updatedAt: new Date().toISOString(),
        },
      },
    }));
  }
  async start(input) {
    await this.ready;
    if (typeof input.url !== "string" || input.url.length > 4096)
      throw fail("Informe o link da página do livro.");
    await this.policy(input.url);
    if (input.html && String(input.html).length > 2 * 1024 * 1024)
      throw fail("HTML grande demais.");
    if (
      input.collection &&
      !["books", "comics", "technical"].includes(input.collection)
    )
      throw fail("Escolha uma seção válida.");
    const current = await this.list();
    const active = current.find(
      (j) => j.url === input.url && !terminal.has(j.status),
    );
    if (active) return active;
    if (current.filter((j) => !terminal.has(j.status)).length >= 20)
      throw fail("A fila já possui 20 importações. Aguarde a conclusão.");
    const id = randomUUID();
    const job = {
      id,
      url: input.url,
      status: "queued",
      message: "Na fila de importação",
      createdAt: new Date().toISOString(),
      attempts: [],
      collection: input.collection || "books",
      bookId: input.bookId || null,
      bytes: 0,
    };
    if (
      job.bookId &&
      !(await readCatalogData(this.libraryRoot)).books.some(
        (b) => b.id === job.bookId,
      )
    )
      throw fail("Obra não encontrada.");
    await this.store.update((s) => ({
      ...s,
      books: Object.fromEntries([
        [id, job],
        ...Object.entries(s.books).slice(0, 99),
      ]),
    }));
    const controller = new AbortController();
    this.controllers.set(id, controller);
    this.queue = this.queue
      .then(() => this.run(job, { html: input.html }, controller.signal))
      .catch(() => {})
      .finally(() => this.controllers.delete(id));
    return job;
  }
  async cancel(id) {
    const j = await this.get(id);
    if (!j) throw fail("Importação não encontrada.", 404);
    if (!terminal.has(j.status)) {
      this.controllers.get(id)?.abort();
      await this.update(id, {
        status: "cancelled",
        message: "Importação cancelada.",
      });
    }
    return this.get(id);
  }
  async retry(id) {
    const old = await this.get(id);
    if (!old) throw fail("Importação não encontrada.", 404);
    if (!terminal.has(old.status)) return old;
    return this.start({
      url: old.url,
      collection: old.collection,
      bookId: old.bookId,
    });
  }
  async run(job, input, signal) {
    const folder = path.join(this.appRoot, "data/import-staging");
    const file = path.join(folder, job.id + ".part");
    let page;
    try {
      signal.throwIfAborted();
      await mkdir(folder, { recursive: true });
      await this.update(job.id, {
        status: "analyzing",
        message: "Lendo a página e procurando servidores…",
      });
      if (input.html) page = parseImportPage(input.html, job.url);
      else {
        try {
          const response = await requestPublic(job.url, {
            policy: this.policy,
            signal: AbortSignal.any([signal, AbortSignal.timeout(60000)]),
          });
          if (binary(response)) {
            response.destroy();
            page = {
              title: "",
              authors: [],
              servers: [{ url: job.url, label: "Link do arquivo" }],
              sourceUrl: job.url,
            };
          } else page = parseImportPage(await htmlBody(response), response.url);
        } catch (error) {
          if (!this.render || signal.aborted) throw error;
        }
        if ((!page?.title || !page?.servers.length) && this.render) {
          await this.update(job.id, {
            message: "Aguardando o conteúdo dinâmico da página…",
          });
          page = await this.render(job.url, { policy: this.policy, signal });
        }
      }
      if (!page.servers.length)
        throw fail(
          "Nenhum servidor encontrado. A página pode exigir login ou verificação; abra a origem e forneça o HTML carregado ou o link do arquivo.",
        );
      await this.update(job.id, {
        page,
        status: "downloading",
        message: "Tentando servidores em sequência…",
        serverCount: page.servers.length,
      });
      let result, last;
      for (let i = 0; i < page.servers.length; i++) {
        signal.throwIfAborted();
        const server = page.servers[i];
        const attempt = {
          label: server.label,
          url: server.url,
          status: "downloading",
          startedAt: new Date().toISOString(),
        };
        job.attempts.push(attempt);
        await this.update(job.id, {
          attempts: job.attempts,
          currentServer: i + 1,
          bytes: 0,
          totalBytes: null,
          message: "Tentando " + server.label,
        });
        try {
          await this.download(server.url, file, {
            signal: AbortSignal.any([signal, AbortSignal.timeout(90000)]),
            jobId: job.id,
          });
          await this.update(job.id, {
            status: "checking",
            message: "Validando a integridade do arquivo…",
          });
          const inspected = await inspectImportFile(file);
          if (page.md5 && page.md5 !== inspected.md5)
            throw fail("O checksum MD5 difere do informado na página.");
          if (page.format && page.format !== inspected.format)
            throw fail("O formato recebido difere do informado na página.");
          signal.throwIfAborted();
          try {
            result = await this.commit(job, page, inspected, file);
          } catch (error) {
            error.saveFailure = true;
            throw error;
          }
          attempt.status = "completed";
          attempt.finishedAt = new Date().toISOString();
          await this.update(job.id, {
            attempts: job.attempts,
            result,
            status: "completed",
            message: "Arquivo validado e salvo na biblioteca.",
          });
          return;
        } catch (error) {
          signal.throwIfAborted();
          last = error;
          if (error.saveFailure) throw error;
          attempt.status = "failed";
          attempt.error = error.message;
          attempt.finishedAt = new Date().toISOString();
          await unlink(file).catch(() => {});
          await this.update(job.id, {
            status: "downloading",
            attempts: job.attempts,
            message:
              "Servidor indisponível ou arquivo inválido. Tentando o próximo…",
          });
        }
      }
      throw fail(
        "Nenhum dos " +
          page.servers.length +
          " servidores entregou um arquivo válido. " +
          (last?.message || ""),
      );
    } catch (error) {
      await this.update(job.id, {
        status: signal.aborted ? "cancelled" : "failed",
        message: signal.aborted ? "Importação cancelada." : error.message,
      });
    } finally {
      await unlink(file).catch(() => {});
    }
  }
  async download(
    url,
    file,
    { signal, jobId, depth = 0, visited = new Set() } = {},
  ) {
    if (depth > 5 || visited.has(url))
      throw fail("A página não forneceu um link de arquivo válido.");
    visited.add(url);
    const response = await requestPublic(url, { policy: this.policy, signal });
    if (!binary(response)) {
      const html = await htmlBody(response);
      const page = parseImportPage(html, response.url);
      let next = page.servers.find(
        (s) => !visited.has(s.url) && !/\/(?:fast|slow)_download\//.test(s.url),
      );
      if (!next) {
        const $ = load(html);
        const refresh = $('meta[http-equiv="refresh" i]')
          .attr("content")
          ?.match(/url\s*=\s*(.+)$/i)?.[1]
          ?.replace(/^['"]|['"]$/g, "");
        const target = webUrl(refresh, response.url);
        if (target) next = { url: target };
      }
      if (
        !next &&
        (/<input[^>]+type=["\']password/i.test(html) ||
          /members.only|become a member|please (?:log|sign) ?in/i.test(
            text(html),
          ))
      )
        throw fail(
          "Este servidor exige uma sessão autenticada ou uma assinatura.",
        );
      if (!next && this.render) {
        const rendered = await this.render(response.url, {
          policy: this.policy,
          signal,
        });
        next = rendered.servers.find(
          (s) =>
            !visited.has(s.url) && !/\/(?:fast|slow)_download\//.test(s.url),
        );
      }
      if (!next)
        throw fail(
          "O servidor exige login/verificação ou retornou uma página sem arquivo.",
        );
      return this.download(next.url, file, {
        signal,
        jobId,
        depth: depth + 1,
        visited,
      });
    }
    let size = 0,
      lastUpdate = 0;
    const total = Number(response.headers["content-length"]) || null;
    const max =
      Math.min(
        2048,
        Math.max(1, Number(process.env.BIBLIOTECA_IMPORT_MAX_MB) || 256),
      ) *
      1024 *
      1024;
    if (total > max) {
      response.destroy();
      throw fail("Arquivo maior que o limite configurado.");
    }
    const manager = this;
    try {
      await pipeline(
        response,
        async function* (source) {
          for await (const chunk of source) {
            signal?.throwIfAborted();
            size += chunk.length;
            if (size > max)
              throw fail("Arquivo maior que o limite configurado.");
            if (Date.now() - lastUpdate > 700) {
              lastUpdate = Date.now();
              await manager.update(jobId, { bytes: size, totalBytes: total });
            }
            yield chunk;
          }
        },
        createWriteStream(file, { flags: "w", mode: 0o600 }),
        { signal },
      );
      if (!size || (total && size !== total))
        throw fail("Download incompleto.");
      await this.update(jobId, { bytes: size, totalBytes: total });
    } finally {
      response.destroy();
    }
  }
  async commit(job, page, m, file) {
    const catalog = await readCatalogData(this.libraryRoot);
    const candidates = catalog.books.filter(
      (b) =>
        page.title &&
        matchRecord(b, { title: page.title, authors: page.authors }).accepted,
    );
    let book = job.bookId
      ? catalog.books.find((b) => b.id === job.bookId)
      : candidates.length === 1
        ? candidates[0]
        : null;
    if (
      job.bookId &&
      !candidates.some((b) => b.id === job.bookId) &&
      page.title
    )
      throw fail(
        "O título ou a autoria da página não corresponde ao livro selecionado.",
      );
    const title = page.title || m.title;
    if (!title || !(page.authors?.length || m.authors?.length))
      throw fail("Não foi possível confirmar o título e a autoria do arquivo.");
    const authors = page.authors?.length ? page.authors : m.authors;
    if (
      m.title &&
      m.authors?.length &&
      !matchRecord(
        { title, author: authors.join("; ") },
        { title: m.title, authors: m.authors },
      ).accepted
    )
      throw fail("O título ou a autoria dentro do arquivo diverge da página.");
    const language = m.language || page.language || "und";
    const overlayFile = path.join(
      this.libraryRoot,
      "_catalogo/importados-web.json",
    );
    let overlay;
    try {
      overlay = JSON.parse(await readFile(overlayFile, "utf8"));
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
      overlay = { version: 1, books: [], items: [] };
    }
    const allFiles = await readDownloads(this.libraryRoot);
    const duplicate = allFiles.find(
      (f) => (book ? f.id === book.id : true) && f.sha256 === m.sha256,
    );
    if (duplicate) {
      const found = catalog.books.find((b) => b.id === duplicate.id);
      const present = await readFile(
        path.join(this.libraryRoot, duplicate.path),
      )
        .then(
          (bytes) =>
            createHash("sha256").update(bytes).digest("hex") === m.sha256,
        )
        .catch(() => false);
      if (found && present)
        return {
          bookId: found.id,
          title: found.title,
          path: duplicate.path,
          url:
            "/api/files/" +
            found.id +
            "?index=" +
            allFiles.filter((f) => f.id === found.id).indexOf(duplicate),
          duplicate: true,
        };
    }
    const isNew = !book;
    if (!book) {
      const volume =
        job.collection === "comics"
          ? "hq"
          : job.collection === "technical"
            ? "technical"
            : 1;
      const prefix =
        volume === "hq" ? "hq" : volume === "technical" ? "zero" : "v1";
      const number =
        Math.max(
          0,
          ...catalog.books
            .filter((b) => b.id.startsWith(prefix + "-"))
            .map((b) => b.number),
        ) + 1;
      book = {
        id: prefix + "-" + number,
        number,
        volume,
        title,
        author: authors.join("; "),
        language,
        category: "Adicionados por link",
        collection: "Importados",
        kind: volume === "hq" ? "HQ" : "Livro",
        timelineEligible: false,
        initialStatus: "pending",
        sources: [
          { url: publicSource(job.url), label: "Página adicionada por link" },
        ],
        edition: page.edition || "",
        description: "",
        order: Math.max(0, ...catalog.books.map((b) => b.order || 0)) + 1,
      };
    }
    const directory =
      book.volume === "hq"
        ? "quadrinhos"
        : book.volume === "technical"
          ? "livros/Biblioteca Zero/Originais"
          : !/^pt(?:-br)?$/i.test(language)
            ? "idiomas/" + language
            : "livros/volume-" + book.volume;
    const year = String(m.publicationDate || page.edition || "").match(
      /\b(?:19|20)\d{2}\b/,
    )?.[0];
    const base =
      safeName(book.author) +
      " - " +
      safeName(book.title) +
      (year ? " (" + year + ")" : "");
    let relative = directory + "/" + base + "." + m.format.toLowerCase();
    if (
      await stat(path.join(this.libraryRoot, relative))
        .then(() => true)
        .catch(() => false)
    )
      relative =
        directory +
        "/" +
        base +
        " (" +
        m.sha256.slice(0, 8) +
        ")." +
        m.format.toLowerCase();
    const target = path.join(this.libraryRoot, relative);
    if (
      await stat(target)
        .then(() => true)
        .catch(() => false)
    )
      throw fail("Já existe outro arquivo com esse nome.");
    await mkdir(path.dirname(target), { recursive: true });
    const row = {
      id: book.id,
      path: relative,
      title: book.title,
      author: book.author,
      sha256: m.sha256,
      md5: m.md5,
      sizeBytes: (await stat(file)).size,
      format: m.format.toLowerCase(),
      language,
      sourceUrl: publicSource(job.url),
      quality: m.quality,
      coverage: "complete",
      edition: { publisher: m.publisher, year },
      importedAt: new Date().toISOString(),
    };
    if (m.cover) {
      row.coverPath =
        "_catalogo/capas/" +
        book.id +
        "-web-" +
        m.sha256.slice(0, 8) +
        m.cover.ext;
      await mkdir(path.dirname(path.join(this.libraryRoot, row.coverPath)), {
        recursive: true,
      });
      await writeFile(
        path.join(this.libraryRoot, row.coverPath),
        m.cover.bytes,
      );
    }
    const sid = "import-page";
    book.metadata = book.metadata || {
      checkedAt: new Date().toISOString(),
      recordType: book.kind === "HQ" ? "comic" : "book",
      work: { title: book.title, authors, subjects: [book.category] },
      editions: [
        {
          scope: "local",
          title: m.title || book.title,
          authors: m.authors?.length ? m.authors : authors,
          publisher: m.publisher,
          publicationDate: m.publicationDate,
          languages: [language],
          format: m.format,
          pageCount: m.pageCount,
          isbn13: m.isbn13,
          isbn10: m.isbn10,
          fileHash: m.sha256,
          sourceIds: [sid],
        },
      ],
      sources: [
        {
          id: sid,
          url: publicSource(job.url),
          label: "Página e arquivo importados",
          kind: "local-file",
          checkedAt: new Date().toISOString(),
          fields: ["title", "authors", "language", "format"],
          matchMethod: "file-validation",
        },
      ],
      gaps: [
        ...(!m.isbn13?.length && !m.isbn10?.length ? ["isbn"] : []),
        ...(!m.publisher ? ["publisher"] : []),
        ...(!m.publicationDate ? ["editionDate"] : []),
        ...(!m.pageCount ? ["pageCount"] : []),
        "originalYear",
      ],
    };
    if (isNew) overlay.books.push(book);
    overlay.items = overlay.items.filter((item) => item.path !== row.path);
    overlay.items.push(row);
    overlay.updatedAt = new Date().toISOString();
    // An exclusive hard link prevents overwriting any existing edition, even on a racing import.
    const { link } = await import("node:fs/promises");
    await link(file, target);
    try {
      await atomic(overlayFile, overlay);
    } catch (e) {
      await unlink(target);
      throw e;
    }
    const index = (await readDownloads(this.libraryRoot))
      .filter((f) => f.id === book.id)
      .findIndex((f) => f.path === relative);
    return {
      bookId: book.id,
      title: book.title,
      path: relative,
      url: "/api/files/" + book.id + "?index=" + index,
      duplicate: false,
    };
  }
  async close() {
    await this.ready;
    for (const c of this.controllers.values()) c.abort();
    await this.queue;
  }
}
