import path from "node:path";
import { mkdir, writeFile, readFile, rename } from "node:fs/promises";
import { createHash } from "node:crypto";
import catalog from "../server/xteink-firmware.json" with { type: "json" };
const folder = path.resolve(
  import.meta.dirname,
  "../../_catalogo/dispositivos/xteink-x4-pro/firmware",
);
await mkdir(folder, { recursive: true });
for (const item of catalog.releases) {
  let bytes = await readFile(path.join(folder, item.file)).catch(() => null);
  if (
    !bytes ||
    createHash("sha256").update(bytes).digest("hex") !== item.sha256
  ) {
    const r = await fetch(item.url, { signal: AbortSignal.timeout(90000) });
    if (!r.ok) throw Error("Falha no download oficial: " + item.name);
    bytes = Buffer.from(await r.arrayBuffer());
    if (
      bytes.length !== item.bytes ||
      bytes[0] !== 0xe9 ||
      bytes.readUInt16LE(12) !== 9 ||
      createHash("sha256").update(bytes).digest("hex") !== item.sha256
    )
      throw Error("Checksum do firmware não confere.");
    const tmp = path.join(folder, item.file + ".tmp");
    await writeFile(tmp, bytes);
    await rename(tmp, path.join(folder, item.file));
  }
  console.log(item.name, item.version, "X4 Pro/ESP32-S3", "SHA-256 OK");
}
await writeFile(
  path.join(folder, "proveniencia.json"),
  JSON.stringify(catalog, null, 2) + "\n",
);
