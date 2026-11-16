// The same normalization is used by the EPUB reader and the audio index.
const blocks = new Set([
  "address",
  "article",
  "aside",
  "blockquote",
  "br",
  "dd",
  "div",
  "dl",
  "dt",
  "figcaption",
  "figure",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "hr",
  "li",
  "main",
  "nav",
  "ol",
  "p",
  "section",
  "table",
  "td",
  "th",
  "tr",
  "ul",
]);
const ignored = new Set(["script", "style", "noscript", "iframe", "head"]);
export function readingText(node) {
  const visit = (current) => {
    if (current.nodeType === 3 || current.nodeType === 4)
      return current.nodeValue || "";
    const name = (current.localName || current.nodeName || "").toLowerCase();
    if (
      ignored.has(name) ||
      current.getAttribute?.("data-reader-skip") === "true"
    )
      return "";
    let text = "";
    for (let i = 0; i < (current.childNodes?.length || 0); i++)
      text += visit(current.childNodes[i]);
    return blocks.has(name) ? " " + text + " " : text;
  };
  return visit(node).replace(/\s+/g, " ").trim();
}
export function segmentText(text, maxLength = 320) {
  const result = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(text.length, start + maxLength);
    if (end < text.length) {
      const slice = text.slice(start, end);
      const stops = [...slice.matchAll(/[.!?;:]\s+/g)];
      const candidate = stops.at(-1);
      if (candidate && candidate.index > maxLength * 0.35)
        end = start + candidate.index + 1;
      else {
        const space = slice.lastIndexOf(" ");
        if (space > 0) end = start + space;
      }
    }
    result.push({ start, end, text: text.slice(start, end) });
    start = end;
    while (/\s/.test(text[start] || "") && start < text.length) start++;
  }
  return result;
}

// Linear index for repeated read-along lookups. Painting never changes the text DOM.
export function readingTextIndex(root) {
  const chars = [],
    points = [];
  let pending = null;
  const space = (node, offset) => {
    if (chars.length && !pending) pending = { node, offset };
  };
  const visit = (node) => {
    if (node.nodeType === 3 || node.nodeType === 4) {
      const raw = node.nodeValue || "";
      for (let i = 0; i < raw.length; i++) {
        if (/\s/.test(raw[i])) {
          space(node, i);
          continue;
        }
        if (pending) {
          chars.push(" ");
          points.push(
            pending.node?.nodeType === 3 ? pending : { node, offset: i },
          );
          pending = null;
        }
        chars.push(raw[i]);
        points.push({ node, offset: i });
      }
      return;
    }
    const name = (node.localName || node.nodeName || "").toLowerCase();
    if (ignored.has(name) || node.getAttribute?.("data-reader-skip") === "true")
      return;
    if (blocks.has(name)) space(null, 0);
    for (let i = 0; i < (node.childNodes?.length || 0); i++)
      visit(node.childNodes[i]);
    if (blocks.has(name)) space(null, 0);
  };
  visit(root);
  const at = (offset) => {
    const index = Math.max(0, Math.min(points.length, offset));
    if (index === points.length) {
      const last = points.at(-1);
      return last ? { node: last.node, offset: last.offset + 1 } : null;
    }
    return points[index] || null;
  };
  let reverse;
  const offsetOf = (node, offset) => {
    if (!Number.isInteger(offset) || offset < 0) return null;
    if (!reverse) {
      reverse = new WeakMap();
      for (let i = 0; i < points.length; i++) {
        const point = points[i];
        let entries = reverse.get(point.node);
        if (!entries) {
          entries = [];
          reverse.set(point.node, entries);
        }
        entries.push(i);
      }
    }
    const entries = reverse.get(node);
    if (!entries?.length) return null;
    let low = 0,
      high = entries.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (points[entries[mid]].offset < offset) low = mid + 1;
      else high = mid;
    }
    if (low === entries.length) return entries.at(-1) + 1;
    // A synthetic block separator may share a DOM offset with the next letter.
    while (
      low + 1 < entries.length &&
      points[entries[low + 1]].offset === offset
    )
      low++;
    return entries[low];
  };
  return { text: chars.join(""), at, offsetOf };
}
