import { useId, useState } from "react";
import { ExternalLink, Search, X } from "lucide-react";
import type { Book } from "./types";
import { editionSources } from "./edition-sources";
import "./edition-search.css";

export function EditionSourceLinks({ book }: { book: Book }) {
  return (
    <div className="edition-source-grid">
      {editionSources(book).map((source) => (
        <a
          className="edition-source"
          data-source-id={source.id}
          key={source.id}
          href={source.href}
          target="_blank"
          rel="noopener noreferrer"
        >
          <span>
            <strong>{source.label}</strong>
            <small>{source.hint}</small>
          </span>
          <ExternalLink size={15} aria-hidden="true" />
        </a>
      ))}
    </div>
  );
}

export function EditionSearch({ book }: { book: Book }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const title = `${book.volume === "technical" ? "Buscar fontes" : "Buscar edições"} de ${book.title}`;
  return (
    <>
      <button
        type="button"
        className="edition-search-trigger"
        popoverTarget={id}
        aria-label={title}
        aria-haspopup="dialog"
        aria-expanded={open}
      >
        <Search size={13} aria-hidden="true" />
        {book.volume === "technical" ? "Buscar fontes" : "Buscar edição"}
      </button>
      <div
        id={id}
        popover="auto"
        role="dialog"
        aria-label={title}
        className="edition-search-panel"
        onToggle={(event) => setOpen(event.newState === "open")}
      >
        <header className="edition-search-heading">
          <div>
            <h2>Onde buscar</h2>
            <p>{book.title}</p>
            <span>{book.author}</span>
          </div>
          <button
            type="button"
            className="edition-search-close"
            popoverTarget={id}
            popoverTargetAction="hide"
            aria-label="Fechar fontes de busca"
            autoFocus
          >
            <X size={19} aria-hidden="true" />
          </button>
        </header>
        {open && <EditionSourceLinks book={book} />}
        <p className="edition-search-note">
          A busca leva título e autor. Formatos, downloads e empréstimos variam
          conforme a edição.
        </p>
      </div>
    </>
  );
}
