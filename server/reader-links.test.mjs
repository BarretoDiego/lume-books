import test from "node:test";
import assert from "node:assert/strict";
import { resolveBookLink } from "../src/reader/links.ts";

test("book links resolve against their own section, including non-linear page facsimiles", () => {
  assert.equal(
    resolveBookLink("../pages/p00001.xhtml", "text/ch001.xhtml"),
    "pages/p00001.xhtml",
  );
  assert.equal(
    resolveBookLink("../text/ch001.xhtml#p00001", "pages/p00001.xhtml"),
    "text/ch001.xhtml#p00001",
  );
  assert.equal(
    resolveBookLink("#nota-1", "Text/capitulo.xhtml"),
    "Text/capitulo.xhtml#nota-1",
  );
  assert.equal(
    resolveBookLink("outra%20se%C3%A7%C3%A3o.xhtml", "Text/capitulo.xhtml"),
    "Text/outra seção.xhtml",
  );
});

test("external URLs, executable schemes and malformed links never become book destinations", () => {
  for (const href of [
    "https://example.org/a",
    "//example.org/a",
    "javascript:alert(1)",
    "data:text/html,x",
    "file:///etc/passwd",
    "mailto:x@example.org",
    " ",
    "%E0%A4",
  ]) {
    assert.equal(resolveBookLink(href, "Text/capitulo.xhtml"), null, href);
  }
});
