import { mkdir, readFile, writeFile, rename } from "node:fs/promises";
import path from "node:path";
import { statuses } from "./catalog.mjs";

export class StateStore {
  constructor(file) {
    this.file = file;
    this.queue = Promise.resolve();
  }
  async read() {
    try {
      const data = JSON.parse(await readFile(this.file, "utf8"));
      if (
        data.version !== 1 ||
        !data.books ||
        typeof data.books !== "object" ||
        Array.isArray(data.books)
      )
        throw new Error("Formato inválido");
      return data;
    } catch (error) {
      if (error.code === "ENOENT")
        return { version: 1, updatedAt: null, books: {} };
      throw new Error(
        "Não foi possível ler o acompanhamento salvo. Preserve data/estado.json e confira o arquivo.",
        { cause: error },
      );
    }
  }
  update(change) {
    const operation = this.queue.then(async () => {
      const current = await this.read();
      const next = await change(current);
      next.updatedAt = new Date().toISOString();
      await mkdir(path.dirname(this.file), { recursive: true });
      const temp = this.file + `.${process.pid}.tmp`;
      await writeFile(temp, JSON.stringify(next, null, 2) + "\n", {
        mode: 0o600,
      });
      await rename(temp, this.file);
      return next;
    });
    this.queue = operation.catch(() => {});
    return operation;
  }
}

export function validateProgress(value) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Acompanhamento inválido.");
  if (value.status !== null && !statuses.includes(value.status))
    throw new Error("Escolha um status válido.");
  if (typeof value.notes !== "string" || value.notes.length > 5000)
    throw new Error("As notas devem ter até 5.000 caracteres.");
  return {
    status: value.status,
    notes: value.notes,
    updatedAt: new Date().toISOString(),
  };
}

export function validateBackup(value, ids) {
  if (
    value?.version !== 1 ||
    !value.books ||
    typeof value.books !== "object" ||
    Array.isArray(value.books)
  )
    throw new Error("Este arquivo não é um backup da biblioteca.");
  if (Object.keys(value.books).length > ids.size)
    throw new Error("Backup possui obras desconhecidas.");
  const books = {};
  for (const [id, progress] of Object.entries(value.books)) {
    if (!ids.has(id)) throw new Error(`Obra desconhecida no backup: ${id}`);
    books[id] = validateProgress(progress);
  }
  return { version: 1, books };
}
