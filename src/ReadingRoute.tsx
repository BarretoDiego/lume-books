import { ChevronDown, ChevronRight, Route } from "lucide-react";
import type { Book, ReadingRoute as ReadingRouteData } from "./types";

type Props = {
  route: ReadingRouteData;
  books: Book[];
  onOpen: (id: string) => void;
};

export function ReadingRoute({ route, books, onOpen }: Props) {
  const byId = new Map(books.map((book) => [book.id, book]));
  return (
    <details className="reading-route">
      <summary>
        <span className="route-symbol" aria-hidden="true">
          <Route size={23} strokeWidth={1.6} />
        </span>
        <span className="route-heading">
          <span className="route-eyebrow">Percurso de leitura</span>
          <span className="route-title">{route.title}</span>
          <span className="route-count">
            {route.stages.length} etapas · {route.bookIds.length} obras
          </span>
        </span>
        <ChevronDown className="route-toggle" size={21} aria-hidden="true" />
      </summary>
      <div className="route-content">
        {route.objective && (
          <p className="route-objective">{route.objective}</p>
        )}
        <ol
          className="route-stages"
          aria-label={`Etapas do percurso ${route.title}`}
        >
          {route.stages.map((stage) => (
            <li className="route-stage" key={stage.order}>
              <span className="route-step" aria-hidden="true">
                {String(stage.order).padStart(2, "0")}
              </span>
              <div className="route-stage-content">
                <h2>
                  <span className="sr-only">Etapa {stage.order}: </span>
                  {stage.title}
                </h2>
                {stage.rationale && <p>{stage.rationale}</p>}
                <ul
                  className="route-books"
                  aria-label={`Obras da etapa ${stage.order}`}
                >
                  {stage.bookIds.map((id) => {
                    const book = byId.get(id);
                    if (!book) return null;
                    return (
                      <li key={id}>
                        <button
                          onClick={() => onOpen(id)}
                          aria-label={`Ver detalhes de ${book.title}`}
                        >
                          <span>
                            <strong>{book.title}</strong>
                            <small>{book.author}</small>
                          </span>
                          <ChevronRight size={17} aria-hidden="true" />
                        </button>
                      </li>
                    );
                  })}
                </ul>
                {stage.attention && (
                  <p className="route-attention">
                    <strong>Para observar: </strong>
                    {stage.attention}
                  </p>
                )}
                {stage.sourcesText && (
                  <p className="route-sources">
                    Referências: {stage.sourcesText}
                  </p>
                )}
              </div>
            </li>
          ))}
        </ol>
        {route.pace && <p className="route-footnote">{route.pace}</p>}
      </div>
    </details>
  );
}
