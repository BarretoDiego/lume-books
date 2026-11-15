import { readFile, writeFile, mkdir } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { createHash } from "node:crypto";
const run = promisify(execFile),
  root = path.resolve(".");
const books = JSON.parse(await readFile("data/zero-covers-input.json"));
await mkdir("design/zero-covers-local", { recursive: true });
const files = books
  .filter((b) => b.files.some((f) => f.format === "PDF"))
  .map((b) => ({ book: b, file: b.files.find((f) => f.format === "PDF") }));
const report = [];
for (let start = 0; start < files.length; start += 4) {
  const group = await Promise.allSettled(
    files.slice(start, start + 4).map(async ({ book, file }) => {
      const dest = path.resolve("design/zero-covers-local", book.id);
      await run(
        "/opt/homebrew/bin/pdftoppm",
        [
          "-f",
          "1",
          "-l",
          "1",
          "-singlefile",
          "-scale-to",
          "1100",
          "-jpeg",
          "-jpegopt",
          "quality=92",
          path.resolve("..", file.path),
          dest,
        ],
        { timeout: 60000, maxBuffer: 20000 },
      );
      return {
        id: book.id,
        title: book.title,
        file: file.path,
        image: dest + ".jpg",
        sourceUrl: file.sourceUrl,
      };
    }),
  );
  for (const result of group) {
    if (result.status === "fulfilled") report.push(result.value);
    else throw result.reason;
  }
}
await writeFile("data/zero-covers-local.json", JSON.stringify(report, null, 2));
const personal = [
  "data/estado.json",
  "data/leitura.json",
  "data/estado.json.sync.json",
  "data/audio/quality.json",
];
const hashes = {};
for (const p of personal)
  hashes[p] = createHash("sha256")
    .update(await readFile(p))
    .digest("hex");
await writeFile(
  "data/antes-capas-zero-hashes.json",
  JSON.stringify(hashes, null, 2),
);
console.log({ rendered: report.length });
