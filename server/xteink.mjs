import path from "node:path";
import { createReadStream } from "node:fs";
import { mkdir, readFile, writeFile, stat, unlink } from "node:fs/promises";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
const execute = promisify(execFile);
import { randomUUID, createHash } from "node:crypto";
import { pipeline } from "node:stream/promises";
import { StateStore, checkRevision, nextRevision } from "./state.mjs";
import { safeFile } from "./catalog.mjs";
import firmware from "./xteink-firmware.json" with { type: "json" };
const fail = (message, status = 400) =>
  Object.assign(new Error(message), { status });
const esc = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&apos;",
      })[c],
  );
const norm = (s) =>
  String(s).normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const hashFile = async (file) => {
  const h = createHash("sha256");
  await pipeline(createReadStream(file), h);
  return h.digest("hex");
};
export function opdsFeed(books, url) {
  const root = url.origin;
  const q = norm(url.searchParams.get("q") || "");
  const lang = url.searchParams.get("lang") || "all";
  const section = url.searchParams.get("section") || "all";
  const all = books
    .filter(
      (b) =>
        (lang === "all" ||
          (lang === "pt-BR"
            ? /^pt(?:-br)?$/i.test(b.language)
            : b.language === lang)) &&
        (section === "all" ||
          (section === "zero"
            ? b.volume === "technical"
            : section === "hq"
              ? b.volume === "hq"
              : typeof b.volume === "number")) &&
        (!q || norm(b.title + " " + b.author).includes(q)),
    )
    .flatMap((b) => {
      const index = b.files.findIndex((f) => f.format.toUpperCase() === "EPUB");
      return index >= 0 ? [{ b, index }] : [];
    });
  const page = Math.max(
      1,
      Math.min(10000, Number(url.searchParams.get("page")) || 1),
    ),
    size = 24;
  const pageUrl = (n) => {
    const u = new URL(url);
    u.searchParams.set("page", n);
    return u.href;
  };
  const entries = all
    .slice((page - 1) * size, page * size)
    .map(
      ({ b, index }) =>
        `<entry><id>urn:biblioteca:${esc(b.id)}</id><title>${esc(b.title)}</title><author><name>${esc(b.author)}</name></author><updated>2026-11-16T00:00:00Z</updated><dcterms:language>${esc(b.language)}</dcterms:language><content type="text">${esc(b.description || "")}</content>${b.cover?.url ? `<link rel="http://opds-spec.org/image/thumbnail" type="image/jpeg" href="${esc(new URL(b.cover.url, root).href)}"/>` : ""}<link rel="http://opds-spec.org/acquisition" type="application/epub+zip" href="${esc(root + "/api/files/" + b.id + "?index=" + index)}"/></entry>`,
    )
    .join("");
  return `<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:opds="http://opds-spec.org/2010/catalog" xmlns:os="http://a9.com/-/spec/opensearch/1.1/"><id>urn:biblioteca:xteink</id><title>Minha biblioteca — EPUBs</title><updated>2026-11-16T00:00:00Z</updated><link rel="self" type="application/atom+xml;profile=opds-catalog;kind=acquisition" href="${esc(url.href)}"/><link rel="start" type="application/atom+xml;profile=opds-catalog;kind=acquisition" href="${root}/opds/epub"/><link rel="search" type="application/opensearchdescription+xml" href="${root}/opds/search.xml"/><os:totalResults>${all.length}</os:totalResults>${page * size < all.length ? `<link rel="next" type="application/atom+xml" href="${esc(pageUrl(page + 1))}"/>` : ""}${page > 1 ? `<link rel="previous" type="application/atom+xml" href="${esc(pageUrl(page - 1))}"/>` : ""}${entries}</feed>`;
}
export function deviceAddress(value) {
  if (typeof value !== "string" || value.length > 240)
    throw fail("Informe o IP do leitor.");
  value = value.trim();
  let u;
  try {
    u = new URL(value.includes("://") ? value : "http://" + value);
  } catch {
    throw fail(
      "Informe o IP mostrado na tela Transferência de arquivos do leitor.",
    );
  }
  const host = u.hostname;
  const ip = host.split(".").map(Number);
  const privateIp =
    /^\d+\.\d+\.\d+\.\d+$/.test(host) &&
    ip.every((n) => n >= 0 && n <= 255) &&
    (ip[0] === 10 ||
      (ip[0] === 172 && ip[1] >= 16 && ip[1] <= 31) ||
      (ip[0] === 192 && ip[1] === 168));
  if (
    u.protocol !== "http:" ||
    !privateIp ||
    u.username ||
    u.password ||
    u.pathname !== "/" ||
    u.search ||
    u.hash
  )
    throw fail("Use apenas o IP privado do leitor, por exemplo 192.168.4.1.");
  return u.origin;
}
export function checkDevice(info) {
  if (
    !info ||
    typeof info.version !== "string" ||
    !["x4pro", "xteinkx4pro"].includes(
      String(info.device || "")
        .replace(/[^a-z0-9]/gi, "")
        .toLowerCase(),
    )
  )
    throw fail(
      "A resposta não identifica um X4 Pro compatível. Nenhum arquivo foi enviado.",
    );
  return {
    model: "x4pro",
    version: info.version.slice(0, 80),
    mode: info.mode || null,
    device: info.device,
  };
}
export async function sendDeviceFiles(
  address,
  files,
  { requestFetch = fetch, onProgress = () => {}, signal } = {},
) {
  const base = deviceAddress(address);
  const request = (route, init = {}) =>
    requestFetch(base + route, {
      ...init,
      redirect: "error",
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(90000)])
        : AbortSignal.timeout(90000),
    });
  const r = await request("/api/status");
  if (!r.ok)
    throw fail(
      "O leitor não respondeu. Abra Transferência de arquivos e confira o IP.",
    );
  const device = checkDevice(await r.json());
  const rootResponse = await request("/api/files?path=%2F");
  if (!rootResponse.ok)
    throw fail("Não foi possível listar o cartão do leitor.");
  const root = await rootResponse.json();
  let existing;
  const folder = (Array.isArray(root) ? root : root.files || []).find(
    (f) => f.name === "Biblioteca" && f.isDirectory,
  );
  if (!folder) {
    const made = await request("/mkdir", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ name: "Biblioteca", path: "/" }),
    });
    if (!made.ok) throw fail("Não foi possível criar a pasta Biblioteca.");
  }
  const listed = await request("/api/files?path=%2FBiblioteca");
  if (!listed.ok) throw fail("Não foi possível listar Biblioteca no cartão.");
  const json = await listed.json();
  existing = new Set(
    (Array.isArray(json) ? json : json.files || []).map((f) => f.name),
  );
  let sent = 0,
    skipped = 0;
  for (let index = 0; index < files.length; index++) {
    const file = files[index];
    if (!file.name || /[\\/\x00-\x1f]/.test(file.name))
      throw fail("Nome de arquivo inválido.");
    if (existing.has(file.name)) {
      skipped++;
      onProgress(index + 1, files.length, "Já existia: " + file.name);
      continue;
    }
    const bytes =
      file.bytes instanceof Buffer ? file.bytes : await readFile(file.source);
    const sha = createHash("sha256").update(bytes).digest("hex");
    if (file.sha256 && sha !== file.sha256)
      throw fail("O arquivo mudou antes da transferência.");
    const body = new FormData();
    body.set("file", new Blob([bytes]), file.name);
    const uploaded = await request("/upload?path=%2FBiblioteca", {
      method: "POST",
      body,
    });
    if (!uploaded.ok)
      throw fail(
        "O leitor não concluiu " +
          file.name +
          ". Confira o cartão antes de tentar novamente.",
      );
    const verified = await request(
      "/download?path=" + encodeURIComponent("/Biblioteca/" + file.name),
    );
    if (!verified.ok)
      throw fail(
        "Arquivo enviado, mas a conferência no leitor falhou: " + file.name,
      );
    const actual = createHash("sha256");
    for await (const chunk of verified.body) actual.update(chunk);
    if (actual.digest("hex") !== sha)
      throw fail("A cópia no leitor não confere: " + file.name);
    sent++;
    existing.add(file.name);
    onProgress(index + 1, files.length, "Conferido: " + file.name);
  }
  return { device, sent, skipped, verified: sent };
}
export async function applyNativeStatus(
  store,
  id,
  percentage,
  initialNotes = "",
) {
  if (!Number.isFinite(percentage) || percentage <= 0) return;
  await store.update((s) => {
    const old = s.books[id];
    if (old?.status === "read") return s;
    const status = percentage >= 1 ? "read" : "reading";
    if (old?.status === status) return s;
    return {
      ...s,
      books: {
        ...s.books,
        [id]: {
          ...old,
          status,
          notes: old?.notes ?? initialNotes,
          updatedAt: nextRevision(old),
        },
      },
    };
  });
}
export class XteinkLibrary {
  constructor({
    libraryRoot,
    appRoot,
    stateFile,
    getBooks,
    getSyncConfig,
    publicUrl = "http://127.0.0.1:4317",
    localBridge = process.platform === "darwin",
  }) {
    Object.assign(this, {
      libraryRoot,
      appRoot,
      getBooks,
      getSyncConfig,
      publicUrl,
      localBridge,
    });
    this.store = new StateStore(
      stateFile || path.join(appRoot, "data/xteink.json"),
    );
    this.folder = path.join(
      libraryRoot,
      "_catalogo/dispositivos/xteink-x4-pro",
    );
    this.queue = Promise.resolve();
    this.controllers = new Map();
    this.ready = this.recover();
  }
  async recover() {
    const state = await this.store.read();
    if (
      (state.jobs || []).some((j) => ["running", "queued"].includes(j.status))
    )
      await this.store.update((s) => ({
        ...s,
        jobs: s.jobs.map((j) =>
          ["running", "queued"].includes(j.status)
            ? {
                ...j,
                status: "interrupted",
                error:
                  "O servidor reiniciou. Prepare novamente; os originais estão preservados.",
              }
            : j,
        ),
      }));
  }
  async state() {
    await this.ready;
    const s = await this.store.read();
    return {
      profile: s.profile || {
        model: "x4pro",
        variant: "unknown",
        installed: "unknown",
        version: "",
        address: "",
        received: false,
      },
      updatedAt: s.profileUpdatedAt || null,
      jobs: s.jobs || [],
      localBridge: this.localBridge,
    };
  }
  async saveProfile(value) {
    await this.ready;
    const { expectedUpdatedAt, ...p } = value;
    if (
      p.model !== "x4pro" ||
      !["unknown", "international", "chinese"].includes(p.variant) ||
      !["unknown", "stock", "crossink", "crosspoint"].includes(p.installed) ||
      typeof p.received !== "boolean" ||
      typeof p.version !== "string" ||
      p.version.length > 80 ||
      typeof p.address !== "string"
    )
      throw fail("Confira os dados do X4 Pro.");
    if (p.address) p.address = deviceAddress(p.address);
    const s = await this.store.update((s) => {
      checkRevision(
        { expectedUpdatedAt },
        { updatedAt: s.profileUpdatedAt ?? null },
      );
      return {
        ...s,
        profile: p,
        profileUpdatedAt: nextRevision({ updatedAt: s.profileUpdatedAt }),
      };
    });
    return { profile: s.profile, updatedAt: s.profileUpdatedAt };
  }
  async firmwareCatalog() {
    try {
      const c = JSON.parse(
        await readFile(
          path.join(this.folder, "firmware/proveniencia.json"),
          "utf8",
        ),
      );
      if (
        c.releases?.length === 2 &&
        c.releases.every(
          (r) =>
            ["crossink", "crosspoint"].includes(r.id) &&
            r.model === "x4pro" &&
            /^[a-zA-Z0-9._-]+\.bin$/.test(r.file) &&
            /^[a-f0-9]{64}$/.test(r.sha256) &&
            Number.isInteger(r.bytes) &&
            r.bytes > 0 &&
            r.bytes <= 16 * 1024 * 1024,
        )
      )
        return c;
    } catch {}
    return firmware;
  }
  async refreshFirmware(signal) {
    const releases = [];
    const folder = path.join(this.folder, "firmware");
    await mkdir(folder, { recursive: true });
    for (const id of ["crossink", "crosspoint"]) {
      const repo =
        id === "crossink"
          ? "uxjulia/CrossInk"
          : "crosspoint-reader/crosspoint-reader";
      const r = await fetch(
        "https://api.github.com/repos/" + repo + "/releases/latest",
        {
          headers: { accept: "application/vnd.github+json" },
          signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
        },
      );
      if (!r.ok)
        throw fail(
          "Não foi possível consultar o GitHub. Os firmwares já preparados continuam disponíveis.",
        );
      const release = selectFirmwareRelease(id, await r.json());
      const target = path.join(folder, release.file);
      const valid = await hashFile(target)
        .then((h) => h === release.sha256)
        .catch(() => false);
      if (!valid) {
        const response = await fetch(release.url, {
          signal: AbortSignal.any([signal, AbortSignal.timeout(90000)]),
        });
        if (!response.ok) throw fail("O download oficial não concluiu.");
        let total = 0;
        const chunks = [];
        for await (const chunk of response.body) {
          total += chunk.length;
          if (total > release.bytes)
            throw fail("Tamanho do firmware divergente.");
          chunks.push(chunk);
        }
        const bytes = Buffer.concat(chunks);
        if (
          bytes.length !== release.bytes ||
          bytes[0] !== 0xe9 ||
          bytes.readUInt16LE(12) !== 9 ||
          createHash("sha256").update(bytes).digest("hex") !== release.sha256
        )
          throw fail(
            "Checksum do firmware divergente. A versão preparada anteriormente foi mantida.",
          );
        await writeFile(target + ".tmp", bytes);
        await (
          await import("node:fs/promises")
        ).rename(target + ".tmp", target);
      }
      releases.push(release);
    }
    const catalog = {
      checkedAt: new Date().toISOString().slice(0, 10),
      releases,
    };
    const file = path.join(folder, "proveniencia.json");
    await writeFile(file + ".tmp", JSON.stringify(catalog, null, 2) + "\n");
    await (await import("node:fs/promises")).rename(file + ".tmp", file);
    return {
      releases: releases.map((r) => ({ name: r.name, version: r.version })),
      verified: true,
    };
  }
  async info() {
    const available = await Promise.all(
      (await this.firmwareCatalog()).releases.map(async (f) => ({
        ...f,
        ready: await hashFile(path.join(this.folder, "firmware", f.file))
          .then((h) => h === f.sha256)
          .catch(() => false),
        downloadUrl: "/api/xteink/firmware/" + f.id,
      })),
    );
    const python = path.join(this.appRoot, ".tools/xteink-venv/bin/python");
    return {
      checkedAt: (await this.firmwareCatalog()).checkedAt,
      releases: available,
      conversionReady: await (this.conversionCheck ||= execute(
        python,
        [path.join(this.appRoot, "scripts/xteink-prepare.py"), "--check"],
        { timeout: 6000 },
      )
        .then(({ stdout }) => JSON.parse(stdout).ready === true)
        .catch(() => false)),
      opds: this.publicUrl + "/opds/epub",
      localPortal: "http://127.0.0.1:4317/?dispositivo=xteink",
    };
  }
  async files(bookIds) {
    if (
      !Array.isArray(bookIds) ||
      bookIds.length > 500 ||
      bookIds.some(
        (id) =>
          typeof id !== "string" ||
          !/^(?:v[1-9]\d*|hq|zero)-[1-9]\d*$/.test(id),
      )
    )
      throw fail("Seleção de livros inválida.");
    const books = await this.getBooks();
    const files = [];
    const names = new Set();
    for (const id of [...new Set(bookIds)]) {
      const b = books.find((b) => b.id === id),
        f = b?.files.find((f) => f.format.toUpperCase() === "EPUB");
      if (!f) throw fail("Um dos livros selecionados não tem EPUB disponível.");
      const safe = await safeFile(this.libraryRoot, f.path, [
        "livros",
        "quadrinhos",
        "idiomas",
      ]);
      if (!safe || safe.bytes > 100 * 1024 * 1024)
        throw fail("Arquivo ausente ou maior que 100 MB.");
      const sha256 = await hashFile(safe.absolutePath);
      if (f.sha256 && sha256 !== f.sha256)
        throw fail(
          "O arquivo do acervo não confere. Confira sua integridade antes de copiar.",
        );
      let name = path.basename(f.path);
      if (names.has(name)) name = id + " - " + name;
      names.add(name);
      files.push({
        id,
        name,
        source: safe.absolutePath,
        bytes: safe.bytes,
        sha256,
      });
    }
    if (files.reduce((n, f) => n + f.bytes, 0) > 1536 * 1024 * 1024)
      throw fail("Selecione até 1,5 GB por pacote.");
    return files;
  }
  async probe(address) {
    if (!this.localBridge)
      throw fail(
        "Abra o painel no Mac conectado à mesma rede do leitor. O homelab não alcança o ponto de acesso do Xteink.",
        409,
      );
    const u = deviceAddress(address);
    const r = await fetch(u + "/api/status", {
      redirect: "error",
      signal: AbortSignal.timeout(6000),
    });
    if (!r.ok)
      throw fail("Abra Transferência de arquivos no leitor e confira o IP.");
    return checkDevice(await r.json());
  }
  async start(value) {
    await this.ready;
    if (!["bundle", "pdf", "wifi", "firmware"].includes(value.kind))
      throw fail("Escolha como preparar os arquivos.");
    if (
      (await this.state()).jobs.filter((j) =>
        ["queued", "running"].includes(j.status),
      ).length >= 4
    )
      throw fail("Aguarde os preparos em andamento.");
    let files = [],
      source = null,
      bookTitle = "";
    if (value.kind === "bundle" || value.kind === "wifi") {
      files = await this.files(value.bookIds);
      if (!files.length && !value.includeConfig)
        throw fail("Selecione pelo menos um EPUB.");
      if (value.kind === "wifi") {
        if (!files.length) throw fail("Selecione pelo menos um EPUB.");
        await this.probe(value.address);
      }
    }
    if (value.kind === "pdf") {
      if (
        !["fit", "width", "landscape"].includes(value.layout) ||
        (value.monochrome !== undefined &&
          !["text", "images"].includes(value.monochrome)) ||
        !Number.isInteger(value.page) ||
        value.page < 1 ||
        value.page > 2000
      )
        throw fail("Confira a página e o modo de conversão.");
      const books = await this.getBooks();
      const b = books.find((b) => b.id === value.bookId);
      const f = b?.files[value.fileIndex];
      if (f?.format !== "PDF") throw fail("Selecione um PDF do catálogo.");
      bookTitle = String(b.title || "PDF");
      source = await safeFile(this.libraryRoot, f.path, [
        "livros",
        "quadrinhos",
        "idiomas",
      ]);
      if (!source) throw fail("PDF não encontrado.");
      source.sha256 = await hashFile(source.absolutePath);
      if (f.sha256 && f.sha256 !== source.sha256)
        throw fail("O PDF não confere com o acervo.");
      if (!(await this.info()).conversionReady)
        throw fail("O conversor precisa ser preparado neste servidor.", 503);
    }
    const job = {
      id: randomUUID(),
      kind: value.kind,
      title:
        value.kind === "firmware"
          ? "Conferir firmwares estáveis"
          : value.kind === "pdf"
            ? (value.preview ? "Amostra: " : "PDF: ") + bookTitle
            : value.kind === "wifi"
              ? "Envio por Wi-Fi"
              : "Pacote para cartão",
      status: "queued",
      done: 0,
      total: files.length,
      createdAt: new Date().toISOString(),
      bookIds: files.map((f) => f.id),
      bookId: value.bookId || null,
      filename:
        value.kind === "bundle"
          ? value.includeConfig
            ? "Configuracao inicial - X4 Pro.zip"
            : "Minha biblioteca - X4 Pro.zip"
          : bookTitle.replace(/[\\/:*?"<>|]/g, " - ").slice(0, 110) +
            (value.preview ? " - amostra.xtc" : ".xtc"),
      preview: Boolean(value.preview),
      fileIndex: value.fileIndex ?? null,
      page: value.page ?? null,
      layout: value.layout || null,
      crop: value.crop !== false,
      monochrome: value.monochrome || "text",
      includeConfig: Boolean(value.includeConfig),
    };
    await this.store.update((s) => ({
      ...s,
      jobs: [job, ...(s.jobs || []).slice(0, 39)],
    }));
    const controller = new AbortController();
    this.controllers.set(job.id, controller);
    this.queue = this.queue
      .then(() => this.run(job, value, files, source, controller.signal))
      .finally(() => this.controllers.delete(job.id));
    return job;
  }
  async change(id, patch) {
    await this.store.update((s) => ({
      ...s,
      jobs: (s.jobs || []).map((j) => (j.id === id ? { ...j, ...patch } : j)),
    }));
  }
  async run(job, value, files, source, signal) {
    try {
      if (signal.aborted) throw Error("Preparo cancelado.");
      await this.change(job.id, { status: "running" });
      await mkdir(this.folder, { recursive: true, mode: 0o700 });
      if (job.kind === "firmware") {
        const result = await this.refreshFirmware(signal);
        await this.change(job.id, {
          status: "complete",
          result,
          done: 2,
          total: 2,
          message:
            result.releases.map((r) => r.name + " " + r.version).join(" · ") +
            " — SHA-256 e ESP32-S3 conferidos",
        });
        return;
      }
      if (job.kind === "wifi") {
        const result = await sendDeviceFiles(value.address, files, {
          signal,
          onProgress: (done, total, message) =>
            void this.change(job.id, { done, total, message }),
        });
        await this.change(job.id, {
          status: "complete",
          result,
          done: files.length,
        });
        return;
      }
      const output = path.join(
        this.folder,
        job.id + (job.kind === "bundle" ? ".zip" : ".xtc"),
      );
      const input = {
        kind: job.kind,
        files,
        output,
        source: source?.absolutePath,
        sourceSha256: source?.sha256,
        page: value.page || 1,
        preview: Boolean(value.preview),
        layout: value.layout || "fit",
        crop: value.crop !== false,
        monochrome: value.monochrome || "text",
        previewImage: path.join(this.folder, job.id + ".png"),
        report: path.join(this.folder, job.id + ".json"),
        instructions:
          "Minha biblioteca — Xteink X4 Pro\n\nCopie Biblioteca para o cartão ou para o modo USB Drive. Os EPUBs são cópias exatas do acervo; não os reconverta, pois a sincronização identifica os bytes.\n\nPrimeira configuracao é opcional e contém a credencial nativa de sincronização (não a senha do portal). Faça backup de .crosspoint antes de copiar os dois JSONs para .crosspoint na raiz do cartão. Não substitua wifi.json. Se já há servidores OPDS, use o painel web do leitor para adicionar este, sem trocar seu opds.json.\n\nServidor e catálogo: " +
          this.publicUrl +
          "\nOPDS: " +
          this.publicUrl +
          "/opds/epub\nNo leitor: comparação por conteúdo (Binary), servidor personalizado e sincronização ao trocar de aparelho. A posição Web ↔ Xteink é aproximada ao capítulo. PDFs em XTC são páginas fixas e têm progresso separado.\n\nFirmware: use somente o arquivo X4 Pro/ESP32-S3 correspondente; identifique a variante quando receber o aparelho. Nenhum firmware é gravado por este pacote.\n",
      };
      if (value.includeConfig) {
        const c = await this.getSyncConfig();
        input.configuration = {
          "koreader.json": {
            cfgVersion: 2,
            username: c.username,
            password: c.password,
            serverUrl: this.publicUrl,
            matchMethod: 1,
            sendMetadata: false,
            syncBehavior: 0,
          },
          "opds.json": {
            servers: [
              {
                name: "Minha biblioteca",
                url: this.publicUrl + "/opds/epub",
                username: "",
                password: "",
                filenameFormat: "author_title",
              },
            ],
          },
        };
      }
      const plan = path.join(this.folder, job.id + "-plan.json");
      await writeFile(plan, JSON.stringify(input), { mode: 0o600 });
      try {
        await new Promise((resolve, reject) => {
          const child = spawn(
            path.join(this.appRoot, ".tools/xteink-venv/bin/python"),
            [path.join(this.appRoot, "scripts/xteink-prepare.py"), plan],
            { stdio: ["ignore", "pipe", "pipe"], signal },
          );
          let buffer = "",
            errors = "";
          child.stdout.on("data", (data) => {
            buffer += data;
            const lines = buffer.split("\n");
            buffer = lines.pop();
            for (const line of lines)
              try {
                const p = JSON.parse(line);
                void this.change(job.id, { done: p.done, total: p.total });
              } catch {}
          });
          child.stderr.on("data", (d) => {
            errors = (errors + d).slice(-1800);
          });
          child.once("error", reject);
          child.once("close", (code) =>
            code === 0
              ? resolve()
              : reject(Error(errors || "Não foi possível preparar o arquivo.")),
          );
        });
      } finally {
        await unlink(plan).catch(() => {});
      }
      const result =
        job.kind === "pdf" ? JSON.parse(await readFile(input.report)) : {};
      await this.change(job.id, {
        status: "complete",
        done: job.kind === "bundle" ? files.length : result.sourcePages,
        result,
        bytes: (await stat(output)).size,
        downloadUrl: "/api/xteink/jobs/" + job.id + "/file",
        previewUrl:
          job.kind === "pdf" ? "/api/xteink/jobs/" + job.id + "/preview" : null,
      });
    } catch (error) {
      await this.change(job.id, {
        status: signal.aborted ? "cancelled" : "failed",
        error: signal.aborted
          ? "Preparo cancelado."
          : error.message.slice(0, 600),
      });
    }
  }
  async output(id, type = "file") {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw fail("Preparo não encontrado.", 404);
    const j = (await this.state()).jobs.find((j) => j.id === id);
    if (!j || j.status !== "complete" || !["bundle", "pdf"].includes(j.kind))
      throw fail("O arquivo ainda não está pronto.", 404);
    if (type === "preview" && j.kind !== "pdf")
      throw fail("Amostra indisponível.", 404);
    return path.join(
      this.folder,
      id +
        (type === "preview" ? ".png" : j.kind === "bundle" ? ".zip" : ".xtc"),
    );
  }
  async remove(id) {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw fail("Preparo não encontrado.", 404);
    const job = (await this.state()).jobs.find((j) => j.id === id);
    if (!job) throw fail("Preparo não encontrado.", 404);
    if (["queued", "running"].includes(job.status))
      throw fail("Cancele o preparo e aguarde antes de removê-lo.", 409);
    for (const suffix of [
      ".zip",
      ".zip.part",
      ".xtc",
      ".xtc.part",
      ".png",
      ".json",
      "-plan.json",
    ])
      await unlink(path.join(this.folder, id + suffix)).catch((e) => {
        if (e.code !== "ENOENT") throw e;
      });
    await this.store.update((s) => ({
      ...s,
      jobs: (s.jobs || []).filter((j) => j.id !== id),
    }));
    return { removed: true };
  }
  async cancel(id) {
    this.controllers.get(id)?.abort();
    return { cancelled: true };
  }
  async idle() {
    await this.queue;
  }
  async close() {
    for (const c of this.controllers.values()) c.abort();
    await this.queue;
  }
}
export { firmware };

export async function configureDeviceCatalog(
  address,
  catalogUrl,
  { requestFetch = fetch } = {},
) {
  const base = deviceAddress(address);
  const request = (route, init = {}) =>
    requestFetch(base + route, {
      ...init,
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
  const status = await request("/api/status");
  if (!status.ok) throw fail("O leitor não respondeu.");
  checkDevice(await status.json());
  const response = await request("/api/opds");
  if (!response.ok)
    throw fail(
      "Esta versão não permite adicionar catálogos pela rede. Use a configuração no cartão.",
    );
  const existing = await response.json();
  if (!Array.isArray(existing))
    throw fail("Formato de catálogos não reconhecido.");
  if (existing.some((s) => s.url === catalogUrl))
    return { saved: true, alreadyExists: true };
  if (existing.length >= 8)
    throw fail(
      "O leitor já tem oito catálogos. Remova um pelo próprio leitor para continuar.",
    );
  const result = await request("/api/opds", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Minha biblioteca", url: catalogUrl }),
  });
  if (!result.ok) throw fail("O leitor não salvou o catálogo.");
  return { saved: true, alreadyExists: false };
}

export function selectFirmwareRelease(id, release) {
  const base = firmware.releases.find((r) => r.id === id);
  if (
    !base ||
    release.prerelease ||
    release.draft ||
    !/^v?\d+\.\d+\.\d+$/.test(release.tag_name || "")
  )
    throw fail("A fonte não anunciou uma versão estável compatível.");
  const pattern =
    id === "crossink"
      ? /^firmware-x4-pro-v\d+\.\d+\.\d+\.bin$/
      : /^firmware-x4pro\.bin$/;
  const asset = release.assets?.find((a) => pattern.test(a.name));
  const repo =
    id === "crossink"
      ? "uxjulia/CrossInk"
      : "crosspoint-reader/crosspoint-reader";
  if (
    !asset ||
    !/^sha256:[a-f0-9]{64}$/.test(asset.digest || "") ||
    !Number.isInteger(asset.size) ||
    asset.size <= 0 ||
    asset.size > 16 * 1024 * 1024 ||
    !asset.browser_download_url?.startsWith(
      "https://github.com/" + repo + "/releases/download/",
    )
  )
    throw fail(
      "A versão não publicou um arquivo X4 Pro com checksum verificável. A versão anterior foi mantida.",
    );
  return {
    ...base,
    version: release.tag_name,
    publishedAt: release.published_at,
    releaseUrl:
      "https://github.com/" + repo + "/releases/tag/" + release.tag_name,
    url: asset.browser_download_url,
    assetFile: asset.name,
    file: id + "-" + release.tag_name + "-x4pro.bin",
    sha256: asset.digest.slice(7),
    bytes: asset.size,
  };
}
