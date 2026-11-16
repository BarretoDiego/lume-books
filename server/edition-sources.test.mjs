import test from "node:test";
import assert from "node:assert/strict";
import { editionSources } from "../src/edition-sources.ts";

const book = {
  title: 'Ciência & "cultura"',
  author: "Ana Sá; João D’Ávila",
  volume: 1,
  language: "pt-BR",
};

test("edition searches retain title, authors, accents and punctuation in a single query", () => {
  const sources = editionSources(book);
  for (const id of [
    "gutenberg",
    "standard",
    "archive",
    "scielo",
    "brasiliana",
    "openlibrary",
    "google",
    "anna",
  ]) {
    const source = sources.find((s) => s.id === id);
    assert.ok(source, id);
    const url = new URL(source.href);
    assert.equal(url.protocol, "https:");
    assert.equal(
      url.searchParams.get(
        ["gutenberg", "standard", "archive", "brasiliana"].includes(id)
          ? "query"
          : "q",
      ),
      'Ciência & "cultura" Ana Sá; João D’Ávila',
    );
  }
  const archive = new URL(sources.find((s) => s.id === "archive").href);
  assert.equal(archive.searchParams.get("and[]"), "mediatype:texts");
  const scielo = new URL(sources.find((s) => s.id === "scielo").href);
  assert.equal(scielo.pathname, "/search/");
  assert.equal(scielo.searchParams.get("where"), "BOOK");
});

test("title characters cannot replace the language or format filters", () => {
  const anna = new URL(
    editionSources({
      ...book,
      title: "Livro?lang=en&ext=pdf",
      language: "pt-PT",
    }).find((s) => s.id === "anna").href,
  );
  assert.equal(
    anna.searchParams.get("q"),
    "Livro?lang=en&ext=pdf Ana Sá; João D’Ávila",
  );
  assert.equal(anna.searchParams.get("lang"), "pt-PT");
  assert.equal(anna.searchParams.get("ext"), "epub");
  const comic = new URL(
    editionSources({ ...book, volume: "hq" }).find((s) => s.id === "anna").href,
  );
  assert.equal(comic.searchParams.has("ext"), false);
});

test("technical resources get academic searches with the institution kept in the query", () => {
  const sources = editionSources({
    title: "Física",
    author: "OpenStax",
    volume: "technical",
    language: "en",
  });
  assert.equal(
    sources.some((s) => s.id === "anna" || s.id === "standard"),
    false,
  );
  assert.equal(
    new URL(sources.find((s) => s.id === "doab").href).searchParams.get(
      "q",
    ),
    "site:directory.doabooks.org Física OpenStax",
  );
  assert.equal(
    new URL(sources.find((s) => s.id === "openstax").href).searchParams.get(
      "q",
    ),
    "site:openstax.org Física OpenStax",
  );
  assert.equal(
    new URL(sources.find((s) => s.id === "mit").href).searchParams.get("q"),
    "site:ocw.mit.edu Física OpenStax",
  );
  assert.match(sources.find((s) => s.id === "openstax").hint, /Google/);
  assert.match(sources.find((s) => s.id === "doab").hint, /Google/);
});

test("searches trim surrounding whitespace without duplicating sources", () => {
  const sources = editionSources({
    ...book,
    title: "  Papéis avulsos  ",
    author: " Machado de Assis ",
  });
  assert.equal(
    new URL(sources.find((s) => s.id === "gutenberg").href).searchParams.get(
      "query",
    ),
    "Papéis avulsos Machado de Assis",
  );
  assert.equal(new Set(sources.map((s) => s.id)).size, sources.length);
});
