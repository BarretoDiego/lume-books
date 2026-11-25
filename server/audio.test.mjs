import test from "node:test";
import assert from "node:assert/strict";
import JSZip from "jszip";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { extractEpubIndex, AudioLibrary } from "./audio.mjs";
import { segmentText } from "../shared/text-locator.mjs";
test("sentence segments preserve text ranges and chapter positions without skipping words", () => {
  const text =
    "Um início. " +
    "Uma frase curta para testar o marcador. ".repeat(30).trim();
  const parts = segmentText(text);
  assert.ok(parts.length > 1);
  for (const part of parts)
    assert.equal(text.slice(part.start, part.end), part.text);
  assert.equal(
    parts
      .map((p) => p.text)
      .join(" ")
      .replace(/\s+/g, " "),
    text,
  );
});
test("EPUB audio index follows spine order, ignores scripts and maps each segment to its chapter", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "audio-index-"));
  try {
    const zip = new JSZip();
    zip.file(
      "META-INF/container.xml",
      '<container><rootfiles><rootfile full-path="OEBPS/book.opf"/></rootfiles></container>',
    );
    zip.file(
      "OEBPS/book.opf",
      '<package><manifest><item id="b" href="b.xhtml"/><item id="a" href="a.xhtml"/></manifest><spine><itemref idref="a"/><itemref idref="b"/></spine></package>',
    );
    zip.file(
      "OEBPS/a.xhtml",
      "<html><head><title>Sem voz</title></head><body><h1>Primeiro</h1><p>Olá <em>mundo</em>.</p><script>segredo</script></body></html>",
    );
    zip.file(
      "OEBPS/b.xhtml",
      "<html><body><h1>Segundo</h1><p>Outra página.</p></body></html>",
    );
    const file = path.join(root, "book.epub");
    await writeFile(file, await zip.generateAsync({ type: "nodebuffer" }));
    const index = await extractEpubIndex(file, "test");
    assert.equal(index.chapters[0].title, "Primeiro");
    assert.equal(index.chapters[1].title, "Segundo");
    assert.equal(index.segments[0].text, "Primeiro Olá mundo.");
    assert.equal(index.segments[1].globalStart, index.chapters[1].start);
    const lib = new AudioLibrary(root);
    await assert.rejects(
      () => lib.prepare({}, file, "test", "kokoro-dora", 0),
      /aprove uma amostra/,
    );
  } finally {
    await rm(root, { recursive: true });
  }
});

test("audio skips non-linear facsimiles and their navigation without changing spine indexes", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "audio-facsimile-"));
  try {
    const zip = new JSZip();
    zip.file(
      "META-INF/container.xml",
      '<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>',
    );
    zip.file(
      "book.opf",
      '<package><manifest><item id="a" href="a.xhtml"/><item id="page" href="page.xhtml"/><item id="b" href="b.xhtml"/></manifest><spine><itemref idref="a"/><itemref idref="page" linear="no"/><itemref idref="b"/></spine></package>',
    );
    zip.file(
      "a.xhtml",
      '<html><body><nav data-reader-skip="true">Ver página original</nav><p>Primeiro texto.</p></body></html>',
    );
    zip.file(
      "page.xhtml",
      '<html><body><a>Voltar ao texto</a><img src="x.jpg"/></body></html>',
    );
    zip.file("b.xhtml", "<html><body><p>Segundo texto.</p></body></html>");
    const file = path.join(root, "book.epub");
    await writeFile(file, await zip.generateAsync({ type: "nodebuffer" }));
    const index = await extractEpubIndex(file, "conversion");
    assert.deepEqual(
      index.chapters.map((c) => c.spineIndex),
      [0, 2],
    );
    assert.deepEqual(
      index.segments.map((s) => s.text),
      ["Primeiro texto.", "Segundo texto."],
    );
  } finally {
    await rm(root, { recursive: true });
  }
});

test("a fila Kokoro expõe falha do worker e mantém o texto disponível para leitura", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "audio-worker-contract-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const previousPython = process.env.BIBLIOTECA_AUDIO_PYTHON;
  process.env.BIBLIOTECA_AUDIO_PYTHON = path.join(root, "python-nao-instalado");
  t.after(() => {
    if (previousPython === undefined) delete process.env.BIBLIOTECA_AUDIO_PYTHON;
    else process.env.BIBLIOTECA_AUDIO_PYTHON = previousPython;
  });
  const { mkdir } = await import("node:fs/promises");
  const library = new AudioLibrary(root);
  await mkdir(library.sampleRoot, { recursive: true });
  await writeFile(path.join(library.sampleRoot, "kokoro-dora.json"), JSON.stringify({ id: "kokoro-dora" }));
  await writeFile(path.join(library.sampleRoot, "kokoro-dora.wav"), "local sample fixture");
  await library.approve("kokoro-dora", true);

  const zip = new JSZip();
  zip.file("META-INF/container.xml", '<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>');
  zip.file("book.opf", '<package><manifest><item id="ch1" href="chapter.xhtml"/></manifest><spine><itemref idref="ch1"/></spine></package>');
  zip.file("chapter.xhtml", "<html><body><p>Capítulo ainda disponível para leitura.</p></body></html>");
  const absolute = path.join(root, "livro.epub");
  await writeFile(absolute, await zip.generateAsync({ type: "nodebuffer" }));

  const edition = { language: "pt" };
  const voice = "kokoro-dora";
  await assert.rejects(() => library.prepare(edition, absolute, "fixture", voice, 1), { status: 400 });
  const queued = await library.prepare(edition, absolute, "fixture", voice, 0);
  assert.equal(queued.requested, 1);
  await library.queue;
  const loaded = await library.get(edition, absolute, "fixture", voice);
  assert.equal(loaded.job.status, "error");
  assert.match(loaded.job.error, /ENOENT/);
  assert.equal(loaded.segments[0].ready, false);
  assert.equal(loaded.segments[0].text, "Capítulo ainda disponível para leitura.");
});
