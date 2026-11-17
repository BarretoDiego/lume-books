import { useEffect, useMemo, useState } from "react";
import { ArrowRight, BookOpen, CheckCircle2 } from "lucide-react";
import { Cover, StatusSelect } from "./components";
import type { Book, ReadingRoute, Status } from "./types";
import { buildTimeline, type TimelineMode } from "./timeline";

type Props = {
  books: Book[];
  route?: ReadingRoute;
  saving: Set<string>;
  onOpen: (id: string) => void;
  onChange: (book: Book, status: Status) => void;
};

function shortDescription(book: Book) {
  const text = (
    book.description ||
    book.readingNotes ||
    `Uma leitura sobre ${book.category.toLowerCase()}.`
  )
    .replace(/\s+/g, " ")
    .trim();
  if (text.length <= 260) return text;
  const excerpt = text.slice(0, 257);
  return excerpt.slice(0, excerpt.lastIndexOf(" ")) + "…";
}

function TimelineRow({
  book,
  number,
  next,
  history,
  saving,
  reason,
  onOpen,
  onChange,
}: {
  book: Book;
  number?: number;
  next?: boolean;
  history?: boolean;
  reason?: string;
  saving: boolean;
  onOpen: () => void;
  onChange: (status: Status) => void;
}) {
  const timestamp = book.updatedAt ? Date.parse(book.updatedAt) : NaN;
  return (
    <li
      className={`timeline-row ${next ? "is-next" : ""} ${history ? "is-history" : ""}`}
      data-book-id={book.id}
    >
      <span className="timeline-marker" aria-hidden="true">
        {history ? (
          <CheckCircle2 size={18} />
        ) : number ? (
          String(number).padStart(2, "0")
        ) : (
          <BookOpen size={18} />
        )}
      </span>
      <div className="timeline-card">
        <div className="timeline-card-intro">
          <button
            className="timeline-art"
            onClick={onOpen}
            tabIndex={-1}
            aria-hidden="true"
          >
            <Cover book={book} />
          </button>
          <div className="timeline-book">
            {next && (
              <span className="timeline-next-label">
                Próxima sugestão <ArrowRight size={13} />
              </span>
            )}
            <button className="timeline-title" onClick={onOpen}>
              {book.title}
            </button>
            <p className="timeline-author">{book.author}</p>
            <p className="timeline-description">{shortDescription(book)}</p>
            {reason && (
              <p className="timeline-reason">
                <strong>Por que agora</strong> {reason}
              </p>
            )}
          </div>
        </div>
        <div className="timeline-card-footer">
          <StatusSelect book={book} saving={saving} onChange={onChange} />
          <button className="timeline-details" onClick={onOpen}>
            Ver detalhes <ArrowRight size={14} />
          </button>
        </div>
        {book.acquisitionStatus === "purchased" && (
          <span className="timeline-owned">Compra informada</span>
        )}
        {history &&
          (Number.isFinite(timestamp) ? (
            <time className="timeline-record-date" dateTime={book.updatedAt!}>
              Registrado em{" "}
              {new Date(timestamp).toLocaleDateString("pt-BR", {
                day: "2-digit",
                month: "short",
                year: "numeric",
              })}
            </time>
          ) : (
            <span className="timeline-undated">Sem data registrada</span>
          ))}
      </div>
    </li>
  );
}

export function ReadingTimeline({
  books,
  route,
  saving,
  onOpen,
  onChange,
}: Props) {
  const [limit, setLimit] = useState(12);
  const [mode, setMode] = useState<TimelineMode>(() => {
    try {
      return localStorage.getItem("biblioteca.timeline-order") === "original"
        ? "original"
        : "balanced";
    } catch {
      return "balanced";
    }
  });
  useEffect(() => {
    setLimit(12);
    try {
      localStorage.setItem("biblioteca.timeline-order", mode);
    } catch {}
  }, [mode, route?.id]);
  const timeline = useMemo(
    () => buildTimeline(books, route, mode),
    [books, route, mode],
  );
  return (
    <div className="reading-timeline">
      <header className="timeline-heading">
        <div>
          <h2>Seu caminho de leitura.</h2>
          <p>
            {route?.title ||
              (mode === "balanced"
                ? "Alternando vozes e formas de ler"
                : "Prioridades da biblioteca")}
          </p>
        </div>
        <details className="timeline-method">
          <summary>
            {route
              ? "Sobre este roteiro"
              : `${mode === "balanced" ? "Percurso equilibrado" : "Ordem original"} · ajustar`}
          </summary>
          {!route && (
            <label className="timeline-order">
              Ordenar sugestões
              <select
                aria-label="Ordem das sugestões"
                value={mode}
                onChange={(event) =>
                  setMode(event.target.value as TimelineMode)
                }
              >
                <option value="balanced">Percurso equilibrado</option>
                <option value="original">Ordem original</option>
              </select>
            </label>
          )}

          <p>
            {route
              ? "Este roteiro mostra somente as obras de suas etapas e preserva a sequência escolhida."
              : "A abertura é uma escolha editorial: intercala diário, romance, contos, poesia e ensaio. Depois, as prioridades do acervo orientam a ordem, com alternância de autoria e formato e preferência leve por exemplares disponíveis. Não há datas obrigatórias nem estimativas de duração. Você pode voltar à ordem original a qualquer momento."}{" "}
            Livros em andamento e concluídos saem das próximas sugestões. As
            aquisições marcadas fora do plano continuam fora dele; uma leitura
            que você iniciar ou concluir ainda aparece no seu acompanhamento.
          </p>
          <p>
            Referências da curadoria:{" "}
            <a
              href="https://www.companhiadasletras.com.br/9788535923698-a-cabeca-do-santo-3137/p"
              target="_blank"
              rel="noreferrer"
            >
              A cabeça do santo
            </a>{" "}
            ·{" "}
            <a
              href="https://www.companhiadasletras.com.br/livro/9788556520890/redemoinho-em-dia-quente"
              target="_blank"
              rel="noreferrer"
            >
              Redemoinho em dia quente
            </a>
            .
          </p>
        </details>
      </header>
      <div className="timeline-path">
        <div className="timeline-plan">
          {timeline.current.length > 0 && (
            <section className="timeline-current" aria-label="Em leitura">
              <h3>
                <BookOpen size={17} /> Em leitura{" "}
                <small>{timeline.current.length}</small>
              </h3>
              {timeline.current.length ? (
                <ol className="timeline-track">
                  {timeline.current.map((book) => (
                    <TimelineRow
                      key={book.id}
                      book={book}
                      saving={saving.has(book.id)}
                      onOpen={() => onOpen(book.id)}
                      onChange={(status) => onChange(book, status)}
                    />
                  ))}
                </ol>
              ) : (
                <p className="timeline-empty">
                  Você ainda não marcou uma leitura em andamento.
                </p>
              )}
            </section>
          )}
          <section
            className="timeline-upcoming"
            aria-label="Próximas sugestões"
          >
            <h3>
              Próximas sugestões <small>{timeline.upcoming.length}</small>
            </h3>
            <p className="timeline-explanation">
              Leia na sua ordem; o percurso acompanha.
            </p>
            {timeline.upcoming.length ? (
              <ol className="timeline-track">
                {timeline.upcoming
                  .slice(0, limit)
                  .map(({ book, reason }, index) => (
                    <TimelineRow
                      key={book.id}
                      book={book}
                      number={index + 1}
                      next={index === 0}
                      reason={reason}
                      saving={saving.has(book.id)}
                      onOpen={() => onOpen(book.id)}
                      onChange={(status) => onChange(book, status)}
                    />
                  ))}
              </ol>
            ) : (
              <p className="timeline-empty">
                Nenhuma sugestão pendente nesta seleção.
              </p>
            )}
            {limit < timeline.upcoming.length && (
              <button
                className="timeline-more button"
                onClick={() => setLimit((current) => current + 20)}
              >
                Mostrar mais sugestões{" "}
                <span>{timeline.upcoming.length - limit} restantes</span>
              </button>
            )}
          </section>
        </div>
        <section className="timeline-completed" aria-label="Concluídos">
          <h3>
            <CheckCircle2 size={17} /> Concluídos{" "}
            <small>{timeline.completed.length}</small>
          </h3>
          <p className="timeline-explanation">
            Ordem pela última atualização registrada. Leituras sem data aparecem
            depois.
          </p>
          {timeline.completed.length ? (
            <ol className="timeline-track">
              {timeline.completed.map((book) => (
                <TimelineRow
                  key={book.id}
                  book={book}
                  history
                  saving={saving.has(book.id)}
                  onOpen={() => onOpen(book.id)}
                  onChange={(status) => onChange(book, status)}
                />
              ))}
            </ol>
          ) : (
            <p className="timeline-empty">
              Suas leituras concluídas aparecerão aqui.
            </p>
          )}
        </section>
      </div>
    </div>
  );
}
