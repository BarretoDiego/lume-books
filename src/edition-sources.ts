import type { Book } from "./types";

type SearchBook = Pick<Book, "title" | "author" | "volume" | "language">;
export type EditionSource = {
  id: string;
  label: string;
  hint: string;
  href: string;
};

function searchUrl(base: string, parameters: Record<string, string>) {
  const url = new URL(base);
  for (const [name, value] of Object.entries(parameters))
    url.searchParams.set(name, value);
  return url.href;
}

export function editionSources(book: SearchBook): EditionSource[] {
  const query = `${book.title.trim()} ${book.author.trim()}`.trim();
  const all: Record<string, EditionSource> = {
    gutenberg: {
      id: "gutenberg",
      label: "Project Gutenberg",
      hint: "Clássicos · EPUB e HTML",
      href: searchUrl("https://www.gutenberg.org/ebooks/search/", { query }),
    },
    standard: {
      id: "standard",
      label: "Standard Ebooks",
      hint: "Clássicos em inglês · EPUB",
      href: searchUrl("https://standardebooks.org/ebooks", { query }),
    },
    archive: {
      id: "archive",
      label: "Internet Archive",
      hint: "Livros e digitalizações",
      href: searchUrl("https://archive.org/search", {
        query,
        "and[]": "mediatype:texts",
      }),
    },
    scielo: {
      id: "scielo",
      label: "SciELO Livros",
      hint: "Livros acadêmicos",
      href: searchUrl("https://books.scielo.org/search/", {
        lang: "pt",
        index: "tw",
        where: "BOOK",
        q: query,
      }),
    },
    brasiliana: {
      id: "brasiliana",
      label: "Brasiliana USP",
      hint: "Livros e documentos históricos",
      href: searchUrl("https://digital.bbm.usp.br/simple-search", { query }),
    },
    doab: {
      id: "doab",
      label: "DOAB",
      hint: "Livros acadêmicos · busca no Google",
      href: searchUrl("https://www.google.com/search", {
        q: `site:directory.doabooks.org ${query}`,
      }),
    },
    openstax: {
      id: "openstax",
      label: "OpenStax",
      hint: "Livros didáticos · busca no Google",
      href: searchUrl("https://www.google.com/search", {
        q: `site:openstax.org ${query}`,
      }),
    },
    mit: {
      id: "mit",
      label: "MIT OpenCourseWare",
      hint: "Materiais de cursos · busca no Google",
      href: searchUrl("https://www.google.com/search", {
        q: `site:ocw.mit.edu ${query}`,
      }),
    },
    openlibrary: {
      id: "openlibrary",
      label: "Open Library",
      hint: "Catálogo e edições",
      href: searchUrl("https://openlibrary.org/search", { q: query }),
    },
    google: {
      id: "google",
      label: "Google Livros",
      hint: "Edições e prévias",
      href: searchUrl("https://www.google.com/search", {
        tbm: "bks",
        q: query,
      }),
    },
    anna: {
      id: "anna",
      label: "Anna’s Archive",
      hint: "Busca no acervo",
      href: searchUrl("https://annas-archive.gl/search", {
        q: query,
        lang: book.language,
        ...(book.volume === "hq" ? {} : { ext: "epub" }),
      }),
    },
  };
  const selected =
    book.volume === "technical"
      ? [
          "scielo",
          "doab",
          "openstax",
          "mit",
          "archive",
          "gutenberg",
          "openlibrary",
          "google",
        ]
      : [
          "gutenberg",
          "standard",
          "archive",
          "scielo",
          "brasiliana",
          "openlibrary",
          "google",
          "anna",
        ];
  return selected.map((id) => all[id]);
}
