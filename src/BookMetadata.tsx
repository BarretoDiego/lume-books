import { BookMarked, ExternalLink } from "lucide-react";
import type {
  BibliographicEdition,
  BibliographicMetadata,
  MetadataSource,
} from "./types";
const safeLink = (url: string) =>
  /^https?:\/\//.test(url) || /^\/api\/files\//.test(url);
const gapLabels: Record<string, string> = {
  isbn: "ISBN",
  publisher: "editora",
  editionDate: "data da edição",
  pageCount: "número de páginas",
  officialSource: "ficha oficial",
  originalYear: "ano da publicação original",
};
function date(value: string) {
  if (/^\d{4}$/.test(value)) return value;
  if (/^\d{4}-\d{2}-\d{2}/.test(value)) {
    const d = new Date(value.slice(0, 10) + "T12:00:00");
    return Number.isNaN(d.valueOf()) ? value : d.toLocaleDateString("pt-BR");
  }
  return value;
}
function language(value: string) {
  try {
    return (
      new Intl.DisplayNames(["pt-BR"], { type: "language" }).of(value) || value
    );
  } catch {
    return value;
  }
}
function Sources({
  ids,
  sources,
}: {
  ids: string[];
  sources: MetadataSource[];
}) {
  return (
    <div className="metadata-source-links">
      {ids
        .map((id) => sources.find((s) => s.id === id))
        .filter((s): s is MetadataSource => Boolean(s && safeLink(s.url)))
        .map((s) => (
          <a key={s.id} href={s.url} target="_blank" rel="noopener noreferrer">
            {s.label}
            <ExternalLink size={12} />
          </a>
        ))}
    </div>
  );
}
function Edition({
  edition: e,
  sources,
}: {
  edition: BibliographicEdition;
  sources: MetadataSource[];
}) {
  const local = e.scope === "local";
  const fields: [string, string | undefined][] = [
    ["Título", e.title],
    ["Autoria", e.authors?.join("; ")],
    ["Editora", e.publisher],
    [
      "Publicação desta edição",
      e.publicationDate ? date(e.publicationDate) : undefined,
    ],
    ["Idioma informado na fonte", e.languages?.map(language).join("; ")],
    [
      "Páginas",
      e.pageCount ? e.pageCount.toLocaleString("pt-BR") : e.pagination,
    ],
    ["Formato", e.format],
    ["Edição", e.editionName],
    ["Série / coleção", e.series],
    ["Dimensões", e.dimensions],
    ["Tradução", e.translators?.join("; ")],
    ["Ilustração", e.illustrators?.join("; ")],
    ["Outros créditos", e.contributors?.join("; ")],
    ["ISBN-13", e.isbn13?.join(" · ")],
    ["ISBN-10", e.isbn10?.join(" · ")],
    ["DOI", e.identifiers?.doi?.join(" · ")],
    ["OCLC", e.identifiers?.oclc?.join(" · ")],
    ["LCCN", e.identifiers?.lccn?.join(" · ")],
    ["Licença", e.license],
  ];
  return (
    <details className="metadata-edition" open={local}>
      <summary>
        <span>
          {local ? "Arquivo no acervo" : "Edição de referência"}
          {e.format ? " · " + e.format : ""}
        </span>
        <small>
          {[e.publisher, e.publicationDate?.match(/\d{4}/)?.[0]]
            .filter(Boolean)
            .join(" · ") || e.title}
        </small>
      </summary>
      <dl>
        {fields
          .filter(([, v]) => v)
          .map(([key, value]) => (
            <div key={key}>
              <dt>{key}</dt>
              <dd>{value}</dd>
            </div>
          ))}
      </dl>
      {e.licenseUrl && safeLink(e.licenseUrl) && (
        <a href={e.licenseUrl} target="_blank" rel="noopener noreferrer">
          Consultar licença
        </a>
      )}
      <Sources ids={e.sourceIds} sources={sources} />
    </details>
  );
}
export function BookMetadata({
  metadata: m,
}: {
  metadata?: BibliographicMetadata | null;
}) {
  if (!m) return null;
  const facts: [string, string | undefined][] = [
    ["Autoria", m.work.authors.join("; ")],
    [
      "Título de origem nos créditos",
      m.work.sourceEditionTitle || m.work.originalTitle,
    ],
    [
      "Idioma usado na tradução",
      m.work.translationSourceLanguage || m.work.originalLanguage,
    ],
    [
      "Publicação original informada",
      m.work.originalPublicationYear
        ? String(m.work.originalPublicationYear)
        : undefined,
    ],
    ["Instituição", m.resource?.institution],
    ["Tipo de referência", m.resource?.type],
  ];
  const sources = m.sources.filter((s) => safeLink(s.url));
  const localEditions = m.editions.filter((e) => e.scope === "local");
  const references = m.editions.filter((e) => e.scope !== "local");
  return (
    <section
      className="detail-section bibliographic-metadata"
      aria-labelledby="bibliographic-metadata-title"
    >
      <div className="metadata-heading">
        <h3 id="bibliographic-metadata-title">
          <BookMarked size={17} />
          Ficha bibliográfica
        </h3>
        <span>
          {sources.length} {sources.length === 1 ? "fonte" : "fontes"}
        </span>
      </div>
      <dl className="metadata-work-facts">
        {facts
          .filter(([, value]) => value)
          .map(([key, value]) => (
            <div key={key}>
              <dt>{key}</dt>
              <dd>{value}</dd>
            </div>
          ))}
      </dl>
      {m.identityNotes?.map((note, index) => (
        <p className="metadata-identity-note" key={index}>
          {note}
        </p>
      ))}
      {m.work.subjects.length > 0 && (
        <details className="metadata-subjects">
          <summary>Assuntos e temas · {m.work.subjects.length}</summary>
          <div>
            {m.work.subjects.map((s) => (
              <span key={s}>{s}</span>
            ))}
          </div>
        </details>
      )}
      {m.resource?.licenses
        ?.filter((l) => l.name)
        .map((l, index) => (
          <p className="metadata-license" key={index}>
            Licença:{" "}
            {l.url && safeLink(l.url) ? (
              <a href={l.url} target="_blank" rel="noopener noreferrer">
                {l.name}
              </a>
            ) : (
              l.name
            )}
          </p>
        ))}
      {m.resource?.access?.filter(safeLink).map((url) => (
        <a
          className="metadata-resource-link"
          key={url}
          href={url}
          target="_blank"
          rel="noopener noreferrer"
        >
          Abrir referência oficial
          <ExternalLink size={13} />
        </a>
      ))}
      <p className="metadata-caption">
        Dados do arquivo e das edições consultadas. Paginação, tradução e ISBN
        podem variar entre versões.
      </p>
      <div className="metadata-editions">
        {[...localEditions, ...references.slice(0, 3)].map((edition, index) => (
          <Edition
            key={edition.fileHash || index}
            edition={edition}
            sources={sources}
          />
        ))}
        {references.length > 3 && (
          <details className="metadata-more">
            <summary>
              Ver outras {references.length - 3} edições de referência
            </summary>
            {references.slice(3).map((edition, index) => (
              <Edition key={index} edition={edition} sources={sources} />
            ))}
          </details>
        )}
      </div>
      {m.gaps.length > 0 && (
        <p className="metadata-gaps">
          Ainda não confirmados nas fontes consultadas:{" "}
          {m.gaps.map((g) => gapLabels[g] || g).join(", ")}.
        </p>
      )}
      <details className="metadata-provenance">
        <summary>Fontes e registros bibliográficos</summary>
        {m.work.firstCatalogYear && (
          <p>
            Primeiro ano catalogado na biblioteca consultada:{" "}
            <strong>{m.work.firstCatalogYear}</strong>. O registro bibliográfico
            e a publicação original são informações distintas.
          </p>
        )}
        {(m.work.availableLanguages?.length || 0) > 0 && (
          <p>
            Idiomas registrados:{" "}
            {m.work.availableLanguages!.map(language).join("; ")}.
          </p>
        )}
        {(m.work.people?.length || 0) > 0 && (
          <p>Pessoas relacionadas: {m.work.people!.join("; ")}.</p>
        )}
        {(m.work.places?.length || 0) > 0 && (
          <p>Lugares relacionados: {m.work.places!.join("; ")}.</p>
        )}
        {(m.work.periods?.length || 0) > 0 && (
          <p>Períodos relacionados: {m.work.periods!.join("; ")}.</p>
        )}
        {sources.length ? (
          <ol>
            {sources.map((s) => (
              <li key={s.id}>
                <a href={s.url} target="_blank" rel="noopener noreferrer">
                  {s.label}
                  <ExternalLink size={12} />
                </a>
                <small>
                  {s.kind === "local-file"
                    ? "Metadados extraídos do arquivo"
                    : s.kind === "prior-curation"
                      ? "Curadoria anterior preservada"
                      : "Referência consultada"}{" "}
                  · {date(s.checkedAt)}
                </small>
              </li>
            ))}
          </ol>
        ) : (
          <p>Nenhuma correspondência externa confirmada nesta consulta.</p>
        )}
      </details>
    </section>
  );
}
