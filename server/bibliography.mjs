// Bibliographic facts are normalized here; source dates never become work dates.
export const text = (value) =>
  String(value ?? "")
    .replace(/<[^>]*>/g, " ")
    .replace(
      /&(?:amp|lt|gt|quot|apos|nbsp);/g,
      (e) =>
        ({
          "&amp;": "&",
          "&lt;": "<",
          "&gt;": ">",
          "&quot;": '"',
          "&apos;": "'",
          "&nbsp;": " ",
        })[e],
    )
    .replace(/&#(x[0-9a-f]+|\d+);/gi, (_m, n) => {
      const v =
        n[0].toLowerCase() === "x" ? parseInt(n.slice(1), 16) : Number(n);
      return v > 0 && v <= 0x10ffff ? String.fromCodePoint(v) : "";
    })
    .replace(/\s+/g, " ")
    .trim();
export const norm = (value) =>
  text(value)
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
export function validIsbn(value) {
  const s = String(value ?? "")
    .replace(/^(?:urn:)?isbn(?:-1[03])?:?\s*/i, "")
    .replace(/[\s-]/g, "")
    .toUpperCase();
  if (/^97[89]\d{10}$/.test(s))
    return [...s].reduce((sum, v, i) => sum + Number(v) * (i % 2 ? 3 : 1), 0) %
      10 ===
      0
      ? s
      : null;
  if (/^\d{9}[\dX]$/.test(s))
    return [...s].reduce(
      (sum, v, i) => sum + (v === "X" ? 10 : Number(v)) * (10 - i),
      0,
    ) %
      11 ===
      0
      ? s
      : null;
  return null;
}
export const list = (value) =>
  value == null ? [] : Array.isArray(value) ? value : [value];
export const unique = (values) => [
  ...new Set(values.map(text).filter(Boolean)),
];
export const names = (value) =>
  unique(
    list(value).map((v) =>
      typeof v === "string" ? v : v?.name || v?.value?.name || "",
    ),
  );
export function isbnList(value) {
  return unique(
    list(value)
      .flatMap((v) => (typeof v === "object" ? Object.values(v).flat() : [v]))
      .flatMap((v) => String(v ?? "").split(/[,;|]/))
      .map(validIsbn)
      .filter(Boolean),
  );
}
export function normalizeLanguage(value) {
  const raw = String(value || "")
    .replace(/^.*\/languages\//, "")
    .replaceAll("_", "-")
    .toLowerCase();
  const aliases = {
    por: "pt",
    eng: "en",
    fre: "fr",
    fra: "fr",
    chi: "zh",
    zho: "zh",
    spa: "es",
    ger: "de",
    deu: "de",
    ita: "it",
    jpn: "ja",
    gre: "el",
    ell: "el",
    rus: "ru",
  };
  const words = {
    portugues: "pt",
    "portugues brasil": "pt-br",
    "portugues brasileiro": "pt-br",
    "portugues portugal": "pt-pt",
    ingles: "en",
    english: "en",
    frances: "fr",
    french: "fr",
    alemao: "de",
    espanhol: "es",
    italiano: "it",
    chines: "zh",
    japones: "ja",
  };
  return (
    aliases[raw] ||
    words[norm(raw)] ||
    (/^[a-z]{2,3}(?:-[a-z]{2,4})?$/.test(raw) ? raw : null)
  );
}
const stop = new Set([
  "a",
  "o",
  "as",
  "os",
  "de",
  "da",
  "do",
  "das",
  "dos",
  "e",
  "the",
  "of",
  "and",
  "by",
  "org",
  "orgs",
  "traducao",
  "organizacao",
  "editora",
]);
const tokens = (value) =>
  norm(value)
    .split(" ")
    .filter((s) => s && !stop.has(s));
const authorsOf = (book) =>
  list(book.authors || book.author)
    .flatMap((a) => String(a).split(/\s+e\s+|;/))
    .map(text)
    .filter(Boolean);
function authorMatches(wanted, actual, exactIsbn) {
  return wanted.some((w) =>
    actual.some((a) => {
      const left = tokens(w),
        right = tokens(a);
      const shared = left.filter((t) => right.includes(t));
      return (
        shared.length >= 2 ||
        norm(w) === norm(a) ||
        (exactIsbn &&
          shared.some((t) => t.length >= 4) &&
          (left.length === 1 || right.length === 1))
      );
    }),
  );
}
const titleNorm = (value) =>
  norm(
    String(value || "")
      .replace(/(?<=[a-z])\.(?=[a-z])/gi, "")
      .replace(/\blivro\s+i\b/gi, "Livro 1"),
  );
function titleMatches(book, title, exactIsbn) {
  const alternatives = unique([
    book.title,
    ...list(book.aliases),
    ...String(book.title || "").split(" / "),
  ]);
  const actual = titleNorm(
    String(title)
      .replace(
        /\s+[-–—]\s+(?:vencedor|romance vencedor|edi[çc][ãa]o definitiva)[\s\S]*$/i,
        "",
      )
      .replace(/\s*\((?:vencedor|capa sobre)[^)]*\)\s*$/i, ""),
  ).replace(/^box /, "");
  return alternatives.some((variant) => {
    const wanted = titleNorm(variant).replace(/^box /, "");
    if (!wanted || !actual) return false;
    if (wanted === actual) return true;
    const main = titleNorm(String(variant).split(":")[0]);
    if (main === actual) return true;
    if (
      exactIsbn &&
      tokens(wanted).length >= 2 &&
      actual.startsWith(wanted + " ")
    )
      return true;
    const core = tokens(main);
    if (core.length >= 2 && core.join(" ") === tokens(actual).join(" "))
      return true;
    const a = tokens(wanted),
      b = tokens(actual);
    const na = a.filter((v) => /^\d+$/.test(v)),
      nb = b.filter((v) => /^\d+$/.test(v));
    if (na.length && nb.length && !na.every((v) => nb.includes(v)))
      return false;
    const shorter = a.length <= b.length ? a : b;
    const longer = a.length <= b.length ? b : a;
    return (
      shorter.length >= 2 &&
      shorter.every((v) => longer.includes(v)) &&
      shorter.length / Math.min(longer.length, shorter.length + 3) >= 0.5
    );
  });
}
export function matchRecord(book, record, knownIsbns = []) {
  const exactIsbn = isbnList([
    ...(record.isbn13 || []),
    ...(record.isbn10 || []),
  ]).some((s) => knownIsbns.includes(s));
  const title = titleMatches(book, record.title, exactIsbn);
  const wanted = authorsOf(book),
    actual = names(record.authors);
  const author = actual.length > 0 && authorMatches(wanted, actual, exactIsbn);
  if (actual.length && !author)
    return { accepted: false, reason: "author-conflict" };
  if (!title) return { accepted: false, reason: "title-conflict" };
  if (!author && !exactIsbn)
    return { accepted: false, reason: "identity-not-confirmed" };
  return { accepted: true, method: exactIsbn ? "isbn-title" : "title-author" };
}
export function schemaRecord(node) {
  const types = list(node["@type"]);
  if (
    !types.some((t) =>
      ["Book", "Audiobook", "Product", "CreativeWork"].includes(t),
    )
  )
    return null;
  const title = text(node.name || node.headline);
  if (!title) return null;
  const isbns = isbnList(
    [node.isbn, node.gtin13, node.gtin, node.gtin14].filter(Boolean),
  );
  const pageCount = Number(node.numberOfPages);
  const publisher = names(node.publisher).join("; ");
  return {
    type: "edition",
    title,
    subtitle: text(node.alternativeHeadline),
    authors: names(node.author || node.creator),
    translators: names(node.translator),
    contributors: names(node.contributor),
    publisher,
    publicationDate: text(node.datePublished || node.releaseDate),
    pageCount:
      Number.isInteger(pageCount) && pageCount > 0 && pageCount < 100000
        ? pageCount
        : null,
    languages: unique(
      list(node.inLanguage)
        .map((v) =>
          normalizeLanguage(
            typeof v === "object" ? v.name || v.alternateName : v,
          ),
        )
        .filter(Boolean),
    ),
    sourceLanguages: list(node.inLanguage).filter((v) => typeof v === "string"),
    isbn13: isbns.filter((v) => v.length === 13),
    isbn10: isbns.filter((v) => v.length === 10),
    format: text(node.bookFormat).split("/").at(-1) || "",
    subjects: names(node.genre || node.keywords),
    series: names(node.isPartOf).join("; "),
  };
}
export function htmlRecords(html) {
  const found = [];
  const visit = (node, depth = 0) => {
    if (!node || typeof node !== "object" || depth > 10) return;
    if (Array.isArray(node)) {
      node.forEach((v) => visit(v, depth + 1));
      return;
    }
    const record = schemaRecord(node);
    if (record) found.push(record);
    if (node["@graph"]) visit(node["@graph"], depth + 1);
    if (node.mainEntity) visit(node.mainEntity, depth + 1);
    if (node.itemListElement) visit(node.itemListElement, depth + 1);
  };
  for (const m of html.matchAll(
    /<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi,
  )) {
    try {
      visit(JSON.parse(m[1]));
    } catch {}
  }
  const plain = html
    .replace(/<(?:script|style)\b[^>]*>[\s\S]*?<\/(?:script|style)>/gi, "")
    .replace(
      /<\/?(?:br|p|div|span|li|h[1-6]|dt|dd|td|th|title)\b[^>]*>/gi,
      "\n",
    );
  const lines = plain.split("\n").map(text).filter(Boolean),
    facts = {};
  const labels = {
    title: ["titulo", "title"],
    authors: [
      "autor",
      "autora",
      "autores",
      "autor a",
      "autor es",
      "autoria",
      "autoria de",
      "roteiro",
    ],
    translators: ["traducao", "tradutor", "tradutora", "tradutores"],
    illustrators: ["ilustracao", "ilustrador", "ilustradores", "arte"],
    publisher: ["editora", "selo", "editor"],
    isbn: ["isbn", "isbn 13", "isbn 10", "ean"],
    pageCount: [
      "paginas",
      "numero de paginas",
      "qtd paginas",
      "quantidade de paginas",
      "paginacao",
    ],
    publicationDate: [
      "lancamento",
      "ano",
      "ano de publicacao",
      "data de lancamento",
      "publicacao",
      "ano de edicao",
      "data de publicacao",
    ],
    language: ["idioma", "lingua"],
    series: ["colecao", "serie"],
    editionName: ["edicao"],
    dimensions: ["dimensoes", "formato"],
  };
  const setFact = (label, value) => {
    const key = Object.keys(labels).find((k) =>
      labels[k].includes(norm(label)),
    );
    if (key && !Object.hasOwn(facts, key)) facts[key] = text(value);
  };
  for (const cell of html.matchAll(
    /<td\b[^>]*data-th\s*=\s*["']([^"']*)["'][^>]*>([\s\S]*?)<\/td>/gi,
  ))
    setFact(text(cell[1]), cell[2]);
  for (const row of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = [...row[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)];
    if (cells.length === 2) setFact(text(cells[0][1]), cells[1][1]);
  }
  for (let i = 0; i < lines.length; i++)
    for (const [key, variants] of Object.entries(labels)) {
      if (Object.hasOwn(facts, key)) continue;
      const [label, ...rest] = lines[i].split(":");
      const normalized = norm(label);
      if (variants.includes(normalized)) {
        const value = text(rest.join(":") || lines[i + 1]);
        if (
          value &&
          value.length < 300 &&
          !Object.values(labels).flat().includes(norm(value))
        )
          facts[key] = value;
      }
    }
  if (!facts.authors) {
    const line = lines.find((l) => /^Autoria(?:\s+de)?\s*:?\s+\S/i.test(l));
    if (line) facts.authors = line.replace(/^Autoria(?:\s+de)?\s*:?\s+/i, "");
  }
  let title =
    facts.title || text(html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || "");
  if (
    !title ||
    /calcule|frete|carrinho|pesquis|entrar|login|compartilhe|^produto$/i.test(
      title,
    )
  ) {
    const metas = [...html.matchAll(/<meta\b[^>]*>/gi)].map((m) =>
      Object.fromEntries(
        [...m[0].matchAll(/([\w:-]+)\s*=\s*["']([^"']*)["']/g)].map((a) => [
          a[1].toLowerCase(),
          a[2],
        ]),
      ),
    );
    title = text(
      metas.find((m) => m.property === "og:title")?.content ||
        html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ||
        "",
    ).split(" | ")[0];
  }
  if (title && (facts.authors || facts.isbn)) {
    const isbns = isbnList(facts.isbn),
      pageCount = parseInt(facts.pageCount || "", 10);
    found.push({
      type: "edition",
      title,
      authors: names(facts.authors),
      translators: names(facts.translators),
      illustrators: names(facts.illustrators),
      publisher: facts.publisher || "",
      publicationDate: facts.publicationDate || "",
      pageCount: pageCount > 0 && pageCount < 100000 ? pageCount : null,
      languages: list(normalizeLanguage(facts.language)).filter(Boolean),
      isbn13: isbns.filter((v) => v.length === 13),
      isbn10: isbns.filter((v) => v.length === 10),
      series: facts.series || "",
      editionName: facts.editionName || "",
      dimensions: facts.dimensions || "",
    });
  }
  return found;
}
export function openLibraryRecord(data) {
  const isbns = isbnList([
    ...(data.isbn_13 || []),
    ...(data.isbn_10 || []),
    ...(data.identifiers?.isbn_13 || []),
    ...(data.identifiers?.isbn_10 || []),
  ]);
  const namedAuthors = names(data.authors);
  const authors = namedAuthors.length
    ? namedAuthors
    : names(data.author_name || data.by_statement);
  const languages = list(data.languages || data.language)
    .map((l) => normalizeLanguage(typeof l === "object" ? l.key : l))
    .filter(Boolean);
  return {
    type:
      data.key?.startsWith("/works/") || data.first_publish_year
        ? "work"
        : "edition",
    title: text(data.title || data.full_title),
    subtitle: text(data.subtitle),
    authors,
    publisher: names(data.publishers).join("; "),
    publicationDate: text(data.publish_date),
    firstCatalogYear: Number(data.first_publish_year) || undefined,
    firstCatalogDate: text(data.first_publish_date) || undefined,
    pageCount: Number(data.number_of_pages) || null,
    pagination: text(data.pagination),
    languages: unique(languages),
    subjects: names(data.subjects || data.subject),
    places: names(data.subject_places || data.place),
    periods: names(data.subject_times || data.time),
    people: names(data.subject_people),
    isbn13: isbns.filter((v) => v.length === 13),
    isbn10: isbns.filter((v) => v.length === 10),
    format: text(data.physical_format),
    series: names(data.series).join("; "),
    editionName: text(data.edition_name),
    contributors: list(data.contributions).map(text).filter(Boolean),
    identifiers: {
      openLibrary: data.key || data.identifiers?.openlibrary?.[0],
      oclc: list(data.oclc_numbers || data.identifiers?.oclc),
      lccn: list(data.lccn || data.identifiers?.lccn),
    },
    workKeys: list(data.works)
      .map((v) => v.key)
      .filter(Boolean),
  };
}
