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
      if(next===current)return current;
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

export function checkRevision(value,current){
  if(value.clientMutationId!==undefined&&(typeof value.clientMutationId!=='string'||!/^[\w-]{16,80}$/.test(value.clientMutationId)))throw Object.assign(new Error('Identificador de alteração inválido.'),{status:400});
  if(Object.hasOwn(value,'expectedUpdatedAt')&&value.expectedUpdatedAt!==(current?.updatedAt??null))throw Object.assign(new Error('Este dado mudou em outro aparelho. Revise a alteração antes de sincronizar.'),{status:409,current:current||null});
}
export const nextRevision=current=>new Date(Math.max(Date.now(),(Date.parse(current?.updatedAt)||0)+1)).toISOString();
export async function updateBookProgress(store,id,value,initialNotes=''){
  if(!value||typeof value!=='object'||Array.isArray(value))throw Object.assign(new Error('Acompanhamento inválido.'),{status:400});
  const state=await store.update(state=>{
    const current=state.books[id];
    if(value.clientMutationId&&current?.lastMutationId===value.clientMutationId)return state;
    checkRevision(value,current);
    const progress=validateProgress({status:Object.hasOwn(value,'status')?value.status:current?.status??null,notes:Object.hasOwn(value,'notes')?value.notes:current?.notes??initialNotes});
    progress.updatedAt=nextRevision(current);
    if(value.clientMutationId)progress.lastMutationId=value.clientMutationId;
    return {...state,books:{...state.books,[id]:progress}};
  });
  return {progress:state.books[id],savedAt:state.books[id].updatedAt};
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
