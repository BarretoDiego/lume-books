import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import os from "node:os";
import path from "node:path";
import { XteinkLibrary } from "./xteink.mjs";
const exec = promisify(execFile);
test("PDF conversion produces a structurally readable 480x800 XTC and leaves the source PDF unchanged", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "xteink-pdf-"));
  const appRoot = path.resolve(".");
  await exec(path.join(appRoot, ".tools/xteink-venv/bin/python"), [
    "-c",
    "from pypdf import PdfWriter; import sys; w=PdfWriter();w.add_blank_page(width=595,height=842);w.write(sys.argv[1])",
    path.join(root, "fixture.pdf"),
  ]);
  const before = await readFile(path.join(root, "fixture.pdf"));
  const { mkdir } = await import("node:fs/promises");
  await mkdir(path.join(root, "livros"));
  await writeFile(path.join(root, "livros/fixture.pdf"), before);
  const m = new XteinkLibrary({
    libraryRoot: root,
    appRoot,
    stateFile: path.join(root, "device.json"),
    getBooks: async () => [
      { id: "v9-1", files: [{ format: "PDF", path: "livros/fixture.pdf" }] },
    ],
  });
  try {
    const job = await m.start({
      kind: "pdf",
      bookId: "v9-1",
      fileIndex: 0,
      page: 1,
      preview: true,
      layout: "fit",
      crop: true,
    });
    await m.idle();
    const j = (await m.state()).jobs.find((x) => x.id === job.id);
    assert.equal(j.status, "complete", j.error);
    assert.equal(j.monochrome, "text");
    const b = await readFile(await m.output(job.id));
    assert.equal(b.toString("ascii", 0, 4), "XTC\0");
    assert.equal(b.readUInt16LE(6), 1);
    assert.equal(Number(b.readBigUInt64LE(24)), 56);
    const offset = Number(b.readBigUInt64LE(56));
    assert.equal(offset, 72);
    assert.equal(b.readUInt16LE(68), 480);
    assert.equal(b.readUInt16LE(70), 800);
    assert.equal(b.toString("ascii", offset, offset + 4), "XTG\0");
    assert.equal(b.readUInt32LE(offset + 10), 48000);
    assert.equal(b.length, 72 + 22 + 48000);
    assert.equal(
      (await readFile(await m.output(job.id, "preview"))).toString("hex", 0, 8),
      "89504e470d0a1a0a",
    );
    assert.deepEqual(
      await readFile(path.join(root, "livros/fixture.pdf")),
      before,
    );
  } finally {
    await m.close();
    await rm(root, { recursive: true });
  }
});
