import path from "node:path";
import { randomUUID } from "node:crypto";
import { readFile, writeFile, mkdir, readdir, rename } from "node:fs/promises";
import { spawn } from "node:child_process";
import JSZip from "jszip";
import { DOMParser } from "@xmldom/xmldom";
import { readingText, segmentText } from "../shared/text-locator.mjs";
import { StateStore } from "./state.mjs";
const fail = (message, status = 400) => {
  throw Object.assign(new Error(message), { status });
};
const voices = new Set(["kokoro-dora", "qwen-narrativa"]);
const localName = (n) => (n.localName || n.nodeName || "").toLowerCase();
const elements = (root, name) =>
  [...Array.from(root.getElementsByTagName("*"))].filter(
    (n) => localName(n) === name,
  );
export async function extractEpubIndex(absolute, fileKey) {
  const zip = await JSZip.loadAsync(await readFile(absolute));
  const parse = (text) =>
    new DOMParser({ onError: () => {} }).parseFromString(
      text,
      "application/xhtml+xml",
    );
  const entry = parse(
    await zip.file("META-INF/container.xml")?.async("string"),
  );
  const opfPath = elements(entry, "rootfile")[0]?.getAttribute("full-path");
  if (!opfPath || !zip.file(opfPath)) fail("Estrutura EPUB não reconhecida.");
  const opf = parse(await zip.file(opfPath).async("string"));
  const manifest = new Map(
    elements(opf, "item").map((item) => [item.getAttribute("id"), item]),
  );
  const spine = elements(opf, "itemref");
  if (spine.length > 2000) fail("EPUB grande demais para indexar.");
  const chapters = [],
    segments = [];
  let total = 0;
  for (let spineIndex = 0; spineIndex < spine.length; spineIndex++) {
    if (spine[spineIndex].getAttribute("linear") === "no") continue;
    const item = manifest.get(spine[spineIndex].getAttribute("idref"));
    if (!item) continue;
    const href = item.getAttribute("href");
    const entry = path.posix.normalize(
      path.posix.join(
        path.posix.dirname(opfPath),
        decodeURIComponent(href.split("#")[0]),
      ),
    );
    const zipped = zip.file(entry);
    if (!zipped) continue;
    const raw = await zipped.async("string");
    if (raw.length > 5000000) fail("Capítulo grande demais para indexar.");
    const doc = parse(raw);
    const body = elements(doc, "body")[0];
    if (!body) continue;
    const text = readingText(body);
    const heading = ["h1", "h2", "h3"]
      .flatMap((name) => elements(doc, name))
      .find((n) => readingText(n));
    const title = heading
      ? readingText(heading).slice(0, 200)
      : "Seção " + (spineIndex + 1);
    chapters.push({
      spineIndex,
      href,
      title,
      characters: text.length,
      start: total,
    });
    for (const part of segmentText(text)) {
      segments.push({
        index: segments.length,
        spineIndex,
        href,
        chapter: title,
        charStart: part.start,
        charEnd: part.end,
        globalStart: total + part.start,
        globalEnd: total + part.end,
        text: part.text,
      });
    }
    total += text.length;
  }
  if (!segments.length)
    fail(
      "Não há texto extraível neste EPUB. Livros digitalizados e DRM precisam de outra edição.",
    );
  return { version: 1, fileKey, totalCharacters: total, chapters, segments };
}
export class AudioLibrary {
  constructor(
    appRoot,
    { dataRoot = path.join(appRoot, "data/audio"), qualityFile } = {},
  ) {
    this.root = dataRoot;
    this.sampleRoot = path.join(appRoot, "data/audio/samples");
    this.appRoot = appRoot;
    this.quality = new StateStore(
      qualityFile || path.join(this.root, "quality.json"),
    );
    this.jobs = new Map();
    this.queue = Promise.resolve();
  }
  async samples() {
    const quality = await this.quality.read();
    const result = [];
    for (const id of voices) {
      try {
        const sample = JSON.parse(
          await readFile(path.join(this.sampleRoot, id + ".json"), "utf8"),
        );
        await readFile(path.join(this.sampleRoot, id + ".wav"));
        result.push({
          ...sample,
          approved: quality.books[id]?.approved === true,
          review: quality.books[id] || null,
          url: "/api/audio/samples/" + id + ".wav",
        });
      } catch {}
    }
    return result;
  }
  async approve(id, value) {
    if (
      !voices.has(id) ||
      typeof value !== "boolean" ||
      !(await this.samples()).some((s) => s.id === id)
    )
      fail("Amostra de voz indisponível.");
    await this.quality.update((state) => ({
      ...state,
      books: {
        ...state.books,
        [id]: { approved: value, reviewedAt: new Date().toISOString() },
      },
    }));
  }
  async index(file, absolute, fileKey) {
    const folder = path.join(this.root, "books", fileKey);
    await mkdir(folder, { recursive: true });
    const target = path.join(folder, "index.json");
    let index;
    try {
      index = JSON.parse(await readFile(target, "utf8"));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      index = await extractEpubIndex(absolute, fileKey);
      const temp = target + "." + randomUUID() + ".tmp";
      await writeFile(temp, JSON.stringify(index));
      await rename(temp, target);
    }
    return index;
  }
  async get(file, absolute, fileKey, voice = "kokoro-dora") {
    if (!voices.has(voice)) fail("Voz desconhecida.");
    const index = await this.index(file, absolute, fileKey);
    const folder = path.join(this.root, "books", fileKey, voice);
    const ready = new Map();
    for (const name of await readdir(folder).catch(() => [])) {
      if (!/^\d+\.json$/.test(name)) continue;
      try {
        const item = JSON.parse(
          await readFile(path.join(folder, name), "utf8"),
        );
        ready.set(Number(name.slice(0, -5)), item);
      } catch {}
    }
    return {
      ...index,
      voice,
      segments: index.segments.map((s) => ({
        ...s,
        ...(ready.get(s.index) || {}),
        ready: ready.has(s.index),
      })),
      job: this.jobs.get(fileKey + ":" + voice) || null,
    };
  }
  async prepare(file, absolute, fileKey, voice, start = 0) {
    if (file.language && !file.language.startsWith("pt"))
      fail(
        "Os perfis disponíveis foram preparados em português. A narração deste idioma ficará para um perfil validado específico.",
        409,
      );
    if (
      !(await this.samples()).some(
        (sample) => sample.id === voice && sample.approved,
      )
    )
      fail(
        "Avalie e aprove uma amostra de voz antes de gerar um audiobook.",
        409,
      );
    const key = fileKey + ":" + voice;
    const running = this.jobs.get(key);
    if (running?.status === "queued" || running?.status === "running")
      return running;
    const index = await this.index(file, absolute, fileKey);
    const existing = this.jobs.get(key);
    if (existing?.status === "queued" || existing?.status === "running")
      return existing;
    if (!Number.isInteger(start) || start < 0 || start >= index.segments.length)
      fail("Trecho de áudio inválido.");
    const folder = path.join(this.root, "books", fileKey, voice);
    await mkdir(folder, { recursive: true });
    return this.enqueue(
      key,
      { voice, segments: index.segments.slice(start, start + 8), folder },
      { start, requested: Math.min(8, index.segments.length - start) },
    );
  }
  enqueue(key, job, info = {}) {
    const state = {
      status: "queued",
      action: job.alignmentOnly ? "align" : "generate",
      ...info,
      error: null,
    };
    this.jobs.set(key, state);
    this.queue = this.queue
      .catch(() => {})
      .then(async () => {
        state.status = "running";
        const jobFile = path.join(job.folder, "job.json");
        await writeFile(jobFile, JSON.stringify(job));
        await new Promise((resolve, reject) => {
          const child = spawn(
            process.env.BIBLIOTECA_AUDIO_PYTHON ||
              path.join(this.appRoot, ".tools/audio-venv/bin/python"),
            [path.join(this.appRoot, "scripts/audio-worker.py"), jobFile],
            {
              stdio: ["ignore", "ignore", "pipe"],
              env: {
                ...process.env,
                PHONEMIZER_ESPEAK_LIBRARY:
                  process.env.PHONEMIZER_ESPEAK_LIBRARY ||
                  (process.platform === "darwin"
                    ? "/opt/homebrew/lib/libespeak-ng.dylib"
                    : "libespeak-ng.so.1"),
              },
            },
          );
          let errors = "";
          child.stderr.on("data", (chunk) => {
            errors = (errors + chunk).slice(-4000);
          });
          child.once("error", reject);
          child.once("close", (code) =>
            code === 0
              ? resolve()
              : reject(
                  new Error(
                    errors.slice(-600) || "Preparação de áudio interrompida.",
                  ),
                ),
          );
        });
        state.status = "ready";
      })
      .catch((error) => {
        state.status = "error";
        state.error = error.message;
      });
    return state;
  }
  async align(file, absolute, fileKey, voice, start = 0) {
    if (!voices.has(voice)) fail("Voz desconhecida.");
    const key = fileKey + ":" + voice;
    const running = this.jobs.get(key);
    if (running?.status === "queued" || running?.status === "running")
      return running;
    const data = await this.get(file, absolute, fileKey, voice);
    if (!Number.isInteger(start) || start < 0 || start >= data.segments.length)
      fail("Trecho de áudio inválido.");
    const segments = data.segments
      .slice(start, start + 16)
      .filter((s) => s.ready && s.alignmentVersion !== 1);
    if (!segments.length) return { status: "ready", action: "align" };
    return this.enqueue(
      key,
      {
        voice,
        segments,
        folder: path.join(this.root, "books", fileKey, voice),
        alignmentOnly: true,
      },
      { start, requested: segments.length },
    );
  }
}
