import { BookMarked, ExternalLink } from "lucide-react";
import type { Book } from "./types";
const label = (relation: string, verified: boolean) =>
  relation === "inspired"
    ? "Sugestão temática da curadoria"
    : relation === "participation"
      ? "Obra ou participação do artista"
      : relation === "indirect"
        ? "Referência indireta"
        : relation === "reading"
          ? "Leitura ou apreço declarado"
          : verified
            ? "Indicação documentada"
            : "Indicação relatada na pesquisa";
export function MusicContext({ book }: { book: Book }) {
  if (!book.musicReferences?.length) return null;
  return (
    <section
      className="detail-section music-context"
      aria-label="Relação com a Biblioteca dos MCs"
    >
      <div className="music-context-heading">
        <h3>
          <BookMarked size={17} /> A Biblioteca dos MCs
        </h3>
        {book.musicPriority && (
          <span>Prioridade de aquisição {book.musicPriority}/20</span>
        )}
      </div>
      {book.musicReferences.map((r, i) => (
        <article key={i}>
          <div>
            <strong>{r.artist}</strong>
            <span>{label(r.relation, r.verified)}</span>
          </div>
          <p>{r.note}</p>
          {r.sourceUrl && /^https?:\/\//.test(r.sourceUrl) && (
            <a href={r.sourceUrl} target="_blank" rel="noopener noreferrer">
              Consultar a fonte <ExternalLink size={12} />
            </a>
          )}
        </article>
      ))}
    </section>
  );
}
