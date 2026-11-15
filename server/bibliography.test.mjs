import test from "node:test";
import assert from "node:assert/strict";
import {
  validIsbn,
  matchRecord,
  htmlRecords,
  normalizeLanguage,
  isbnList,
} from "./bibliography.mjs";
test("ISBNs must pass their checksum; arbitrary identifiers and truncated numbers are rejected", () => {
  assert.equal(validIsbn("978-85-359-3173-0"), "9788535931730");
  assert.equal(validIsbn("0-306-40615-2"), "0306406152");
  assert.equal(validIsbn("9788535931731"), null);
  assert.equal(validIsbn("202611150001"), null);
});
test("homonymous books require matching authors and short titles cannot swallow another work", () => {
  const book = { title: "A trégua", author: "Primo Levi" };
  assert.equal(
    matchRecord(book, { title: "A trégua", authors: ["Mario Benedetti"] })
      .accepted,
    false,
  );
  assert.equal(
    matchRecord(book, { title: "A trégua", authors: ["Levi, Primo"] }).accepted,
    true,
  );
  assert.equal(
    matchRecord(
      { title: "Viagem", author: "Cecília Meireles" },
      { title: "Viagem solitária", authors: ["Cecília Meireles"] },
    ).accepted,
    false,
  );
  assert.equal(
    matchRecord(
      { title: "Batman: A piada mortal", author: "Alan Moore" },
      { title: "Batman: Ano Um", authors: ["Alan Moore"] },
    ).accepted,
    false,
  );
  assert.equal(
    matchRecord(
      { title: "1984", author: "George Orwell" },
      { title: "1985", authors: ["George Orwell"] },
    ).accepted,
    false,
  );
});
test("an ISBN does not override a conflicting author, and title-only guesses are not accepted", () => {
  const b = { title: "A trégua", author: "Primo Levi" };
  assert.equal(
    matchRecord(
      b,
      {
        title: "A trégua",
        authors: ["Mario Benedetti"],
        isbn13: ["9788580869002"],
      },
      ["9788580869002"],
    ).accepted,
    false,
  );
  assert.equal(
    matchRecord(b, { title: "A trégua", authors: [] }).accepted,
    false,
  );
  assert.equal(
    matchRecord(
      b,
      { title: "A trégua", authors: [], isbn13: ["9788580869002"] },
      ["9788580869002"],
    ).accepted,
    true,
  );
});
test("a bibliographic record may omit a subtitle while keeping the complete main title and author", () => {
  assert.equal(
    matchRecord(
      {
        title: "Quarto de despejo: diário de uma favelada",
        author: "Carolina Maria de Jesus",
      },
      { title: "Quarto de despejo", authors: ["Carolina Maria de Jesus"] },
    ).accepted,
    true,
  );
  assert.equal(
    matchRecord(
      {
        title:
          "O privilégio da servidão: o novo proletariado de serviços na era digital",
        author: "Ricardo Antunes",
      },
      { title: "O privilégio da servidão", authors: ["Ricardo Antunes"] },
    ).accepted,
    true,
  );
});
test("publisher fact sheets without JSON-LD expose labelled bibliographic facts, excluding prices", () => {
  const [r] = htmlRecords(
    "<h1>Soundtrack</h1><dl><dt>Autoria</dt><dd>Rashid</dd><dt>ISBN</dt><dd>978-85-359-3173-0</dd><dt>Páginas</dt><dd>160</dd><dt>Editora</dt><dd>JBC</dd><dt>Lançamento</dt><dd>2023</dd><dt>Preço</dt><dd>R$ 99,90</dd></dl>",
  );
  assert.equal(r.title, "Soundtrack");
  assert.deepEqual(r.authors, ["Rashid"]);
  assert.equal(r.publisher, "JBC");
  assert.equal(r.pageCount, 160);
  assert.deepEqual(r.isbn13, ["9788535931730"]);
  assert.equal(r.price, undefined);
});
test("marketing suffixes and a freight modal do not hide the actual publisher book title", () => {
  assert.equal(
    matchRecord(
      { title: "Meridiana", author: "Eliana Alves Cruz" },
      {
        title: "Meridiana - Vencedor Jabuti 2026",
        authors: ["Eliana Alves Cruz"],
      },
    ).accepted,
    true,
  );
  assert.equal(
    matchRecord(
      { title: "Mata doce", author: "Luciany Aparecida" },
      {
        title: "Mata Doce – Romance vencedor do Prêmio São Paulo de Literatura",
        authors: ["Luciany Aparecida"],
      },
    ).accepted,
    true,
  );
  assert.equal(
    matchRecord(
      { title: "Cumbe", author: "Marcelo D’Salete" },
      { title: "Cumbe", authors: ["Marcelo DSalete"] },
    ).accepted,
    true,
  );
  const [r] = htmlRecords(
    '<meta property="og:title" content="Mulheres, raça e classe"><h1>Calcule o frete e prazo de entrega</h1><p>ISBN: 9788575595039</p><p>Páginas: 244</p>',
  );
  assert.equal(r.title, "Mulheres, raça e classe");
});
test("inline authorship labels retain author names rather than becoming an empty record", () => {
  const [r] = htmlRecords(
    "<title>Mulheres, raça e classe</title><div><b>Autoria de </b><a>Angela Davis</a></div><div>ISBN: 9788575595039</div>",
  );
  assert.deepEqual(r.authors, ["Angela Davis"]);
  assert.equal(normalizeLanguage("Português (Brasil)"), "pt-br");
});
test("publisher structured data keeps edition date, pages, translator and ISBN separate from work history", () => {
  const html =
    '<script type="application/ld+json">' +
    JSON.stringify({
      "@type": "Book",
      name: "Livro",
      author: { name: "Autoria" },
      translator: { name: "Tradutora" },
      publisher: { name: "Editora" },
      datePublished: "2020-04-01",
      numberOfPages: 160,
      isbn: "9788535931730",
      inLanguage: "pt-BR",
    }) +
    "</script>";
  const [r] = htmlRecords(html);
  assert.equal(r.title, "Livro");
  assert.equal(r.pageCount, 160);
  assert.equal(r.publicationDate, "2020-04-01");
  assert.deepEqual(r.translators, ["Tradutora"]);
  assert.deepEqual(r.isbn13, ["9788535931730"]);
  assert.equal(r.firstCatalogYear, undefined);
  assert.equal(normalizeLanguage("por"), "pt");
});

test("ISBN lists and headings with credited creators retain a confirmed edition identity", () => {
  assert.deepEqual(isbnList("0199756341, 9780199756346"), [
    "0199756341",
    "9780199756346",
  ]);
  const b = {
    title: "Cangaço Overdrive",
    author: "Zé Wellington e Walter Geovani",
  };
  assert.equal(
    matchRecord(
      b,
      {
        title: "Cangaço Overdrive, Zé Wellington e Walter Geovani",
        authors: [],
        isbn13: ["9788535931730"],
      },
      ["9788535931730"],
    ).accepted,
    true,
  );
  assert.equal(
    matchRecord(
      b,
      {
        title: "Cangaço Overdrive, Zé Wellington e Walter Geovani",
        authors: ["Outro Autor"],
        isbn13: ["9788535931730"],
      },
      ["9788535931730"],
    ).accepted,
    false,
  );
});
test("complete main titles, abbreviated initials and numeric book labels match the same work", () => {
  assert.equal(
    matchRecord(
      { title: "Dívida: os primeiros 5.000 anos", author: "David Graeber" },
      { title: "Dívida", authors: ["David Graeber"] },
    ).accepted,
    true,
  );
  assert.equal(
    matchRecord(
      {
        title:
          "Atlas da I.A.: poder, política e os custos planetários da inteligência artificial",
        author: "Kate Crawford",
      },
      { title: "Atlas da IA", authors: ["Kate Crawford"] },
    ).accepted,
    true,
  );
  assert.equal(
    matchRecord(
      {
        title: "O Capital — Livro I: o processo de produção do capital",
        author: "Karl Marx",
      },
      { title: "O Capital [Livro 1]", authors: ["Karl Marx"] },
    ).accepted,
    true,
  );
  assert.equal(
    matchRecord(
      { title: "Pitangas verdes", author: "Mariana Lobato Botter" },
      {
        title: "Pitangas verdes (vencedor Jabuti 2026)",
        authors: ["Mariana Lobato Botter"],
      },
    ).accepted,
    true,
  );
  assert.equal(
    matchRecord(
      { title: "Viagem", author: "Cecília Meireles" },
      { title: "Viagem solitária", authors: ["Cecília Meireles"] },
    ).accepted,
    false,
  );
});
test("publisher tables keep labelled cells together and ignore empty fields and licensing brands", () => {
  const html =
    "<h1>Notícia de outro livro</h1><table><tr><td>Título</td><td>Bendita Cura</td></tr><tr><td>Autor</td><td>Mário César</td></tr><tr><td>Edição</td><td></td></tr><tr><td>Páginas</td><td>400</td></tr></table>";
  const [r] = htmlRecords(html);
  assert.equal(r.title, "Bendita Cura");
  assert.equal(r.editionName, "");
  assert.equal(r.pageCount, 400);
  const [s] = htmlRecords(
    '<h1>Demolidor</h1><script type="application/ld+json">{"@type":"Product","name":"Demolidor","brand":{"name":"Marvel Comics"}}</script><table><td data-th="Autores">David Mazzucchelli, Frank Miller</td><td data-th="Quantidade&#x20;de&#x20;p&#xE1;ginas">192</td><td data-th="Ano de publicação">2026</td></table>',
  );
  assert.equal(s.publisher, "");
  const f = htmlRecords(
    '<h1>Demolidor</h1><td data-th="Autores">David Mazzucchelli, Frank Miller</td><td data-th="Quantidade&#x20;de&#x20;p&#xE1;ginas">192</td><td data-th="Ano de publicação">2026</td>',
  )[0];
  assert.equal(f.pageCount, 192);
  assert.equal(f.publicationDate, "2026");
  assert.match(f.authors[0], /Frank Miller/);
});
