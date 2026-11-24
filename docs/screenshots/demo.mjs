import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import JSZip from "jszip";
import { createApp } from "../../server/index.mjs";

const root = await mkdtemp(path.join(tmpdir(), "biblioteca-capturas-"));
await mkdir(path.join(root, "_catalogo"));
await mkdir(path.join(root, "livros"));

const titles = [
  "Atlas das marés", "O jardim das nuvens", "Cartas de uma ilha",
  "Caderno das estações", "A ponte de vidro", "Roteiro das estrelas",
];
const books = titles.map((title, index) => ({
  id: `v1-${index + 9901}`,
  number: index + 9901,
  volume: 1,
  title,
  author: ["Lia Vale", "Rui Prado", "Nina Luz"][index % 3],
  language: "pt",
  initialStatus: "pending",
}));

const zip = new JSZip();
zip.file("mimetype", "application/epub+zip", { compression: "STORE" });
zip.file("META-INF/container.xml", '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>');
const chapters = ["A enseada", "O farol", "A volta"];
zip.file("book.opf", `<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">atlas-demo</dc:identifier><dc:title>Atlas das marés</dc:title><dc:language>pt</dc:language></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>${chapters.map((_, i) => `<item id="c${i}" href="c${i}.xhtml" media-type="application/xhtml+xml"/>`).join("")}</manifest><spine>${chapters.map((_, i) => `<itemref idref="c${i}"/>`).join("")}</spine></package>`);
zip.file("nav.xhtml", `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Sumário</title></head><body><nav epub:type="toc"><ol>${chapters.map((title, i) => `<li><a href="c${i}.xhtml">${title}</a></li>`).join("")}</ol></nav></body></html>`);
for (const [i, title] of chapters.entries()) {
  zip.file(`c${i}.xhtml`, `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>${title}</title></head><body><h1>${title}</h1><p>A primeira maré da manhã deixou uma linha de conchas junto às pedras. Lia abriu o caderno e marcou o caminho que a água fizera durante a noite.</p><p>No alto, o farol ainda piscava. Entre a areia e a longa sombra da torre, os barcos voltavam devagar, trazendo o som dos remos e das primeiras conversas do dia.</p></body></html>`);
}
const catalogFile = path.join(root, "_catalogo", "biblioteca-unificada.json");
await writeFile(catalogFile, JSON.stringify({ version: 1, books }));
await writeFile(path.join(root, "livros", "atlas.epub"), await zip.generateAsync({ type: "nodebuffer" }));
await writeFile(path.join(root, "_catalogo", "downloads.json"), JSON.stringify({
  version: 1,
  items: [{ id: "v1-9901", path: "livros/atlas.epub" }],
}));

const app = await createApp({
  libraryRoot: root,
  catalogFile,
  stateFile: path.join(root, "estado.json"),
  publicUrl: "",
  port: Number(process.env.PORT || 0),
});
console.log(`Capturas: ${app.url}/?acervo=livros&visualizacao=shelf`);
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, async () => {
    await app.close();
    await rm(root, { recursive: true, force: true });
  });
}
