import { createHash } from "node:crypto";
import defaults from "../src/reader/defaults.json" with { type: "json" };
import { StateStore,checkRevision,nextRevision } from "./state.mjs";
import { bookIdPattern } from "./catalog.mjs";

export const readerDefaults = Object.freeze(defaults);
const choices = {
  theme: ["paper", "sepia", "night", "forest", "custom"],
  font: ["lora", "sans", "georgia", "times", "verdana", "mono", "publisher"],
  align: ["left", "justify"],
  flow: ["paginated", "scrolled-doc"],
  columns: ["auto", "single", "double"],
  effect: ["slide", "fade", "none"],
};
const ranges = {
  fontSize: [12, 40],
  lineHeight: [1.2, 2.5],
  letterSpacing: [-0.5, 3],
  wordSpacing: [0, 8],
  paragraphSpacing: [0, 2],
  margin: [8, 100],
  width: [480, 1600],
  brightness: [60, 120],
};
const object = (value) =>
  value && typeof value === "object" && !Array.isArray(value);
const fail = (message) => {
  throw Object.assign(new Error(message), { status: 400 });
};
const text = (value, max, field) => {
  if (typeof value !== "string" || value.length > max || value.includes("\0"))
    fail(`${field} inválido.`);
  return value;
};
const cfi = (value) => {
  text(value, 4096, "Posição");
  if (!/^epubcfi\(\/\d+\/.+\)$/s.test(value)) fail("Posição EPUB inválida.");
  return value;
};
export function validateReaderSettings(value) {
  if (!object(value)) fail("Ajustes de leitura inválidos.");
  const result = {};
  for (const [key, setting] of Object.entries(value)) {
    if (!Object.hasOwn(defaults, key)) fail("Ajuste de leitura desconhecido.");
    if (choices[key]) {
      if (!choices[key].includes(setting)) fail(`Opção inválida: ${key}.`);
    } else if (ranges[key]) {
      const [min, max] = ranges[key];
      if (
        typeof setting !== "number" ||
        !Number.isFinite(setting) ||
        setting < min ||
        setting > max
      )
        fail(`Valor fora do intervalo: ${key}.`);
    } else if (key === "hyphenate" || key === "indent") {
      if (typeof setting !== "boolean") fail(`Opção inválida: ${key}.`);
    } else if (typeof setting !== "string" || !/^#[\da-f]{6}$/i.test(setting)) {
      fail("Escolha uma cor válida.");
    }
    result[key] = setting;
  }
  return result;
}
export function validatePosition(value) {
  if (!object(value)) fail("Posição de leitura inválida.");
  if (
    typeof value.percentage !== "number" ||
    !Number.isFinite(value.percentage) ||
    value.percentage < 0 ||
    value.percentage > 1
  )
    fail("Progresso de leitura inválido.");
  const locator = {};
  if(value.spineIndex != null) { if(!Number.isInteger(value.spineIndex)||value.spineIndex<0||value.spineIndex>20000)fail("Capítulo inválido.");locator.spineIndex=value.spineIndex; }
  if(value.charOffset != null) { if(!Number.isInteger(value.charOffset)||value.charOffset<0||value.charOffset>5000000)fail("Posição textual inválida.");locator.charOffset=value.charOffset; }
  return {
    ...locator,
    cfi: cfi(value.cfi),
    href: text(value.href, 2048, "Capítulo"),
    chapter: text(value.chapter, 300, "Nome do capítulo"),
    percentage: value.percentage,
  };
}
export function validateAnnotation(value) {
  if (!object(value) || !["bookmark", "highlight"].includes(value.type))
    fail("Anotação inválida.");
  if (typeof value.id !== "string" || !/^[\w-]{8,80}$/.test(value.id))
    fail("Identificador de anotação inválido.");
  const result = {
    id: value.id,
    type: value.type,
    cfi: cfi(value.cfi),
    label: text(value.label, 300, "Título"),
    text: text(value.text || "", 4000, "Trecho"),
    note: text(value.note || "", 5000, "Nota"),
    color: value.color || "yellow",
  };
  if (!["yellow", "green", "blue", "pink"].includes(result.color))
    fail("Cor de destaque inválida.");
  return result;
}
export const readerFileKey = (file, manifestItem) =>
  /^[a-f\d]{64}$/.test(manifestItem?.sha256 || "")
    ? manifestItem.sha256
    : createHash("sha256").update(`${file.path}\0${file.bytes}`).digest("hex");

export class ReaderStore {
  constructor(file) {
    this.store = new StateStore(file);
  }
  async read() {
    try {
      return await this.store.read();
    } catch (error) {
      throw new Error(
        "Não foi possível ler os dados do leitor. Preserve data/leitura.json e confira o arquivo.",
        { cause: error },
      );
    }
  }
  async get(bookId, fileKey) {
    const state = await this.read();
    return {
      settings: {
        ...defaults,
        ...validateReaderSettings(state.settings || {}),
      },
      reading: state.books[`${bookId}:${fileKey}`] || {
        position: null,
        annotations: [],
      },
      fileKey,
      settingsUpdatedAt:state.settingsUpdatedAt||null,
    };
  }
  settings(patch,metadata={}) {
    const valid = validateReaderSettings(patch);
    return this.store.update((state) => {
      if(metadata.clientMutationId&&state.settingsLastMutationId===metadata.clientMutationId)return state;
      checkRevision(metadata,{updatedAt:state.settingsUpdatedAt||null});
      return ({
      ...state,
      source: "biblioteca-reader",
      settings: { ...defaults, ...state.settings, ...valid },
      settingsUpdatedAt:nextRevision({updatedAt:state.settingsUpdatedAt}),
      ...(metadata.clientMutationId?{settingsLastMutationId:metadata.clientMutationId}:{}),
    });});
  }
  change(bookId, fileKey, action) {
    if (!object(action)) fail("Alteração de leitura inválida.");
    let validated;
    if (action.type === "position") validated = validatePosition(action.value);
    else if (action.type === "upsert")
      validated = validateAnnotation(action.value);
    else if (
      action.type !== "remove" ||
      typeof action.id !== "string" ||
      !/^[\w-]{8,80}$/.test(action.id)
    )
      fail("Alteração de leitura desconhecida.");
    return this.store.update((state) => {
      const key = `${bookId}:${fileKey}`;
      const current = state.books[key] || { position: null, annotations: [] };
      if(action.clientMutationId&&current.lastMutationId===action.clientMutationId)return state;
      checkRevision(action,current);
      let next = {
        ...current,
        bookId,
        fileKey,
        updatedAt: nextRevision(current),
        ...(action.clientMutationId?{lastMutationId:action.clientMutationId}:{}),
      };
      if (action.type === "position") next.position = validated;
      else if (action.type === "remove")
        next.annotations = current.annotations.filter(
          (item) => item.id !== action.id,
        );
      else {
        next.annotations = [
          ...current.annotations.filter((item) => item.id !== validated.id),
          validated,
        ];
        if (next.annotations.length > 1000)
          fail("Limite de 1.000 marcações por arquivo atingido.");
      }
      return {
        ...state,
        source: "biblioteca-reader",
        books: { ...state.books, [key]: next },
      };
    });
  }
  async backup() {
    const state = await this.read();
    return {
      ...state,
      source: "biblioteca-reader",
      settings: { ...defaults, ...state.settings },
    };
  }
  restore(value, ids) {
    if (
      !object(value) ||
      value.version !== 1 ||
      value.source !== "biblioteca-reader" ||
      !object(value.books)
    )
      fail("Este arquivo não é um backup do leitor.");
    const settings = { ...defaults, ...validateReaderSettings(value.settings) };
    const books = {};
    if (Object.keys(value.books).length > ids.size * 10)
      fail("O backup possui arquivos demais.");
    for (const [key, record] of Object.entries(value.books)) {
      const match = key.match(/^(.+):([a-f\d]{64})$/);
      if (
        !match ||
        !bookIdPattern.test(match[1]) ||
        !ids.has(match[1]) ||
        !object(record) ||
        !Array.isArray(record.annotations) ||
        record.annotations.length > 1000
      )
        fail("O backup possui uma leitura inválida.");
      books[key] = {
        bookId: match[1],
        fileKey: match[2],
        position: record.position ? validatePosition(record.position) : null,
        annotations: record.annotations.map(validateAnnotation),
      };
    }
    return this.store.update(() => ({
      version: 1,
      source: "biblioteca-reader",
      settings,
      books,
    }));
  }
}
