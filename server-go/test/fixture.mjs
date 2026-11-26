// Synthetic Lume Books installation used by the parity harness and the
// benchmark: an application root (package.json, dist, data) and a library
// root (books, catalog, covers, packages) with personal state.
import { cp, mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import path from "node:path";
import JSZip from "jszip";

import { passwordConfiguration } from "../../server/web-auth.mjs";

export const webPassword = "synthetic-web-password";
export const account = { username: "fixture-reader", password: "synthetic-native-password" };

export function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

const chapter = (title, body) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>${title}</title><style>p{}</style></head>
<body>${body}</body></html>`;

export async function epub(chapters) {
  const zip = new JSZip();
  zip.file("mimetype", "application/epub+zip");
  zip.file("META-INF/container.xml", `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`);
  const items = chapters.map((_, i) => `<item id="c${i}" href="Text/c%20${i}.xhtml#top" media-type="application/xhtml+xml"/>`).join("");
  const spine = chapters.map((c, i) => `<itemref idref="c${i}"${c.linear === false ? ' linear="no"' : ""}/>`).join("");
  zip.file("OEBPS/content.opf", `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata/><manifest>${items}</manifest><spine>${spine}<itemref idref="missing"/></spine></package>`);
  chapters.forEach((c, i) => zip.file(`OEBPS/Text/c ${i}.xhtml`, chapter(c.title || "x", c.body)));
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

const long = (seed) => Array.from({ length: 40 }, (_, i) => `Frase ${seed}-${i} com acentuação, “aspas” e pontuação; segue texto${i % 7 ? "" : "!"}`).join(" ") + ".";

/** Writes the fixture under root and returns its layout. */
export async function writeFixture(root, { books = 6 } = {}) {
  const appRoot = path.join(root, "app");
  const libraryRoot = path.join(root, "acervo");
  const stateFile = path.join(appRoot, "data", "estado.json");
  for (const dir of ["dist/assets", "data/audio/samples", "public/covers", "data/simulator-runtime"]) await mkdir(path.join(appRoot, dir), { recursive: true });
  for (const dir of ["livros/sub", "quadrinhos", "idiomas", "_catalogo/capas", "_catalogo/pacotes"]) await mkdir(path.join(libraryRoot, dir), { recursive: true });
  await writeFile(path.join(appRoot, "package.json"), JSON.stringify({ name: "fixture", version: "9.8.7" }));
  await writeFile(path.join(appRoot, "dist/index.html"), "<!doctype html><title>Lume Books fixture</title>");
  await writeFile(path.join(appRoot, "dist/assets/app.js"), "console.log('fixture');\n".repeat(200));
  await writeFile(path.join(appRoot, "dist/sw.js"), "self.addEventListener('fetch',()=>{});");
  await writeFile(path.join(appRoot, "dist/manifest.webmanifest"), JSON.stringify({ name: "Lume" }));
  await writeFile(path.join(appRoot, "dist/.hidden"), "hidden");
  await writeFile(path.join(appRoot, "public/covers/v1-1.jpg"), Buffer.alloc(2048, 7));
  await writeFile(path.join(appRoot, "data/capas.json"), JSON.stringify({
    "v1-1": { file: "public/covers/v1-1.jpg", checkedAt: "2026-11-01", source: "Open Library", sourceUrl: "https://openlibrary.org/x", matched: true,
      originalWidth: 400, originalHeight: 600, crop: { x: 0, y: 0, width: 400, height: 500 } },
    "v1-3": { file: "public/covers/missing.jpg", matched: true, bibliographicUrl: "https://example.org/b" },
  }));
  await writeFile(path.join(appRoot, "data/metadata.json"), JSON.stringify({ version: 1, books: { "v1-1": { isbn: "978-0" } } }));
  await writeFile(path.join(appRoot, "data/zero-offline-packages.json"), JSON.stringify({ all: { bytes: 10 } }));
  await writeFile(path.join(appRoot, "data/audio/samples/kokoro-dora.json"), JSON.stringify({ id: "kokoro-dora", label: "Dora" }));
  await writeFile(path.join(appRoot, "data/audio/samples/kokoro-dora.wav"), Buffer.alloc(4096, 1));
  await writeFile(path.join(appRoot, "data/audio/samples/qwen-narrativa.json"), JSON.stringify({ id: "qwen-narrativa", label: "Qwen" }));
  await writeFile(path.join(appRoot, "data/audio/samples/qwen-narrativa.wav"), Buffer.alloc(4096, 2));

  const catalog = [];
  const items = [];
  for (let i = 1; i <= books; i++) {
    const id = `v1-${i}`;
    catalog.push({ id, volume: 1, title: `Obra de Teste Número ${i}${i === 2 ? ": Subtítulo" : ""}`, author: i % 2 ? "Autora Fictícia" : "Autor Exemplar",
      category: "Literatura", initialStatus: i === 4 ? "reading" : undefined, initialNotes: i === 1 ? "Notas iniciais" : "",
      sources: i === 1 ? ["https://WWW.Example.org:443/a/./b/../c?x=1", { url: "http://exemplo.com.br", label: "Exemplo" }] : [],
      areas: i === 3 ? ["Prosa", "Prosa", " "] : undefined, language: i === 5 ? "en" : "pt", edition: { publisher: "Ed", year: 2001 } });
    const name = `livros/Obra ${i}.epub`;
    await writeFile(path.join(libraryRoot, name), await epub([
      { title: "Capítulo", body: `<h2>Capítulo ${i}&nbsp;um</h2><p>${long(i)}</p><script>oculto()</script><div data-reader-skip="true">pular</div><p>a&amp;b &unknown; ç 😀<br/>linha<![CDATA[ dados ]]></p>` },
      { body: `<section><p>${long(i + 100)}</p><ul><li>item</li><li>outro</li></ul></section>`, linear: i === 2 ? false : true },
      { body: `<p>${"palavra ".repeat(120)}</p>` },
    ]));
    items.push({ id, path: name, ...(i === 1 ? { coverPath: "_catalogo/capas/v1-1.png", quality: { conversionKind: "pdf-to-epub", totalParts: 2, pageStart: 1, pageEnd: 50, sourcePages: 100 }, sourceCoverage: "partial", sha256: "a".repeat(64) } : {}) });
  }
  await writeFile(path.join(libraryRoot, "livros/Documento.pdf"), Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(30000, 3)]));
  items.push({ id: "v1-2", path: "livros/Documento.pdf", language: "pt-BR", license: "CC-BY" });
  await writeFile(path.join(libraryRoot, "livros/sub/Obra de Teste Numero 6 Autor Exemplar.epub"), await epub([{ body: "<p>scan</p>" }]));
  await writeFile(path.join(libraryRoot, "_catalogo/capas/v1-1.png"), Buffer.alloc(1024, 9));
  await writeFile(path.join(libraryRoot, "_catalogo/pacotes/biblioteca-zero-all.zip"), Buffer.alloc(50000, 4));
  catalog.push({ id: "hq-1", volume: "hq", title: "Quadrinho", author: "Desenhista", sourceVolume: 1 });
  catalog.push({ id: "zero-1", volume: "technical", title: "Manual técnico", author: "Equipe" });
  await writeFile(path.join(libraryRoot, "_catalogo/biblioteca-unificada.json"), JSON.stringify({
    version: 1, books: catalog,
    volumeDefinitions: [{ volume: 1, label: " Volume Um ", subtitle: "Fundamentos" }],
    volumeMemberships: { "v1-3": [2] },
    sourceMappings: [{ id: "v1-1", sourceId: "S1", title: "Antigo" }],
    routes: [{ id: "nordeste", title: "Nordeste", bookIds: ["v1-1", "v1-2"], stages: [{ order: 2, title: "B", bookIds: ["v1-2"] }, { order: 1, title: "A", bookIds: ["v1-1"], rationale: " r " }] },
      { id: "ignored", title: "x", bookIds: [], stages: [] }],
    technicalGuide: [{ title: "Guia" }],
  }));
  await writeFile(path.join(libraryRoot, "_catalogo/downloads.json"), JSON.stringify({ items }));
  await writeFile(path.join(libraryRoot, "_catalogo/importados-web.json"), JSON.stringify({ books: [{ id: "v2-1", volume: 2, title: "Importado", author: "Pessoa" }], items: [] }));

  await writeFile(stateFile, JSON.stringify({ version: 1, updatedAt: "2026-11-20T10:00:00.000Z", books: { "v1-3": { status: "owned", notes: "nota pessoal", updatedAt: "2026-11-20T10:00:00.000Z" } } }, null, 2));
  await writeFile(stateFile + ".sync-config.json", JSON.stringify({ version: 1, ...account, createdAt: "2026-11-01T00:00:00.000Z", webAccess: await passwordConfiguration(webPassword) }), { mode: 0o600 });
  await writeFile(stateFile + ".leitura.json", JSON.stringify({ version: 1, source: "biblioteca-reader", updatedAt: null, settings: { fontSize: 22 }, settingsUpdatedAt: "2026-11-20T10:00:00.000Z", books: {} }));
  return { appRoot, libraryRoot, stateFile };
}

/** Copies a written fixture so each server mutates its own state. */
export async function copyFixture(source, target) {
  await cp(source, target, { recursive: true });
  return { appRoot: path.join(target, "app"), libraryRoot: path.join(target, "acervo"), stateFile: path.join(target, "app", "data", "estado.json") };
}
