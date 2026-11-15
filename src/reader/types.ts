import defaults from "./defaults.json";
export type ReaderSettings = Omit<
  typeof defaults,
  "theme" | "font" | "flow" | "columns" | "align" | "effect"
> & {
  theme: "paper" | "sepia" | "night" | "forest" | "custom";
  font:
    "lora" | "sans" | "georgia" | "times" | "verdana" | "mono" | "publisher";
  flow: "paginated" | "scrolled-doc";
  columns: "auto" | "single" | "double";
  align: "left" | "justify";
  effect: "slide" | "fade" | "none";
};
export const DEFAULT_SETTINGS = defaults as ReaderSettings;
export type ReaderPosition = {
  cfi: string;
  href: string;
  chapter: string;
  percentage: number;
  spineIndex?: number;
  charOffset?: number;
};
export type ReaderAnnotation = {
  id: string;
  type: "bookmark" | "highlight";
  cfi: string;
  label: string;
  text: string;
  note: string;
  color: "yellow" | "green" | "blue" | "pink";
};
export type ReadingData = {
  updatedAt?: string;
  position: ReaderPosition | null;
  annotations: ReaderAnnotation[];
};
export type ReaderPayload = {
  settings: ReaderSettings;
  reading: ReadingData;
  fileKey: string;
  shared?: import("./locator").SharedProgress | null;
};
export const THEME_COLORS = {
  paper: { background: "#fcfcfa", text: "#283947", surround: "#e9eef1" },
  sepia: { background: "#f5ecd9", text: "#4e3f2e", surround: "#e7dbc4" },
  night: { background: "#19232d", text: "#d7dedf", surround: "#101820" },
  forest: { background: "#e8f0e8", text: "#2d493a", surround: "#d6e3d8" },
};
export const HIGHLIGHT_COLORS = {
  yellow: "#e8bb45",
  green: "#67bd85",
  blue: "#76aef0",
  pink: "#e897b4",
};
export type TocEntry = {
  id: string;
  href: string;
  label: string;
  level: number;
};
