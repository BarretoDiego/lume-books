import { readFile, writeFile, mkdir, rename } from "node:fs/promises";
import path from "node:path";
import { passwordConfiguration } from "../server/web-auth.mjs";
const position = process.argv.indexOf("--file");
const file = path.resolve(
  position >= 0
    ? process.argv[position + 1]
    : "data/estado.json.sync-config.json",
);
if (process.stdin.isTTY) {
  process.stderr.write(
    "Envie a nova senha pela entrada padrão. Ela não será exibida nem aceita como argumento.\n",
  );
  process.exit(1);
}
let secret = "";
for await (const chunk of process.stdin) {
  secret += chunk;
  if (Buffer.byteLength(secret) > 2048) throw Error("Senha grande demais.");
}
secret = secret.replace(/\r?\n$/, "");
const current = JSON.parse(await readFile(file, "utf8"));
const webAccess = await passwordConfiguration(secret);
secret = "";
const backup = path.join(
  path.dirname(file),
  "backups",
  "sync-config-before-web-" + Date.now() + ".json",
);
await mkdir(path.dirname(backup), { recursive: true });
await writeFile(backup, JSON.stringify(current, null, 2) + "\n", {
  mode: 0o600,
  flag: "wx",
});
const temp = file + ".web-access.tmp";
await writeFile(
  temp,
  JSON.stringify({ ...current, webAccess }, null, 2) + "\n",
  { mode: 0o600 },
);
await rename(temp, file);
console.log(
  "Senha web configurada com hash. A conta de sincronização foi preservada. Reinicie o serviço para aplicar.",
);
