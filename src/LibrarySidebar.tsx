import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import {
  Archive,
  Smartphone,
  ChevronRight,
  ArrowDownToLine,
  ArrowUpFromLine,
  ChevronDown,
  LibraryBig,
  Search,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { Brand, StatusIcon } from "./components";
import { bookGroups, groupModes, type GroupMode } from "./groups";
import {
  normalize,
  matchesStatusFilter,
  statusLabels,
  type Book,
  type Status,
  type StatusFilter,
  type CollectionFilter,
  type Shelf,
} from "./types";

type Props = {
  onDevice?: () => void;
  canWrite?: boolean;
  passwordProtected?: boolean;
  books: Book[];
  groups: string[];
  categories: string[];
  collections: { value: CollectionFilter; label: string }[];
  shelf: Shelf;
  groupMode: GroupMode;
  group: string;
  volume: CollectionFilter;
  category: string;
  status: StatusFilter;
  open: boolean;
  saving: boolean;
  importing: boolean;
  fileInput: RefObject<HTMLInputElement | null>;
  onClose: () => void;
  onMode: (mode: GroupMode) => void;
  onGroup: (group: string) => void;
  onAll: () => void;
  onOrigin: (origin: CollectionFilter) => void;
  onCategory: (category: string) => void;
  onStatus: (status: Status) => void;
  onClear: () => void;
  onImport: (file?: File) => void;
};
const statusOrder: Status[] = [
  "reading",
  "pending",
  "downloaded",
  "owned",
  "read",
];

export function LibrarySidebar(props: Props) {
  const {
    books,
    groups,
    categories,
    collections,
    shelf,
    groupMode,
    group,
    volume,
    category,
    status,
    open,
    saving,
    importing,
    fileInput,
    onClose,
    onMode,
    onGroup,
    onAll,
    onOrigin,
    onCategory,
    onStatus,
    onClear,
    onImport,
  } = props;
  const technical = shelf === "technical";
  const canWrite = props.canWrite !== false;
  const [filter, setFilter] = useState("");
  const [mobile, setMobile] = useState(
    () => matchMedia("(max-width:800px)").matches,
  );
  const root = useRef<HTMLElement>(null),
    closeButton = useRef<HTMLButtonElement>(null),
    closeRef = useRef(onClose);
  closeRef.current = onClose;
  const counts = useMemo(() => {
    const statuses = new Map<string, number>(),
      groups = new Map<string, number>(),
      areas = new Map<string, number>();
    for (const book of books) {
      for (const value of statusOrder) if(matchesStatusFilter(book,value)) statuses.set(value, (statuses.get(value) || 0) + 1);
      for (const value of bookGroups(book, groupMode))
        groups.set(value, (groups.get(value) || 0) + 1);
      for (const area of book.areas || [book.category])
        areas.set(area, (areas.get(area) || 0) + 1);
    }
    return { statuses, groups, areas };
  }, [books, groupMode]);
  const visible = (technical ? categories : groups).filter((value) =>
    normalize(value).includes(normalize(filter.trim())),
  );
  const filtered =
    group !== "all" ||
    volume !== "all" ||
    category !== "all" ||
    status !== "all";
  const allLabel = technical
    ? "Todas as referências"
    : shelf === "comics"
      ? "Todos os quadrinhos"
      : "Todos os livros";
  const allActive =
    group === "all" && volume === "all" && (!technical || category === "all");
  const origin =
    collections.find((item) => item.value === volume)?.label || "Todas";
  useEffect(() => {
    const media = matchMedia("(max-width:800px)");
    const changed = () => setMobile(media.matches);
    media.addEventListener("change", changed);
    return () => media.removeEventListener("change", changed);
  }, []);
  useEffect(() => {
    if (!open || !mobile) return;
    const previous = document.activeElement as HTMLElement | null,
      overflow = document.body.style.overflow,
      main = document.getElementById("main"),
      oldInert = main?.inert;
    document.body.style.overflow = "hidden";
    if (main) main.inert = true;
    closeButton.current?.focus({ preventScroll: true });
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const controls = [
        ...root.current!.querySelectorAll<HTMLElement>(
          "button:not([disabled]),input:not([hidden]),select,a[href],summary",
        ),
      ].filter((el) => {
        const closed = el.closest("details:not([open])");
        return (
          el.getClientRects().length &&
          (!closed || closed.querySelector(":scope>summary") === el)
        );
      });
      const first = controls[0],
        last = controls.at(-1);
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    };
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("keydown", key);
      document.body.style.overflow = overflow;
      if (main) main.inert = Boolean(oldInert);
      previous?.focus({ preventScroll: true });
    };
  }, [open, mobile]);
  const groupRow = (label: string) => {
    const selected = technical ? category === label : group === label;
    return (
      <button
        key={label}
        className={"nav-item " + (selected ? "active" : "")}
        aria-pressed={selected}
        onClick={() => (technical ? onCategory(label) : onGroup(label))}
      >
        <span>{label}</span>
        <small>
          {(technical ? counts.areas : counts.groups).get(label) || 0}
        </small>
      </button>
    );
  };
  return (
    <aside
      id="library-navigation"
      ref={root}
      className={"sidebar " + (open ? "is-open" : "")}
      aria-label="Navegação da biblioteca"
      role={mobile && open ? "dialog" : undefined}
      aria-modal={mobile && open ? true : undefined}
    >
      <div className="sidebar-header">
        <Brand />
        <button
          ref={closeButton}
          className="mobile-close icon-button"
          aria-label="Fechar navegação"
          onClick={onClose}
        >
          <X size={20} />
        </button>
      </div>
      <div className="sidebar-scroll">
        <details className="sidebar-controls"><summary><SlidersHorizontal size={15}/><span>Organizar e filtrar</span><ChevronDown size={13}/></summary><div>
        <section
          className="reading-nav"
          aria-labelledby="sidebar-reading-title"
        >
          <div className="sidebar-section-heading">
            <h2 id="sidebar-reading-title">Sua biblioteca</h2>
            {filtered && (
              <button
                className="sidebar-clear"
                onClick={onClear}
                aria-label="Limpar filtros da navegação"
              >
                <X size={12} />
                Limpar
              </button>
            )}
          </div>
          {([{title:"Arquivos digitais",values:["downloaded","pending"],availability:true},{title:"Leitura e exemplares",values:["reading","owned","read"],availability:false}] as const).filter(section=>canWrite||section.availability).map(section=><div key={section.title}>
          <p className="sidebar-status-label">{section.title}</p>
          <div className={"sidebar-statuses"+(section.availability?" availability-statuses":"")}>
            {section.values.map((value) => (
              <button
                key={value}
                className={
                  "nav-item " + (status === value ? "status-active" : "")
                }
                aria-pressed={status === value}
                onClick={() => onStatus(value)}
              >
                <StatusIcon status={value} size={16} />
                <span>{statusLabels[value]}</span>
                <small>{counts.statuses.get(value) || 0}</small>
              </button>
            ))}
          </div>
          </div>)}
        </section>
          <div className="sidebar-section-heading">
            <h2 id="sidebar-controls-title">
              {technical ? "Acervo de consulta" : "Explorar o acervo"}
            </h2>
            {!technical && (
              <label className="group-mode">
                <span className="sr-only">Organizar biblioteca por</span>
                <select
                  aria-label="Organizar biblioteca por"
                  value={groupMode}
                  onChange={(event) => {
                    setFilter("");
                    onMode(event.target.value as GroupMode);
                  }}
                >
                  {Object.entries(groupModes).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
                <ChevronDown size={13} />
              </label>
            )}
          </div>
          {!technical && (
            <details className="origin-filter">
              <summary>
                <SlidersHorizontal size={14} />
                <span>Origem do acervo</span>
                <small title={origin}>
                  {volume === "all" ? "Todas" : origin}
                </small>
                <ChevronDown size={13} />
              </summary>
              <div>
                <select
                  aria-label="Filtrar por origem"
                  value={volume}
                  onChange={(event) =>
                    onOrigin(
                      /^\d+$/.test(event.target.value)
                        ? Number(event.target.value)
                        : (event.target.value as CollectionFilter),
                    )
                  }
                >
                  {collections.map(({ value, label }) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
                <p>O mesmo livro pode aparecer em vários grupos.</p>
              </div>
            </details>
          )}
          <label className="sidebar-group-search">
            <Search size={15} />
            <input
              aria-label={
                technical
                  ? "Buscar áreas na navegação"
                  : groupMode === "author"
                    ? "Buscar autores na navegação"
                    : "Buscar grupos na navegação"
              }
              placeholder={
                technical
                  ? "Buscar uma área"
                  : groupMode === "author"
                    ? "Buscar um autor"
                    : "Buscar neste agrupamento"
              }
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
            />
            {filter && (
              <button
                aria-label="Limpar busca de grupos"
                onClick={() => setFilter("")}
              >
                <X size={13} />
              </button>
            )}
          </label>
        </div></details>
        <section
          className="sidebar-explore"
          aria-labelledby="sidebar-explore-title"
        >
          <div className="sidebar-section-heading"><h2 id="sidebar-explore-title">{technical ? "Áreas do conhecimento" : groupModes[groupMode]}</h2>{filtered && <button className="sidebar-clear" onClick={onClear} aria-label="Limpar filtros da navegação"><X size={12}/> Limpar</button>}</div>
          <nav
            className="volume-nav group-nav"
            aria-label="Agrupamentos da biblioteca"
          >
            <button
              className={"nav-item sidebar-all " + (allActive ? "active" : "")}
              aria-pressed={allActive}
              onClick={onAll}
            >
              <LibraryBig size={18} />
              <span>{allLabel}</span>
              <small>{books.length}</small>
            </button>
            {!technical && visible.map(groupRow)}
          </nav>
          {technical && (
            <details className="technical-area-nav" open>
              <summary>
                <span>Áreas do conhecimento</span>
                <small>{categories.length}</small>
                <ChevronDown size={13} />
              </summary>
              <nav aria-label="Áreas da Biblioteca Zero">
                {visible.map(groupRow)}
              </nav>
            </details>
          )}
          {!visible.length && (
            <div className="sidebar-empty">
              <p>
                Nenhum {technical ? "resultado" : "grupo"} para “{filter}”.
              </p>
              <button onClick={() => setFilter("")}>
                Mostrar {technical ? "todas as áreas" : "todos os grupos"}
              </button>
            </div>
          )}
        </section>
      </div>
      <footer className="sidebar-bottom">
        {props.onDevice && (
          <button className="sidebar-device" onClick={props.onDevice}>
            <Smartphone size={18} />
            <span>Meu Xteink</span>
            <ChevronRight size={14} />
          </button>
        )}

        {canWrite ? <details className="sidebar-data">
          <summary>
            <Archive size={16} />
            <span>Backup da biblioteca</span>
            <ChevronDown size={14} />
          </summary>
          <div className="backup-actions">
            <a href="/api/backup" title="Exportar status e notas">
              <ArrowDownToLine size={16} />
              Exportar backup
            </a>
            <button
              disabled={importing}
              onClick={() => fileInput.current?.click()}
            >
              <ArrowUpFromLine size={16} />
              {importing ? "Restaurando…" : "Restaurar backup"}
            </button>
          </div>
        </details> : props.passwordProtected ? <span className="sidebar-protected-note">A senha é pedida ao salvar.</span> : <a className="text-button" href="/admin">Administrar biblioteca</a>}
        <input
          type="file"
          accept=".json,application/json"
          ref={fileInput}
          hidden
          onChange={(event) => onImport(event.target.files?.[0])}
        />
        <span className={"sidebar-save-state " + (saving ? "is-saving" : "")}>
          <i aria-hidden="true" />
          {!canWrite ? "Consulta pública" : saving ? "Salvando alterações…" : "Alterações salvas"}
        </span>
      </footer>
    </aside>
  );
}
