import { readFile, mkdir, writeFile, rename } from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import manifest from "../server/simulator-runtime.json" with { type: "json" };
const folder = path.resolve(import.meta.dirname, "../data/simulator-runtime");
await mkdir(folder, { recursive: true });
for (const f of manifest.files) {
  const target = path.join(folder, f.path);
  await mkdir(path.dirname(target), { recursive: true });
  let bytes = await readFile(target).catch(() => null);
  if (!bytes || createHash("sha256").update(bytes).digest("hex") !== f.sha256) {
    const r = await fetch(f.url, { signal: AbortSignal.timeout(90000) });
    if (!r.ok) throw Error("Download failed: " + f.path);
    bytes = Buffer.from(await r.arrayBuffer());
    if (
      bytes.length !== f.bytes ||
      createHash("sha256").update(bytes).digest("hex") !== f.sha256
    )
      throw Error("Checksum diverges: " + f.path);
    await writeFile(target + ".part", bytes);
    await rename(target + ".part", target);
  }
  console.log(f.path, "SHA-256 OK");
}
await writeFile(
  path.join(folder, "manifest.json"),
  JSON.stringify(manifest, null, 2) + "\n",
);
