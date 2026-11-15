import { readFile, stat, realpath, readdir } from "node:fs/promises";
import path from "node:path";
import { cropMetadata } from "./covers.mjs";

export const statuses = ["pending", "downloaded", "owned", "reading", "read"];
export const bookIdPattern = /^(?:v[1-9]\d*|hq|zero)-[1-9]\d*$/;
const validVolume = (value) => Number.isSafeInteger(value) && value > 0;
export const normalize = (value) =>
  String(value)
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
const clean = (value) =>
  value
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[*_]/g, "")
    .replace(/⭐/g, "")
    .replace(/\s+/g, " ")
    .trim();
const initialStatus = (value) =>
  value.includes("✅")
    ? "read"
    : value.includes("📖")
      ? "reading"
      : value.includes("📥")
        ? "downloaded"
        : "pending";
export const describeEdition = (value) =>
  typeof value === "string"
    ? value
    : value && typeof value === "object"
      ? [value.publisher, value.series, value.year]
          .filter(
            (item) => typeof item === "string" || typeof item === "number",
          )
          .join(" · ") || null
      : null;

export async function readLegacyCatalog(libraryRoot) {
  const markdown = await readFile(path.join(libraryRoot, "README.md"), "utf8");
  const tsv = await readFile(
    path.join(libraryRoot, "_catalogo/biblioteca_pessoal_volume1.tsv"),
    "utf8",
  ).catch(() => "");
  const extra = new Map(
    tsv
      .split(/\r?\n/)
      .map((line) => line.split("\t"))
      .filter((cells) => /^\d+$/.test(cells[0]))
      .map((cells) => [Number(cells[0]), cells]),
  );
  let volume,
    category = "",
    v2 = 80,
    hq = 0;
  const books = [];
  for (const line of markdown.split(/\r?\n/)) {
    if (line.startsWith("## Volume 1")) volume = 1;
    else if (line.startsWith("## Volume 2")) volume = 2;
    else if (line.startsWith("## Quadrinhos")) volume = "hq";
    else if (line.startsWith("## ")) volume = undefined;
    if (line.startsWith("### "))
      category = clean(
        line
          .slice(4)
          .replace(/ →.*$/, "")
          .replace(/^\d+\. /, ""),
      );
    if (!volume || !line.startsWith("|") || !/[⬜📥📖✅]/u.test(line)) continue;
    const cells = line
      .split("|")
      .slice(1, -1)
      .map((value) => value.trim());
    const numbered = /^\d+$/.test(cells[0]);
    const number = volume === 1 ? Number(cells[0]) : volume === 2 ? ++v2 : ++hq;
    const titleRaw = cells[numbered ? 1 : 0];
    const title = clean(titleRaw)
      .replace(
        /\s*\([^)]*(?:PDF grátis|EN|Carambaia|sem DRM|Unesp, trad\.)[^)]*\)/g,
        "",
      )
      .trim();
    const author = clean(cells[numbered ? 2 : 1]);
    const meta = volume === 1 ? extra.get(number) : undefined;
    const sourceText = meta?.[12] || (volume === 1 ? cells[5] : "");
    const sources = [
      ...new Set(sourceText.match(/https?:\/\/[^\s)<>]+/g) || []),
    ].map((url) => ({
      url,
      label: new URL(url).hostname.replace(/^www\./, ""),
    }));
    books.push({
      id: volume === "hq" ? `hq-${number}` : `v${volume}-${number}`,
      number,
      volume,
      title,
      originalTitle: clean(titleRaw),
      author,
      category: volume === 1 ? cells[3] : category,
      collection: category,
      difficulty: meta?.[5] || (volume === 1 ? cells[4] : ""),
      description: meta?.[9] || "",
      edition: meta?.[10] || "",
      access: meta?.[11] || "",
      sources,
      priority: titleRaw.includes("⭐") || (volume === 1 && number <= 12),
      initialStatus: initialStatus(cells.at(-1)),
      language: /\(EN\)/.test(titleRaw)
        ? "en"
        : volume === 2 && /Francês/.test(category)
          ? "fr"
          : volume === 2 && /Mandarim/.test(category)
            ? "zh"
            : "pt",
    });
  }
  if (!books.length || new Set(books.map((b) => b.id)).size !== books.length)
    throw new Error(
      "Catálogo inconsistente: a fonte deve conter obras com IDs únicos.",
    );
  return books;
}

export function validateCanonicalBooks(document) {
  if (
    document?.version !== 1 ||
    !Array.isArray(document.books) ||
    !document.books.length
  )
    throw new Error(
      "O catálogo unificado precisa conter version:1 e uma lista de obras.",
    );
  const books = document.books.map((record, index) => {
    if (
      !record ||
      typeof record !== "object" ||
      !bookIdPattern.test(record.id || "")
    )
      throw new Error(
        `ID inválido na obra ${index + 1} do catálogo unificado.`,
      );
    if (
      typeof record.title !== "string" ||
      !record.title.trim() ||
      typeof record.author !== "string" ||
      !record.author.trim()
    )
      throw new Error(`Título ou autoria ausente na obra ${record.id}.`);
    if (
      record.volume !== "hq" &&
      record.volume !== "technical" &&
      !validVolume(record.volume)
    )
      throw new Error(`Coleção inválida na obra ${record.id}.`);
    if (record.sourceVolume !== undefined && !validVolume(record.sourceVolume))
      throw new Error(`Volume de origem inválido na obra ${record.id}.`);
    const expectedPrefix =
      record.volume === "hq"
        ? "hq-"
        : record.volume === "technical"
          ? "zero-"
          : `v${record.volume}-`;
    if (!record.id.startsWith(expectedPrefix))
      throw new Error(`O ID e a coleção divergem na obra ${record.id}.`);
    if (record.initialStatus && !statuses.includes(record.initialStatus))
      throw new Error(`Status inicial inválido na obra ${record.id}.`);
    const sources = (Array.isArray(record.sources) ? record.sources : []).map(
      (source) => {
        const value = typeof source === "string" ? { url: source } : source;
        let url;
        try {
          url = new URL(value?.url);
        } catch {
          throw new Error(`Fonte inválida na obra ${record.id}.`);
        }
        if (!["http:", "https:"].includes(url.protocol))
          throw new Error(`Fonte não permitida na obra ${record.id}.`);
        return {
          url: url.href,
          label:
            typeof value.label === "string"
              ? value.label
              : url.hostname.replace(/^www\./, ""),
        };
      },
    );
    return {
      ...record,
      id: record.id,
      number: Number.isInteger(record.number)
        ? record.number
        : Number(record.id.split("-")[1]),
      title: record.title.trim(),
      author: record.author.trim(),
      originalTitle:
        typeof record.originalTitle === "string"
          ? record.originalTitle
          : record.title.trim(),
      category: typeof record.category === "string" ? record.category : "",
      collection:
        typeof record.collection === "string" ? record.collection : "",
      difficulty:
        typeof record.difficulty === "string" ? record.difficulty : "",
      description:
        typeof record.description === "string" ? record.description : "",
      edition: describeEdition(record.edition) || "",
      access: typeof record.access === "string" ? record.access : "",
      priority: record.priority === true,
      timelineEligible:
        record.volume !== "technical" && record.timelineEligible !== false,
      areas:
        Array.isArray(record.areas) && record.areas.length
          ? [
              ...new Set(
                record.areas.filter(
                  (area) => typeof area === "string" && area.trim(),
                ),
              ),
            ]
          : [record.category || "Sem área"],
      sources,
      aliases: Array.isArray(record.aliases)
        ? record.aliases.filter((alias) => typeof alias === "string")
        : [],
      initialStatus: record.initialStatus || "pending",
      initialNotes:
        typeof record.initialNotes === "string" ? record.initialNotes : "",
      readingNotes:
        typeof record.readingNotes === "string" ? record.readingNotes : "",
      language:
        typeof record.language === "string" && record.language
          ? record.language
          : "pt",
    };
  });
  if (new Set(books.map((book) => book.id)).size !== books.length)
    throw new Error("O catálogo unificado contém IDs duplicados.");
  return books;
}

export function validateReadingRoutes(document, books) {
  const allowed = new Set(["nordeste", "volumes-3-4"]);
  const routes = Array.isArray(document.routes)
    ? document.routes.filter((route) => allowed.has(route?.id))
    : [];
  if (new Set(routes.map((route) => route.id)).size !== routes.length)
    throw new Error("O catálogo contém um percurso duplicado.");
  const ids = new Set(books.map((book) => book.id));
  const text = (value) => (typeof value === "string" ? value.trim() : "");
  return routes.map((route) => {
    const validIds = (values) =>
      Array.isArray(values) &&
      values.length > 0 &&
      values.every((id) => typeof id === "string" && ids.has(id)) &&
      new Set(values).size === values.length;
    if (
      !text(route.title) ||
      !validIds(route.bookIds) ||
      !Array.isArray(route.stages) ||
      !route.stages.length
    )
      throw new Error(
        `O percurso ${route.id} precisa de título, obras e etapas válidas.`,
      );
    const routeIds = new Set(route.bookIds);
    const orders = new Set();
    const stages = route.stages
      .map((stage) => {
        if (
          !Number.isInteger(stage?.order) ||
          stage.order < 1 ||
          orders.has(stage.order) ||
          !text(stage.title) ||
          !validIds(stage.bookIds) ||
          !stage.bookIds.every((id) => routeIds.has(id))
        )
          throw new Error(
            `O percurso ${route.id} contém uma etapa ou referência de obra inválida.`,
          );
        orders.add(stage.order);
        return {
          order: stage.order,
          title: text(stage.title),
          bookIds: stage.bookIds,
          rationale: text(stage.rationale),
          attention: text(stage.attention),
          sourcesText: text(stage.sourcesText),
        };
      })
      .sort((a, b) => a.order - b.order);
    return {
      id: route.id,
      title: text(route.title),
      bookIds: route.bookIds,
      stages,
      objective: text(route.objective),
      pace: text(route.pace),
      source: text(route.source),
    };
  });
}

export function deriveVolumeGroups(document, books) {
  const mapped = new Map();
  for (const entry of Array.isArray(document.sourceMappings)
    ? document.sourceMappings
    : []) {
    if (typeof entry?.id !== "string") continue;
    const aliases = mapped.get(entry.id) || [];
    if (typeof entry.sourceId === "string") aliases.push(entry.sourceId);
    if (typeof entry.title === "string") aliases.push(entry.title);
    mapped.set(entry.id, aliases);
  }
  const memberships = document.volumeMemberships ?? {};
  if (
    !memberships ||
    typeof memberships !== "object" ||
    Array.isArray(memberships)
  )
    throw new Error(
      "As associações de volume precisam ser um objeto por ID de obra.",
    );
  const ids = new Set(books.map((book) => book.id));
  for (const [id, values] of Object.entries(memberships)) {
    if (
      !ids.has(id) ||
      !Array.isArray(values) ||
      !values.length ||
      !values.every(validVolume) ||
      new Set(values).size !== values.length
    )
      throw new Error(`Associação de volume inválida na obra ${id}.`);
  }
  const enriched = books.map((book) => ({
    ...book,
    ...(mapped.has(book.id)
      ? {
          inUnified: true,
          aliases: [
            ...new Set([...(book.aliases || []), ...mapped.get(book.id)]),
          ],
        }
      : {}),
    volumeGroups: [
      ...new Set([
        ...(validVolume(book.volume) ? [book.volume] : []),
        ...(validVolume(book.sourceVolume) ? [book.sourceVolume] : []),
        ...(memberships[book.id] || []),
      ]),
    ].sort((a, b) => a - b),
  }));
  const groups = new Map();
  for (const book of enriched) {
    for (const volume of book.volumeGroups) {
      const group = groups.get(volume) || {
        volume,
        label: `Volume ${volume}`,
        bookCount: 0,
        comicCount: 0,
      };
      group[book.volume === "hq" ? "comicCount" : "bookCount"]++;
      groups.set(volume, group);
    }
  }
  for (const definition of Array.isArray(document.volumeDefinitions)
    ? document.volumeDefinitions
    : []) {
    const group = groups.get(definition?.volume);
    if (!group) continue;
    if (typeof definition.label === "string" && definition.label.trim())
      group.label = definition.label.trim();
    if (typeof definition.subtitle === "string" && definition.subtitle.trim())
      group.subtitle = definition.subtitle.trim();
  }
  return {
    books: enriched,
    volumeGroups: [...groups.values()].sort((a, b) => a.volume - b.volume),
  };
}

export async function readCatalogData(libraryRoot, { canonicalPath } = {}) {
  const file =
    canonicalPath ||
    path.join(libraryRoot, "_catalogo/biblioteca-unificada.json");
  let text;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT" && !canonicalPath)
      return {
        ...deriveVolumeGroups({}, await readLegacyCatalog(libraryRoot)),
        routes: [],
      };
    throw error;
  }
  let document;
  try {
    document = JSON.parse(text);
  } catch {
    throw new Error(
      "Não foi possível ler o JSON do catálogo unificado. Confira a fonte antes de continuar.",
    );
  }
  const extra = await readFile(path.join(libraryRoot, "_catalogo/importados-web.json"), "utf8").then(JSON.parse).catch(error=>{if(error.code==='ENOENT')return {books:[]};throw error;});
  if(!Array.isArray(document.books))validateCanonicalBooks(document);
  const existing=new Map(document.books.map(b=>[b.id,b]));
  for(const book of extra.books||[]){const same=existing.get(book.id);if(same&&(normalize(same.title)!==normalize(book.title)||normalize(same.author)!==normalize(book.author)))throw new Error("O ID de uma obra importada conflita com a fonte canônica. Preserve _catalogo/importados-web.json antes de reconciliar o catálogo.");}
  document={...document,books:[...document.books,...(extra.books||[]).filter(b=>!existing.has(b.id))]};
  const books = validateCanonicalBooks(document);
  return {
    ...deriveVolumeGroups(document, books),
    routes: validateReadingRoutes(document, books),
    technicalGuide: Array.isArray(document.technicalGuide)
      ? document.technicalGuide
      : [],
  };
}

export async function readCatalog(libraryRoot, options) {
  return (await readCatalogData(libraryRoot, options)).books;
}

export async function safeFile(root, relative, allowedRoots) {
  if (
    typeof relative !== "string" ||
    path.isAbsolute(relative) ||
    relative.includes("\0")
  )
    return null;
  const candidate = path.resolve(root, relative);
  const rootResolved = await realpath(root);
  let resolved;
  try {
    resolved = await realpath(candidate);
  } catch {
    return null;
  }
  if (
    !allowedRoots.some((folder) =>
      resolved.startsWith(path.join(rootResolved, folder) + path.sep),
    )
  )
    return null;
  const info = await stat(resolved);
  return info.isFile()
    ? {
        absolutePath: resolved,
        relativePath: path.relative(rootResolved, resolved),
        bytes: info.size,
        modifiedAt: info.mtimeMs,
      }
    : null;
}

export async function readDownloads(libraryRoot) {
  const base=await readFile(path.join(libraryRoot,"_catalogo/downloads.json"),"utf8").then(JSON.parse).catch(()=>({items:[]}));
  const extra=await readFile(path.join(libraryRoot,"_catalogo/importados-web.json"),"utf8").then(JSON.parse).catch(error=>{if(error.code==='ENOENT')return {items:[]};throw error;});
  const items=[...(Array.isArray(base.items)?base.items:[]),...(extra.items||[])];
  const distinct=new Map();for(const item of items)if(!distinct.has(item.path))distinct.set(item.path,item);return [...distinct.values()];
}

const bookExtensions = new Set([
  ".epub",
  ".pdf",
  ".mobi",
  ".azw3",
  ".cbz",
  ".cbr",
  ".djvu",
  ".txt",
]);
export async function scanFiles(libraryRoot) {
  const files = [];
  async function walk(folder) {
    if (files.length >= 10000) return;
    for (const item of await readdir(path.join(libraryRoot, folder), {
      withFileTypes: true,
    }).catch(() => [])) {
      if (item.name.startsWith(".") || item.isSymbolicLink()) continue;
      const relative = path.join(folder, item.name);
      if (item.isDirectory()) await walk(relative);
      else if (bookExtensions.has(path.extname(item.name).toLowerCase()))
        files.push(relative);
    }
  }
  for (const folder of ["livros", "quadrinhos", "idiomas"]) await walk(folder);
  return files;
}

export async function enrichCatalog(libraryRoot, appRoot, books, state) {
  const [downloads, scanned, coverIndex, metadataIndex] = await Promise.all([
    readDownloads(libraryRoot),
    scanFiles(libraryRoot),
    readFile(path.join(appRoot, "data/capas.json"), "utf8")
      .then(JSON.parse)
      .catch(() => ({})),
    readFile(path.join(appRoot, "data/metadata.json"), "utf8")
      .then(JSON.parse)
      .then(document => document.version === 1 ? document.books || {} : {})
      .catch(() => ({})),
  ]);
  const registeredPaths = new Set(
    downloads
      .filter((item) => typeof item.path === "string")
      .map((item) => path.normalize(item.path)),
  );
  return Promise.all(
    books.map(async (book) => {
      const manifestItems = downloads.filter((item) => item.id === book.id);
      const candidates = manifestItems.map((item) => ({
        relative: item.path,
        item,
      }));
      const titleParts = book.title.replace(/\s*\(.*$/, "").split(":");
      const prefix = normalize(titleParts[0]);
      const title =
        titleParts.length > 1 && normalize(book.author).includes(prefix)
          ? normalize(titleParts.slice(1).join(":"))
          : prefix;
      const authorTokens = normalize(book.author)
        .split(" ")
        .filter(
          (word) => word.length >= 4 && !["orgs", "autor", "al"].includes(word),
        );
      for (const relative of scanned) {
        // An explicit association takes precedence over filename guesses.
        if (registeredPaths.has(relative)) continue;
        const name = normalize(path.basename(relative, path.extname(relative)));
        if (
          title.length >= 8 &&
          name.includes(title) &&
          authorTokens.some((token) => name.includes(token)) &&
          !candidates.some((item) => item.relative === relative)
        )
          candidates.push({ relative });
      }
      const files = [];
      for (const candidate of candidates) {
        const safe = await safeFile(libraryRoot, candidate.relative, [
          "livros",
          "quadrinhos",
          "idiomas",
        ]);
        if (safe && (candidate.item?.quality?.structurallyValid !== false || candidate.item?.quality?.readingResourcesPresent === true))
          files.push({
            path: safe.relativePath,
            name: path.basename(safe.relativePath),
            bytes: safe.bytes,
            format: path.extname(safe.relativePath).slice(1).toUpperCase(),
            sourceUrl: /^https?:\/\//.test(candidate.item?.sourceUrl || "")
              ? candidate.item.sourceUrl
              : null,
            quality: candidate.item?.quality || null,
            edition: describeEdition(candidate.item?.edition),
            language: candidate.item?.language || book.language,
            coverage: candidate.item?.coverage || "complete",
            license: candidate.item?.license || null,
            sha256: candidate.item?.sha256 || null,
            translator:
              typeof candidate.item?.translator === "string"
                ? candidate.item.translator
                : null,
          });
      }
      let cover = null;
      const localCover = manifestItems.find((item) => item.coverPath);
      const localImage =
        localCover &&
        (await safeFile(libraryRoot, localCover.coverPath, [
          "_catalogo/capas",
        ]));
      const indexedCover = coverIndex[book.id];
      const cachedImage =
        indexedCover?.file &&
        (await safeFile(appRoot, indexedCover.file, ["public/covers"]));
      if (cachedImage && (indexedCover.preferred === true || !localImage))
        cover = {
          url:
            "/" +
            indexedCover.file.replace(/^public\//, "") +
            "?v=" +
            encodeURIComponent(indexedCover.checkedAt || "1"),
          source: indexedCover.source,
          sourceUrl: indexedCover.sourceUrl,
          ...cropMetadata(indexedCover),
        };
      else if (localImage)
        cover = {
          url: `/api/covers/${book.id}?v=${Math.round(localImage.modifiedAt)}-${localImage.bytes}`,
          source: "Capa do arquivo local",
          sourceUrl: null,
        };
      const progress = state.books[book.id];
      const personalStatus = progress?.status || book.initialStatus;
      const language = files.find(file => /^pt(?:-br)?$/i.test(file.language || ""))?.language || files[0]?.language || book.language;
      return {
        ...book,
        metadata: metadataIndex[book.id] || book.metadata || null,
        language,
        files,
        cover,
        bibliographicUrl: coverIndex[book.id]?.matched
          ? coverIndex[book.id].bibliographicUrl ||
            (coverIndex[book.id].source === "Open Library"
              ? coverIndex[book.id].sourceUrl
              : null)
          : null,
        filePresent: files.length > 0,
        downloadStatus: files.length ? "downloaded" : "pending",
        manualStatus: progress?.status || null,
        status:
          ["owned", "reading", "read"].includes(personalStatus)
            ? personalStatus
            : files.length ? "downloaded" : "pending",
        notes:
          typeof progress?.notes === "string"
            ? progress.notes
            : book.initialNotes || "",
        updatedAt: progress?.updatedAt || null,
      };
    }),
  );
}
