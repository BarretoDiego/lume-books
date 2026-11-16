import { readFile, writeFile, readdir } from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
export default function pwa() {
  let out;
  return {
    name: "biblioteca-offline",
    apply: "build",
    configResolved(config) {
      out = path.resolve(config.root, config.build.outDir);
    },
    async closeBundle() {
      const assets = (await readdir(path.join(out, "assets")))
        .filter((n) => /\.(js|css|woff2)$/.test(n))
        .map((n) => "/assets/" + n);
      const shell = [
        "/index.html",
        "/manifest.webmanifest",
        "/favicon.svg",
        "/icons/icon-192.png",
        "/icons/icon-512.png",
        "/icons/maskable-512.png",
        "/icons/apple-touch-icon.png",
        "/fonts/Lora.woff2",
        "/fonts/SourceSans.woff2",
        ...assets,
      ];
      const hash = createHash("sha256");
      for (const file of shell)
        hash.update(await readFile(path.join(out, file.slice(1))));
      const template = await readFile(
        new URL("./service-worker-template.js", import.meta.url),
        "utf8",
      );
      await writeFile(
        path.join(out, "sw.js"),
        template
          .replace("__VERSION__", hash.digest("hex").slice(0, 16))
          .replace("__PRECACHE__", JSON.stringify(shell)),
      );
    },
  };
}
