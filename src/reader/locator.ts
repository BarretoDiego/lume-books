import { EpubCFI, type Book as EpubBook } from "epubjs";
import { readingTextIndex } from "../../shared/text-locator.mjs";
export type SharedProgress = {
  timestamp: number;
  percentage: number;
  progress: string;
  device: string;
  device_id: string;
  locator?: { spineIndex: number; charOffset: number };
};
export type TextPosition = { spineIndex: number; charOffset: number };
export type NarrationFocus = {
  spineIndex: number;
  start: number;
  end: number;
  segmentStart: number;
  segmentText: string;
  timed: boolean;
};
const indexes = new WeakMap<Document, ReturnType<typeof readingTextIndex>>();
async function chapterIndex(book: EpubBook, spineIndex: number) {
  const section = book.spine.get(spineIndex);
  if (!section) return null;
  await section.load(book.load.bind(book));
  const doc = section.document;
  const body = doc?.body || doc?.documentElement;
  if (!doc || !body) return null;
  let index = indexes.get(doc);
  if (!index) {
    index = readingTextIndex(body);
    indexes.set(doc, index);
  }
  return { doc, section, index };
}
export async function locatorCfi(
  book: EpubBook,
  locator: { spineIndex: number; charOffset: number },
): Promise<string | undefined> {
  const chapter = await chapterIndex(book, locator.spineIndex);
  if (!chapter) return;
  const at = chapter.index.at(locator.charOffset);
  if (!at) return chapter.section.href;
  const range = chapter.doc.createRange();
  range.setStart(at.node, at.offset);
  range.collapse(true);
  return new EpubCFI(range, chapter.section.cfiBase).toString();
}
export async function narrationCfi(book: EpubBook, focus: NarrationFocus) {
  const chapter = await chapterIndex(book, focus.spineIndex);
  if (!chapter) return;
  let adjustment = 0;
  if (
    chapter.index.text.slice(
      focus.segmentStart,
      focus.segmentStart + focus.segmentText.length,
    ) !== focus.segmentText
  ) {
    const match = chapter.index.text.indexOf(focus.segmentText);
    if (match < 0) return;
    adjustment = match - focus.segmentStart;
  }
  const start = chapter.index.at(focus.start + adjustment),
    end = chapter.index.at(focus.end + adjustment);
  if (!start || !end) return;
  const range = chapter.doc.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  const collapsed = range.cloneRange();
  collapsed.collapse(true);
  return {
    range: new EpubCFI(range, chapter.section.cfiBase).toString(),
    start: new EpubCFI(collapsed, chapter.section.cfiBase).toString(),
  };
}
export async function sharedTarget(book: EpubBook, progress: SharedProgress) {
  if (progress.locator) return locatorCfi(book, progress.locator);
  const match = /\/DocFragment\[(\d+)\]/.exec(progress.progress);
  const section = match ? book.spine.get(Number(match[1]) - 1) : null;
  if (section) return section.href;
  if (book.locations.length() > 1)
    return book.locations.cfiFromPercentage(progress.percentage);
  return undefined;
}
