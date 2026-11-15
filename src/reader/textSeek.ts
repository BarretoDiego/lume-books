import { readingTextIndex } from "../../shared/text-locator.mjs";
import type { TextPosition } from "./locator";
type CaretDocument = Document & {
  caretPositionFromPoint?: (
    x: number,
    y: number,
  ) => { offsetNode: Node; offset: number } | null;
  caretRangeFromPoint?: (x: number, y: number) => Range | null;
};

export function installTextSeek(
  doc: Document,
  spineIndex: number,
  onSeek: (position: TextPosition) => void,
  onNavigate?: () => void,
) {
  const view = doc.defaultView;
  if (!view) return () => {};
  const style = doc.createElement("style");
  style.textContent =
    "body :is(p,li,h1,h2,h3,h4,h5,h6,blockquote,dt,dd,td,pre){cursor:pointer}";
  doc.head.appendChild(style);
  const linkClick = (event: MouseEvent) => {
    const link = (event.target as Element | null)?.closest("a[href]");
    const href = link?.getAttribute("href");
    if (
      href &&
      !/^(?:https?:|mailto:|tel:)/i.test(href) &&
      event.button === 0 &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.shiftKey
    )
      onNavigate?.();
  };
  doc.addEventListener("click", linkClick, true);
  let index: ReturnType<typeof readingTextIndex> | undefined;
  let pressed: { x: number; y: number; moved: boolean } | null = null;
  let ignoreUntil = 0,
    timer: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => {
    clearTimeout(timer);
    timer = undefined;
  };
  const pointerDown = (event: PointerEvent) => {
    cancel();
    ignoreUntil = 0;
    pressed =
      event.isPrimary && event.button === 0
        ? { x: event.clientX, y: event.clientY, moved: false }
        : null;
  };
  const pointerMove = (event: PointerEvent) => {
    if (
      pressed &&
      !pressed.moved &&
      Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) > 8
    ) {
      pressed.moved = true;
      onNavigate?.();
    }
  };
  const pointerUp = (event: PointerEvent) => {
    pointerMove(event);
    if (pressed?.moved) ignoreUntil = Date.now() + 450;
    pressed = null;
  };
  const pointerCancel = () => {
    cancel();
    pressed = null;
    ignoreUntil = Date.now() + 450;
  };
  const click = (event: MouseEvent) => {
    cancel();
    const target = event.target as Element | null;
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.detail > 1 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      Date.now() < ignoreUntil ||
      target?.closest(
        'a,button,input,select,textarea,svg,img,audio,video,[contenteditable="true"]',
      )
    )
      return;
    if (view.getSelection()?.toString().trim()) return;
    const document = doc as CaretDocument;
    const point = document.caretPositionFromPoint?.(
      event.clientX,
      event.clientY,
    );
    const range = point
      ? null
      : document.caretRangeFromPoint?.(event.clientX, event.clientY);
    const node = point?.offsetNode || range?.startContainer,
      offset = point?.offset ?? range?.startOffset;
    if (!node || node.nodeType !== 3 || offset == null) return;
    let character: number | null = null;
    for (const candidate of [offset, offset - 1]) {
      if (
        candidate < 0 ||
        candidate >= (node.nodeValue?.length || 0) ||
        /\s/.test(node.nodeValue![candidate])
      )
        continue;
      const glyph = doc.createRange();
      glyph.setStart(node, candidate);
      glyph.setEnd(node, candidate + 1);
      if (
        [...glyph.getClientRects()].some(
          (rect) =>
            rect.width > 0 &&
            event.clientX >= rect.left - 1 &&
            event.clientX <= rect.right + 1 &&
            event.clientY >= rect.top - 1 &&
            event.clientY <= rect.bottom + 1,
        )
      ) {
        character = candidate;
        break;
      }
    }
    if (character == null) return;
    index ??= readingTextIndex(doc.body || doc.documentElement);
    const charOffset = index.offsetOf(node, character);
    if (charOffset == null) return;
    // Defer a little so a double-click or long-press selection keeps its normal behavior.
    timer = setTimeout(() => {
      timer = undefined;
      if (!view.getSelection()?.toString().trim())
        onSeek({ spineIndex, charOffset });
    }, 250);
  };
  const selectionChanged = () => {
    if (view.getSelection()?.toString().trim()) onNavigate?.();
  };
  doc.addEventListener("selectionchange", selectionChanged);
  doc.addEventListener("pointerdown", pointerDown);
  doc.addEventListener("pointermove", pointerMove);
  doc.addEventListener("pointerup", pointerUp);
  doc.addEventListener("pointercancel", pointerCancel);
  doc.addEventListener("click", click);
  doc.addEventListener("dblclick", cancel);
  return () => {
    cancel();
    style.remove();
    doc.removeEventListener("selectionchange", selectionChanged);
    doc.removeEventListener("click", linkClick, true);
    doc.removeEventListener("pointerdown", pointerDown);
    doc.removeEventListener("pointermove", pointerMove);
    doc.removeEventListener("pointerup", pointerUp);
    doc.removeEventListener("pointercancel", pointerCancel);
    doc.removeEventListener("click", click);
    doc.removeEventListener("dblclick", cancel);
  };
}
