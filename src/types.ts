export type Status = "pending" | "downloaded" | "owned" | "reading" | "read";
export type Volume = number | "hq" | "technical";
export type Shelf = "books" | "comics" | "technical" | "languages";
export type CollectionFilter =
  Volume | "all" | "previous" | "nordeste" | "contemporary";
export type StatusFilter = Status | "all" | "unlocated";
export type FormatFilter = "all" | "epub" | "pdf" | "pdf-only";
export type FileRecord = {
  path: string;
  name: string;
  bytes: number;
  format: string;
  sourceUrl: string | null;
  quality: Record<string, unknown> | null;
  edition: string | null;
  translator: string | null;
  language?: string;
  coverage?: string;
  license?: string;
  sha256?: string;
};
export type Book = {
  metadata?: BibliographicMetadata | null;
  canEdit?: boolean;
  aliases?: string[];
  inUnified?: boolean;
  sourceId?: string;
  readingNotes?: string;
  initialNotes?: string;
  id: string;
  number: number;
  order?: number;
  volume: Volume;
  timelineEligible?: boolean;
  kind?: string;
  priorityLabel?: string;
  areas?: string[];
  prerequisites?: string;
  deviceNotes?: string;
  cautions?: string;
  references?: {
    sourceId: string;
    priority: string;
    area: string;
    description: string;
    prerequisites: string;
    availability: string;
    deviceNotes: string;
    cautions: string;
    sourceUrl: string;
  }[];
  sourceVolume?: number;
  volumeGroups?: number[];
  title: string;
  downloadIssue?: string;
  acquisitionStatus?: "purchased";
  ownedPhysical?: boolean;
  curatedGroups?: string[];
  musicPriority?: number | null;
  musicReferences?: {
    collection: string;
    artist: string;
    relation: "recommendation" | "reading" | "inspired" | "participation" | "indirect";
    verified: boolean;
    note: string;
    sourceUrl: string | null;
    providedBy: string;
    checkedAt: string;
  }[];
  communityRating?: { source: string; url: string; rating?: number; count?: number; checkedAt: string; note?: string };
  originalTitle: string;
  author: string;
  category: string;
  collection: string;
  region?: string;
  difficulty: string;
  description: string;
  edition: string;
  access: string;
  sources: { url: string; label: string }[];
  priority: boolean;
  language: string;
  initialStatus: Status;
  status: Status;
  manualStatus: Status | null;
  notes: string;
  updatedAt: string | null;
  files: FileRecord[];
  filePresent: boolean;
  downloadStatus: "pending" | "downloaded";
  bibliographicUrl: string | null;
  cover: {
    url: string;
    source: string;
    sourceUrl: string | null;
    width?: number;
    height?: number;
    crop?: { x: number; y: number; width: number; height: number } | null;
  } | null;
};
export type MetadataSource = {
  id: string;
  url: string;
  label: string;
  kind: string;
  checkedAt: string;
  fields: string[];
  matchMethod: string;
};
export type BibliographicEdition = {
  scope: "local" | "reference";
  title: string;
  subtitle?: string;
  authors?: string[];
  publisher?: string;
  publicationDate?: string;
  pageCount?: number;
  pagination?: string;
  isbn13?: string[];
  isbn10?: string[];
  languages?: string[];
  sourceLanguages?: string[];
  format?: string;
  series?: string;
  editionName?: string;
  dimensions?: string;
  translators?: string[];
  illustrators?: string[];
  contributors?: string[];
  license?: string;
  licenseUrl?: string;
  fileHash?: string;
  filePath?: string;
  sourceIds: string[];
  identifiers?: {
    doi?: string[];
    oclc?: string[];
    lccn?: string[];
    openLibrary?: string;
  };
};
export type BibliographicMetadata = {
  checkedAt: string;
  recordType: string;
  externalSourceCount?: number;
  attempts?: number;
  work: {
    title: string;
    authors: string[];
    subjects: string[];
    sourceEditionTitle?: string;
    translationSourceLanguage?: string;
    originalTitle?: string;
    originalLanguage?: string;
    originalPublicationYear?: number;
    firstCatalogYear?: number;
    firstCatalogDate?: string;
    places?: string[];
    periods?: string[];
    people?: string[];
    availableLanguages?: string[];
  };
  editions: BibliographicEdition[];
  sources: MetadataSource[];
  gaps: string[];
  identityNotes?: string[];
  resource?: {
    type?: string;
    institution?: string;
    pageTitle?: string;
    access?: string[];
    updatedAt?: string;
    license?: string;
    licenseUrl?: string;
    licenses?: { name: string; url?: string }[];
  };
};
export type ReadingRoute = {
  id: string;
  title: string;
  bookIds: string[];
  objective: string;
  pace: string;
  source: string;
  stages: {
    order: number;
    title: string;
    bookIds: string[];
    rationale: string;
    attention: string;
    sourcesText: string;
  }[];
};
export type Catalog = {
  books: Book[];
  routes: ReadingRoute[];
  volumeGroups: {
    volume: number;
    label: string;
    subtitle?: string;
    bookCount: number;
    comicCount: number;
  }[];
  syncedAt: string;
  savedAt: string | null;
  offline?: { bundles: { name: string; label: string; bytes: number; files: number; resources: number }[]; preparedAt: string };
  technicalGuide?: { title: string; rows: string[][] }[];
};
export const statusLabels: Record<Status, string> = {
  pending: "A baixar",
  downloaded: "Baixado",
  owned: "Comprado",
  reading: "Lendo",
  read: "Lido",
};
export const bookIdPattern = /^(?:v[1-9]\d*|hq|zero)-[1-9]\d*$/;
export const matchesFormatFilter = (
  book: Pick<Book, "files">,
  filter: FormatFilter,
) => {
  if (filter === "all") return true;
  const formats = new Set(book.files.map((file) => file.format.toLowerCase()));
  return filter === "pdf-only"
    ? formats.has("pdf") && !formats.has("epub")
    : formats.has(filter);
};
export const shelfOf = (book: Book): Shelf =>
  book.volume === "technical"
    ? "technical"
    : book.volume === "hq"
      ? "comics"
      : /^pt(?:-br)?$/i.test(book.language || "pt") ? "books" : "languages";
export const eligibleForTimeline = (book: Book) =>
  book.volume !== "technical" && book.timelineEligible !== false;
export const volumeLabel = (volume: Volume) =>
  volume === "technical"
    ? "Biblioteca Zero"
    : volume === "hq"
      ? "Quadrinhos"
      : `Volume ${volume}`;
export const bookVolumeLabel = (book: Book) => {
  const groups =
    book.volumeGroups || (typeof book.volume === "number" ? [book.volume] : []);
  return (
    [
      ...(book.volume === "hq" ? ["Quadrinhos"] : []),
      ...groups.map(volumeLabel),
    ].join(" · ") || volumeLabel(book.volume)
  );
};
export const normalize = (value: string) =>
  value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
export const isMarkedWithoutFile = (book: Book) =>
  book.manualStatus === "downloaded" && !book.filePresent;
export const matchesStatusFilter = (book: Book, status: StatusFilter) =>
  status === "all" ? true
    : status === "unlocated" ? isMarkedWithoutFile(book)
    : status === "downloaded" ? book.filePresent
    : status === "pending" ? !book.filePresent
    : status === "owned" ? book.status === "owned" || book.ownedPhysical === true || book.acquisitionStatus === "purchased"
    : book.status === status;
export const inCollection = (book: Book, collection: CollectionFilter) => {
  if (collection === "all") return true;
  if (collection === "previous") return book.inUnified === false;
  if (collection === "nordeste")
    return book.collection === "Nordeste" || book.region === "Nordeste";
  if (collection === "contemporary")
    return book.collection === "Literatura contemporânea";
  return typeof collection === "number"
    ? (
        book.volumeGroups ||
        (typeof book.volume === "number" ? [book.volume] : [])
      ).includes(collection)
    : book.volume === collection;
};
