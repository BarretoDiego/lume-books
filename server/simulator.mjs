import path from "node:path";
import { readFile, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import manifest from "./simulator-runtime.json" with { type: "json" };
export const isolatedHeaders = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
  "Cross-Origin-Resource-Policy": "same-origin",
};
export async function simulatorAsset(appRoot, relative) {
  const entry = manifest.files.find((f) => f.path === relative);
  if (!entry) return null;
  const file = path.join(appRoot, "data/simulator-runtime", entry.path);
  try {
    const s = await stat(file);
    if (s.size !== entry.bytes) return null;
    const bytes = await readFile(file);
    if (createHash("sha256").update(bytes).digest("hex") !== entry.sha256)
      return null;
    return file;
  } catch {
    return null;
  }
}
export async function simulatorInfo(appRoot) {
  const files = await Promise.all(
    manifest.files.map((f) => simulatorAsset(appRoot, f.path)),
  );
  return {
    project: manifest.project,
    preparedAt: manifest.preparedAt,
    builds: manifest.builds.map((b) => ({
      ...b,
      ready: manifest.files
        .filter((f) => f.path.startsWith(b.id + "/"))
        .every((f) => files[manifest.files.indexOf(f)]),
    })),
    files: manifest.files,
    simulation: true,
    physicalHardware: false,
  };
}
