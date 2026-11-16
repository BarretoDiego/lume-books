import { useEffect, useId, useRef, useState } from "react";
import {
  BookOpen,
  Check,
  ChevronDown,
  CloudDownload,
  Download,
  FileCheck2,
  LibraryBig,
  ExternalLink,
  X,
  Save,
  RotateCcw,
  FolderOpen,
  FileWarning,
  ShoppingBag,
  Headphones,
  ArrowRight,
} from "lucide-react";
import type { Book, Status } from "./types";
import { statusLabels, bookVolumeLabel, isMarkedWithoutFile } from "./types";
import {BookMetadata} from './BookMetadata';

export const StatusIcon = ({
  status,
  size = 17,
}: {
  status: Status;
  size?: number;
}) => {
  const Icon =
    status === "owned"
      ? ShoppingBag
      : status === "pending"
        ? CloudDownload
        : status === "downloaded"
          ? Download
          : status === "reading"
            ? BookOpen
            : Check;
  return <Icon size={size} aria-hidden="true" />;
};

export function annaSearch(book: Book) {
  const url = new URL("https://annas-archive.gl/search");
  url.searchParams.set("q", `${book.title} ${book.author}`);
  url.searchParams.set("lang", book.language);
  if (book.volume !== "hq") url.searchParams.set("ext", "epub");
  return url.toString();
}

export function Brand() {
  return (
    <div className="brand">
      <LibraryBig size={39} strokeWidth={1.45} aria-hidden="true" />
      <span>
        Minha
        <br />
        biblioteca
      </span>
    </div>
  );
}

export function Cover({
  book,
  large = false,
  alignBottom = false,
}: {
  book: Book;
  large?: boolean;
  alignBottom?: boolean;
}) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [book.cover?.url]);
  const palette = book.number % 6;
  return (
    <div
      className={`cover ${large ? "cover-large" : ""} cover-tone-${palette}`}
    >
      {book.cover && !failed ? (
        book.cover.crop && book.cover.width && book.cover.height ? (
          <svg
            className="cover-viewport"
            role="img"
            aria-label={`Capa de ${book.title}`}
            viewBox={`${book.cover.crop.x} ${book.cover.crop.y} ${book.cover.crop.width} ${book.cover.crop.height}`}
            preserveAspectRatio={
              alignBottom ? "xMidYMax meet" : "xMidYMin meet"
            }
          >
            <image
              href={book.cover.url}
              x="0"
              y="0"
              width={book.cover.width}
              height={book.cover.height}
              onError={() => setFailed(true)}
            />
          </svg>
        ) : (
          <img
            src={book.cover.url}
            alt={`Capa de ${book.title}`}
            loading="lazy"
            onError={() => setFailed(true)}
          />
        )
      ) : (
        <div className="cover-fallback">
          <span className="cover-author">{book.author}</span>
          <span className="cover-title">{book.title}</span>
          <span className="cover-missing">Capa indisponível</span>
        </div>
      )}
    </div>
  );
}

export function StatusSelect({
  book,
  saving,
  onChange,
}: {
  book: Book;
  saving: boolean;
  onChange: (status: Status) => void;
}) {
  const hintId = useId();
  const next: Status = book.status === "reading" ? "read" : "reading";
  const action = book.status === "reading"
    ? "Concluir leitura"
    : book.status === "read" ? "Reler" : "Começar leitura";
  const actionLabel = book.status === "read"
    ? `Reler ${book.title}` : `${action} de ${book.title}`;
  const options: [Status, string][] = [
    [book.filePresent ? "downloaded" : "pending", "Não iniciado"],
    ["owned", statusLabels.owned],
    ["reading", statusLabels.reading],
    ["read", statusLabels.read],
  ];
  if (book.canEdit === false) {
    return (
      <div className={`status-control status-${book.status} status-readonly`}>
        <StatusIcon status={book.status} />
        <span>{statusLabels[book.status]}</span>
      </div>
    );
  }
  return (
    <div
      className={`status-control status-${book.status} ${saving ? "is-saving" : ""}`}
      aria-busy={saving}
    >
      <button
        type="button"
        className="status-advance"
        disabled={saving}
        aria-label={actionLabel}
        aria-describedby={hintId}
        title={`${statusLabels[book.status]} → ${statusLabels[next]}`}
        onClick={() => onChange(next)}
      >
        <StatusIcon status={book.status} size={16} />
        <span className="status-copy">
          <span className="status-current">{statusLabels[book.status]}</span>
          <span className="status-next">
            {saving ? "Salvando…" : book.status === "reading" ? "Concluir" : book.status === "read" ? "Reler" : "Começar"}
          </span>
        </span>
        <ArrowRight className="status-direction" size={14} aria-hidden="true" />
      </button>
      <span id={hintId} className="sr-only">
        {statusLabels[book.status]}. Um clique para marcar como {statusLabels[next]}.
      </span>
      <div className="status-options" title="Escolher outro status">
        <ChevronDown size={15} aria-hidden="true" />
        <select
          aria-label={`Status de ${book.title}`}
          value={book.status}
          disabled={saving}
          onChange={(event) => onChange(event.target.value as Status)}
        >
          {options.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}

export function BookCard({
  book,
  saving,
  onOpen,
  onChange,
  onRead,
  onListen,
}: {
  book: Book;
  saving: boolean;
  onOpen: () => void;
  onChange: (status: Status) => void;
  onRead: (index: number) => void;
  onListen?: (index: number) => void;
}) {
  const epubIndex = book.files.findIndex((file) => file.format === "EPUB");
  return (
    <article className="book-card" data-book-id={book.id}>
      <button
        className="book-cover-button"
        onClick={onOpen}
        aria-label={`Ver detalhes de ${book.title}`}
      >
        <Cover book={book} alignBottom />
        {book.filePresent && (
          <span className="file-seal" title="Arquivo encontrado na biblioteca">
            <FileCheck2 size={14} />
            <span className="sr-only">Arquivo local disponível</span>
          </span>
        )}
      </button>
      <div className="shelf-book-info">
        <button className="book-title-button" onClick={onOpen}>
          <h2>{book.title}</h2>
        </button>
        <p className="book-author">{book.author}</p>
        <StatusSelect book={book} saving={saving} onChange={onChange} />
        <div
          className={`book-availability ${book.filePresent ? "has-file" : ""}`}
        >
          {epubIndex >= 0 ? (
            <div className="shelf-reading-actions">
              <button
                className="card-read"
                aria-label={`Ler ${book.title}`}
                onClick={() => onRead(epubIndex)}
              >
                <BookOpen size={14} />
                Ler
              </button>
              {onListen && (
                <button
                  className="card-listen"
                  aria-label={`Ouvir ${book.title}`}
                  onClick={() => onListen(epubIndex)}
                >
                  <Headphones size={14} />
                  Ouvir
                </button>
              )}
            </div>
          ) : isMarkedWithoutFile(book) ? (
            <>
              <FileWarning size={12} />
              <span>Arquivo não localizado</span>
            </>
          ) : book.filePresent ? (
            <>
              <FileCheck2 size={12} />
              <span>{book.files[0]?.format} no acervo</span>
            </>
          ) : (
            <span className="shelf-awaiting-file">
              Ainda sem arquivo digital
            </span>
          )}
        </div>
        <a
          className="anna-search-link"
          href={annaSearch(book)}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`Buscar ${book.title} no Anna’s Archive`}
        >
          <ExternalLink size={12} />
          Buscar edição
        </a>
      </div>
    </article>
  );
}

export function BookDetails({
  book,
  saving,
  onClose,
  onSave,
  onRead,
  onListen,
}: {
  book: Book;
  saving: boolean;
  onClose: () => void;
  onSave: (status: Status | null, notes: string) => Promise<boolean>;
  onListen?: (index: number) => void;
  onRead: (index: number) => void;
}) {
  const titleId = useId();
  const notesId = useId();
  const panel = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const [notes, setNotes] = useState(book.notes);
  const dirty = notes !== book.notes;
  const closeSafely = () => {
    if (
      !dirty ||
      window.confirm("Você tem notas não salvas. Deseja fechar sem salvar?")
    )
      onClose();
  };
  const closeSafelyRef = useRef(closeSafely);
  closeSafelyRef.current = closeSafely;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement;
    close.current?.focus();
    const keydown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeSafelyRef.current();
      }
      if (event.key !== "Tab") return;
      const items = [
        ...panel.current!.querySelectorAll<HTMLElement>(
          "button:not([disabled]),a[href],select:not([disabled]),textarea,input:not([disabled])",
        ),
      ].filter((item) => item.getClientRects().length > 0);
      const first = items[0],
        last = items.at(-1);
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      }
      if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    };
    document.addEventListener("keydown", keydown);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", keydown);
      document.body.style.overflow = overflow;
      previous?.focus();
    };
  }, []);
  const search = encodeURIComponent(`${book.title} ${book.author}`);
  return (
    <div
      className="dialog-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) closeSafely();
      }}
    >
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={`detail-panel ${book.volume === "technical" ? "technical-detail" : ""}`}
      >
        <button
          ref={close}
          className="icon-button detail-close"
          aria-label="Fechar detalhes"
          onClick={closeSafely}
        >
          <X size={21} />
        </button>
        <div className="detail-intro">
          <Cover book={book} large />
          <div>
            <p className="detail-volume">
              {bookVolumeLabel(book)} ·{" "}
              {book.volume === "technical"
                ? "Referência"
                : book.volume === "hq"
                  ? "Indicação"
                  : "Obra"}{" "}
              {book.number}
            </p>
            <h2 id={titleId}>{book.title}</h2>
            <p className="detail-author">
              {book.volume === "technical" ? "Fonte: " : ""}
              {book.author}
            </p>
            <p className="detail-category">
              {(book.areas || [book.category]).join(" · ")}
            </p>
            {book.ownedPhysical && (
              <span className="physical-ownership">
                <ShoppingBag size={14} /> Exemplar físico na sua estante
              </span>
            )}
            {book.inUnified === false && (
              <p className="detail-difficulty">Mantido do catálogo anterior</p>
            )}
            {book.difficulty && (
              <p className="detail-difficulty">{book.difficulty}</p>
            )}
          </div>
        </div>
        <section className="detail-section">
          <h3>Seu acompanhamento</h3>
          <StatusSelect
            book={book}
            saving={saving}
            onChange={(status) => void onSave(status, notes)}
          />
          <div className={`availability ${book.filePresent ? "has-file" : ""}`}>
            <FolderOpen size={18} />
            <span>
              {book.filePresent
                ? `${book.files.length === 1 ? "Arquivo encontrado" : `${book.files.length} arquivos encontrados`} na biblioteca`
                : book.status === "downloaded"
                  ? "Marcado como baixado; arquivo não localizado no acervo"
                  : book.status === "pending"
                    ? "Nenhum arquivo encontrado na biblioteca"
                    : book.status === "owned"
                      ? "Compra informada; arquivo digital ainda não localizado"
                      : "Leitura marcada; sem arquivo no acervo"}
            </span>
          </div>
          {isMarkedWithoutFile(book) && (
            <p className="availability-help">
              O catálogo verifica a pasta da biblioteca. Organize o arquivo
              nessa pasta e use “Atualizar arquivos” para confirmar sua
              presença.
            </p>
          )}
          {book.manualStatus && (
            <button
              className="text-button automatic-status"
              disabled={saving || book.canEdit === false}
              onClick={() => void onSave(null, notes)}
            >
              <RotateCcw size={14} />
              Usar status automático dos arquivos
            </button>
          )}
        </section>
        {book.description && (
          <section className="detail-section">
            <h3>
              {book.volume === "technical"
                ? "O que permite aprender"
                : "Por que ler"}
            </h3>
            <p>{book.description}</p>
          </section>
        )}
        {book.communityRating && (
          <section className="detail-section community-reception">
            <h3>Recepção entre leitores</h3>
            {book.communityRating.rating != null && (
              <p>
                <strong>
                  {book.communityRating.rating.toLocaleString("pt-BR")} / 5
                </strong>{" "}
                · {book.communityRating.count?.toLocaleString("pt-BR")}{" "}
                avaliações na página consultada.
              </p>
            )}
            <p>{book.communityRating.note}</p>
            <p>
              Consulta:{" "}
              {new Date(
                book.communityRating.checkedAt + "T12:00:00",
              ).toLocaleDateString("pt-BR")}
              .{" "}
              <a
                href={book.communityRating.url}
                target="_blank"
                rel="noopener noreferrer"
              >
                Ver avaliações no {book.communityRating.source}
              </a>
            </p>
          </section>
        )}
        {book.readingNotes && (
          <section className="detail-section">
            <h3>Sobre esta leitura</h3>
            <p>{book.readingNotes}</p>
          </section>
        )}
        {book.volume === "technical" && (
          <section className="detail-section">
            <h3>Consulta e uso</h3>
            <dl className="technical-usage">
              <dt>Conhecimento prévio</dt>
              <dd>{book.prerequisites || "Não informado"}</dd>
              <dt>Leitura nos dispositivos</dt>
              <dd>{book.deviceNotes}</dd>
              <dt>Planejamento</dt>
              <dd>Fora da timeline planejada.</dd>
            </dl>
            {book.cautions && (
              <p className="technical-caution">{book.cautions}</p>
            )}
            {(book.references?.length || 0) > 1 && (
              <details className="technical-crossreferences">
                <summary>
                  Usos em {book.references!.length} referências da planilha
                </summary>
                {book.references!.map((ref) => (
                  <div key={ref.sourceId}>
                    <strong>{ref.area}</strong>
                    <p>{ref.description}</p>
                    <p>Conhecimento prévio: {ref.prerequisites}</p>
                    {ref.cautions && <p>{ref.cautions}</p>}
                  </div>
                ))}
              </details>
            )}
          </section>
        )}
        <BookMetadata metadata={book.metadata}/>
        {book.edition && (
          <section className="detail-section">
            <h3>Sobre a edição</h3>
            <p>{book.edition}</p>
          </section>
        )}
        <section className="detail-section">
          <h3>Onde encontrar</h3>
          {book.files.map((file, index) => (
            <div className="local-file" key={file.path}>
              <FileCheck2 size={21} />
              <div>
                <strong>{file.format} salvo</strong>
                <span>{file.name}</span>
                <small>
                  {new Intl.NumberFormat("pt-BR", {
                    maximumFractionDigits: 1,
                  }).format(file.bytes / 1024 / 1024)}{" "}
                  MB
                </small>
                {book.volume === "technical" && (
                  <span>
                    {file.language === "pt"
                      ? "Português"
                      : file.language === "en"
                        ? "Inglês"
                        : "Idioma informado na fonte"}{" "}
                    ·{" "}
                    {file.coverage === "chapters"
                      ? "Capítulos disponíveis"
                      : file.coverage === "selection"
                        ? "Documentação selecionada"
                        : "Obra completa"}
                  </span>
                )}
                {file.license && <small>{file.license}</small>}
                {file.translator && <span>Tradução: {file.translator}</span>}
                {file.edition && <span>{file.edition}</span>}
                {file.quality?.scannedPages === true && (
                  <span className="file-quality-note">
                    PDF digitalizado; o texto não é selecionável.
                  </span>
                )}
              </div>
              <div className="local-file-actions">
                {file.format === "EPUB" && onListen && (
                  <button
                    className="button small"
                    onClick={() => onListen(index)}
                  >
                    <Headphones size={16} />
                    Ouvir · prévia
                  </button>
                )}
                {file.format === "EPUB" && (
                  <button
                    className="button small read-file-button"
                    onClick={() => {
                      if (
                        !dirty ||
                        window.confirm(
                          "Você tem notas não salvas. Abrir o leitor sem salvar essas notas?",
                        )
                      )
                        onRead(index);
                    }}
                  >
                    <BookOpen size={16} />
                    Ler EPUB
                  </button>
                )}
                <a
                  className="button button-primary small"
                  href={`/api/files/${book.id}?index=${index}`}
                >
                  <Download size={16} />
                  Salvar {file.format}
                </a>
              </div>
            </div>
          ))}
          {!book.filePresent && (
            <p className="access-copy">
              {book.access ||
                "Consulte as edições disponíveis e confira o formato antes de baixar ou comprar."}
            </p>
          )}
          <div className="source-links">
            {book.volume !== "technical" && (
              <a
                href={annaSearch(book)}
                target="_blank"
                rel="noopener noreferrer"
              >
                <ExternalLink size={15} />
                Buscar no Anna’s Archive
              </a>
            )}
            {book.sources.map((source) => (
              <a
                href={source.url}
                key={source.url}
                target="_blank"
                rel="noreferrer"
              >
                <ExternalLink size={15} />
                {source.label.includes("gutenberg")
                  ? "Edição gratuita no Gutenberg"
                  : source.label.includes("rosalux")
                    ? "PDF autorizado na Fundação Rosa Luxemburgo"
                    : book.volume === "technical"
                      ? "Abrir fonte oficial / projeto"
                      : `Ver edição · ${source.label}`}
              </a>
            ))}
            {book.files.map(
              (file) =>
                file.sourceUrl && (
                  <a
                    href={file.sourceUrl}
                    key={file.sourceUrl}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <ExternalLink size={15} />
                    Ver origem do arquivo
                  </a>
                ),
            )}
            {book.volume !== "technical" && (
              <>
                <a
                  href={
                    book.bibliographicUrl ||
                    `https://openlibrary.org/search?q=${search}`
                  }
                  target="_blank"
                  rel="noreferrer"
                >
                  <ExternalLink size={15} />
                  {book.bibliographicUrl
                    ? "Consultar ficha da edição"
                    : "Buscar edição na Open Library"}
                </a>
                <a
                  href={`https://www.google.com/search?tbm=bks&q=${search}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  <ExternalLink size={15} />
                  Buscar edição no Google Livros
                </a>
              </>
            )}
          </div>
          <p className="access-note">
            {book.volume === "technical"
              ? "A fonte foi informada na planilha. Confirme versão, licença, formato e disponibilidade no projeto; o cadastro não significa que os arquivos já estejam salvos."
              : "As buscas ajudam a encontrar edições; não são links de download. O formato e a disponibilidade dependem da fonte."}
          </p>
        </section>
        <section className="detail-section">
          <label htmlFor={notesId} className="section-label">
            Suas notas
          </label>
          <textarea
            id={notesId}
            value={notes}
            maxLength={5000}
            rows={4}
            disabled={book.canEdit === false}
            onChange={(event) => setNotes(event.target.value)}
            placeholder="Uma ideia, uma indicação, uma passagem para revisitar…"
          />
          <div className="notes-footer">
            <span>
              {dirty
                ? "Alterações não salvas"
                : book.updatedAt
                  ? "Notas salvas"
                  : "Só você verá estas notas"}
            </span>
            <button
              className="button button-primary"
              disabled={saving || !dirty || book.canEdit === false}
              onClick={() =>
                void onSave(book.manualStatus || book.status, notes)
              }
            >
              <Save size={16} />
              {saving ? "Salvando…" : "Salvar notas"}
            </button>
          </div>
        </section>
        {book.cover && (
          <p className="cover-credit">
            {book.cover.sourceUrl ? (
              <a href={book.cover.sourceUrl} target="_blank" rel="noreferrer">
                Capa: {book.cover.source}
              </a>
            ) : (
              book.cover.source
            )}
          </p>
        )}
      </div>
    </div>
  );
}
