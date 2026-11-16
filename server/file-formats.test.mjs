import test from "node:test";
import assert from "node:assert/strict";
import { matchesFormatFilter } from "../src/types.ts";
const book = (...formats) => ({ files: formats.map((format) => ({ format })) });
test("PDF without EPUB distinguishes a missing EPUB from an edition with both formats", () => {
  assert.equal(matchesFormatFilter(book("PDF"), "pdf-only"), true);
  assert.equal(matchesFormatFilter(book("PDF", "EPUB"), "pdf-only"), false);
  assert.equal(matchesFormatFilter(book("EPUB"), "pdf-only"), false);
  assert.equal(matchesFormatFilter(book(), "pdf-only"), false);
});
test("format filters use actual files and accept either capitalization", () => {
  assert.equal(matchesFormatFilter(book("pdf", "epub"), "pdf"), true);
  assert.equal(matchesFormatFilter(book("pdf", "epub"), "epub"), true);
  assert.equal(matchesFormatFilter(book("pdf"), "epub"), false);
  assert.equal(matchesFormatFilter(book("EPUB"), "pdf"), false);
  assert.equal(matchesFormatFilter(book(), "all"), true);
});
