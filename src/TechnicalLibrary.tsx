import {
  BookOpen,
  ExternalLink,
  FolderOpen,
  GraduationCap,
  Wrench,
  FileText,
  ShieldCheck,
  Download,
  Search,
} from "lucide-react";
import { Cover, StatusSelect } from "./components";
import { EditionSearch } from "./EditionSearch";
import {OfflineBook} from './OfflineBook';
import type { Book, Catalog, Status } from "./types";

export function TechnicalCard({
  book,
  saving,
  onOpen,
  onChange,
}: {
  book: Book;
  saving: boolean;
  onOpen: () => void;
  onChange: (status: Status) => void;
}) {
  const Icon =
    book.kind === "Curso"
      ? GraduationCap
      : book.kind === "Projeto"
        ? Wrench
        : book.kind === "Norma"
          ? ShieldCheck
          : book.kind === "Acervo"
            ? FolderOpen
            : FileText;
  const source = book.sources[0];
  const preferred = book.files.findIndex((file) => file.format === "EPUB");
  const fileIndex = preferred >= 0 ? preferred : 0;
  const file = book.files[fileIndex];
  const partCount = Number(file?.quality?.totalParts || 1);
  const part = Number(file?.quality?.part || 1);
  return (
    <article className="technical-card" data-resource-id={book.id}>
      <button
        className="technical-cover-button"
        onClick={onOpen}
        aria-label={`Ver detalhes de ${book.title}`}
      >
        <Cover book={book} alignBottom />
      </button>
      <div className="technical-card-content">
        <div className="technical-card-meta">
          <span>
            <Icon size={18} />
            {book.kind}
          </span>
          <small>{book.priorityLabel}</small>
        </div>
        <button className="technical-title" onClick={onOpen}>
          <h2>{book.title}</h2>
        </button>
        <p className="technical-source">{book.author}</p>
        <p className="technical-description">{book.description}</p>
        <div className="technical-areas">
          {book.areas?.map((area) => (
            <span key={area}>{area}</span>
          ))}
        </div>
        {book.downloadIssue && !book.filePresent && (
          <p className="technical-download-issue">{book.downloadIssue}</p>
        )}
        <div className={"technical-file-state " + (file ? "ready" : "waiting")}>
          <strong>
            {file
              ? preferred >= 0
                ? partCount > 1 ? `EPUB em ${partCount} partes` : "EPUB pronto para copiar"
                : "PDF pronto para o KOReader"
              : "Ainda sem arquivo offline"}
          </strong>
          <span>
            {file
              ? [...new Set(book.files.map((f) => f.format))].join(" + ") +
                " · " +
                book.files.length +
                (book.files.length === 1 ? " arquivo" : " arquivos")
              : "Portal, curso ou material a obter na fonte"}
          </span>
          {partCount > 1 && <span>Abra os detalhes para baixar todas as partes.</span>}
          {book.files.some(
            (f) => f.coverage === "chapters" || f.coverage === "selection",
          ) && <span>Conteúdo parcial · consulte os detalhes</span>}
        </div>
        {file && (
          <small className="technical-language">
            {file.language === "pt"
              ? "Português"
              : file.language === "en"
                ? "Inglês"
                : "Confira o idioma nos detalhes"}
          </small>
        )}
        <div className="technical-card-bottom">
          {file ? (
            <a
              className="technical-download"
              href={"/api/files/" + book.id + "?index=" + fileIndex}
            >
              <Download size={17} />
              Baixar {file.format}{partCount > 1 ? ` · parte ${part}/${partCount}` : ""}
            </a>
          ) : source ? (
            <a
              className="technical-source-action"
              href={source.url}
              target="_blank"
              rel="noopener noreferrer"
            >
              <Search size={16} />
              Procurar na fonte
            </a>
          ) : (
            <button className="technical-source-action" onClick={onOpen}>
              <BookOpen size={16} />
              Ver detalhes
            </button>
          )}
          <StatusSelect book={book} saving={saving} onChange={onChange} />
          <div className="technical-card-actions">
            <button onClick={onOpen}>
              <BookOpen size={15} />
              {partCount > 1 ? "Ver todos os arquivos" : "Detalhes e notas"}
            </button>
            {source && file && (
              <a href={source.url} target="_blank" rel="noopener noreferrer">
                {file ? "Fonte e atualizações" : "Procurar na fonte"}
                <ExternalLink size={14} />
              </a>
            )}
          </div>
          <div className="technical-search-slot">
            <EditionSearch book={book} />
            <OfflineBook book={book}/>
          </div>
          {book.manualStatus === "downloaded" && !book.filePresent && (
            <small className="technical-missing-file">
              Marcado sem arquivo local
            </small>
          )}
        </div>
      </div>
    </article>
  );
}

export function TechnicalGuide({
  guide,
}: {
  guide: Catalog["technicalGuide"];
}) {
  if (!guide?.length) return null;
  return (
    <details className="technical-guide">
      <summary>
        Guia da Biblioteca Zero{" "}
        <span>Uso, aquisição e organização offline</span>
      </summary>
      <div>
        {guide.map((section) => (
          <details key={section.title}>
            <summary>{section.title}</summary>
            <div className="technical-guide-content">
              {section.rows.map((row, index) => (
                <div className="technical-guide-row" key={index}>
                  {row.map((value, col) =>
                    col === 0 ? (
                      <strong key={col}>{value}</strong>
                    ) : (
                      <p key={col}>{value}</p>
                    ),
                  )}
                </div>
              ))}
            </div>
          </details>
        ))}
      </div>
    </details>
  );
}

export function OfflineLibrary({ offline }: { offline: Catalog["offline"] }) {
  return (
    <section
      className="offline-library"
      aria-label="Downloads da Biblioteca Zero"
    >
      <div>
        <Download size={28} />
        <h2>Conhecimento para levar com você.</h2>
        <p>
          Baixe os arquivos e guarde uma cópia no Mac. Depois, extraia o ZIP e
          copie os livros para o leitor.
        </p>
      </div>
      <div className="offline-packages">
        {offline?.bundles.map((bundle) => (
          <a
            key={bundle.name}
            href={"/api/offline/technical/" + bundle.name + ".zip"}
          >
            <strong>{bundle.label}</strong>
            <span>
              {bundle.files} arquivos · {bundle.resources}{" "}
              {bundle.resources === 1 ? "referência" : "referências"} ·{" "}
              {new Intl.NumberFormat("pt-BR", {
                maximumFractionDigits: 1,
              }).format(bundle.bytes / (bundle.bytes >= 1e9 ? 1e9 : 1e6))}{" "}
              {bundle.bytes >= 1e9 ? "GB" : "MB"}
            </span>
            <Download size={18} />
          </a>
        )) || (
          <p>
            Preparando arquivos locais. As referências sem arquivo continuam
            acessíveis pelas fontes.
          </p>
        )}
      </div>
      <p className="offline-format-note">
        Xteink: priorize o pacote EPUB. KOReader: EPUB e PDFs originais, com
        diagramas e fórmulas. O índice do pacote informa idioma, versão,
        conteúdo parcial e fontes. Mantenha uma segunda cópia para preservação.
      </p>
    </section>
  );
}
