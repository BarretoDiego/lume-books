import { useMemo, useState } from "react";
import { ArrowRight, BookOpen, CheckCircle2 } from "lucide-react";
import { Cover, StatusSelect } from "./components";
import type { Book, ReadingRoute, Status } from "./types";
import { eligibleForTimeline } from "./types";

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
  onOpen,
  onChange,
}: {
  book: Book;
  number?: number;
  next?: boolean;
  history?: boolean;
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
  const timeline = useMemo(() => {
    const routeOrder = new Map(
      route?.bookIds.map((id, index) => [id, index]) || [],
    );
    const originalOrder = new Map(books.map((book, index) => [book.id, index]));
    const planned = books
      .filter(eligibleForTimeline)
      .sort(
        (a, b) =>
          (routeOrder.get(a.id) ?? Infinity) -
            (routeOrder.get(b.id) ?? Infinity) ||
          Number(b.priority) - Number(a.priority) ||
          (a.order ?? originalOrder.get(a.id)!) -
            (b.order ?? originalOrder.get(b.id)!),
      );
    const date = (book: Book) =>
      book.updatedAt && Number.isFinite(Date.parse(book.updatedAt))
        ? Date.parse(book.updatedAt)
        : 0;
    return {
      current: planned.filter((book) => book.status === "reading"),
      upcoming: planned.filter(
        (book) => book.status !== "reading" && book.status !== "read",
      ),
      completed: planned
        .filter((book) => book.status === "read")
        .sort((a, b) => date(b) - date(a)),
    };
  }, [books, route]);
  return (
    <div className="reading-timeline">
      <header className="timeline-heading">
        <h2>Seu caminho de leitura.</h2>
        <p>
          {route ? route.title : "Prioridades da biblioteca"} · As sugestões
          acompanham seu progresso e os filtros atuais.
        </p>
      </header>
      <div className="timeline-path">
        <div className="timeline-plan">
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
          <section
            className="timeline-upcoming"
            aria-label="Próximas sugestões"
          >
            <h3>
              Próximas sugestões <small>{timeline.upcoming.length}</small>
            </h3>
            <p className="timeline-explanation">
              Leia no seu ritmo e na ordem que preferir. Ao concluir uma obra, a
              próxima sugestão se ajusta.
            </p>
            {timeline.upcoming.length ? (
              <ol className="timeline-track">
                {timeline.upcoming.slice(0, limit).map((book, index) => (
                  <TimelineRow
                    key={book.id}
                    book={book}
                    number={index + 1}
                    next={index === 0}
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
