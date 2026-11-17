import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  Check,
  ChevronDown,
  CloudDownload,
  Download,
  LibraryBig,
  Menu,
  MessageCircle,
  RefreshCw,
  Search,
  X,
  CheckCircle2,
  AlertCircle,
  Archive,
  FileWarning,
  MapPin,
  Feather,
  ListOrdered,
  SlidersHorizontal,
  Layers,
  Languages,
  type LucideIcon,
} from "lucide-react";
import { BookCard, BookDetails } from "./components";
import { useCatalog } from "./useCatalog";
import { PublicAccess } from "./PublicAccess";
import { ReadingRoute } from "./ReadingRoute";
import { TechnicalCard, TechnicalGuide, OfflineLibrary } from "./TechnicalLibrary";
import {AudioPlayer} from "./AudioPlayer";
import {LibrarySidebar} from "./LibrarySidebar";
import { SyncSetup } from "./SyncSetup";
import { ReadingTimeline } from "./ReadingTimeline";
import {PwaPanel} from './PwaPanel';
import {PasswordDialog} from './PasswordDialog';
import {useDeviceState} from './device-state';
import {deviceBookKey} from './device-books';
import { bookGroups, groupModes, type GroupMode } from "./groups";
import {
  normalize,
  statusLabels,
  inCollection,
  isMarkedWithoutFile,
  bookIdPattern,
  shelfOf,
  matchesStatusFilter,
  matchesFormatFilter,
} from "./types";
import type { Status, StatusFilter, FormatFilter, CollectionFilter, Shelf } from "./types";
const EpubReader = lazy(() => import("./reader/EpubReader"));
const XteinkCenter = lazy(() => import("./XteinkCenter").then(m=>({default:m.XteinkCenter})));

function initialShelf(): Shelf {
  const requested = new URLSearchParams(window.location.search).get("acervo");
  if (requested === "zero") return "technical";
  if (requested === "quadrinhos") return "comics";
  if (requested === "idiomas") return "languages";
  if (requested === "livros") return "books";
  try {
    if (localStorage.getItem("biblioteca.acervo") === "languages") return "languages";
    if (localStorage.getItem("biblioteca.acervo") === "technical")
      return "technical";
    return localStorage.getItem("biblioteca.acervo") === "comics"
      ? "comics"
      : "books";
  } catch {
    return "books";
  }
}

function initialVolume(): CollectionFilter {
  const value = new URLSearchParams(location.search).get("volume");
  return value &&
    /^[1-9]\d*$/.test(value) &&
    Number.isSafeInteger(Number(value))
    ? Number(value)
    : "all";
}

export default function App() {
  const {
    catalog,
    loading,
    refreshing,
    saving,
    error,
    notice,
    load,
    save,
    importBackup,
    setError,
    canWrite,
    canSave,
  } = useCatalog();
  const [shelf, setShelf] = useState<Shelf>(initialShelf);
  const device=useDeviceState();
  const [deviceOnly,setDeviceOnly]=useState(()=>new URLSearchParams(location.search).get('offline')==='1');
  useEffect(()=>{const url=new URL(location.href);if(deviceOnly)url.searchParams.set('offline','1');else url.searchParams.delete('offline');history.replaceState(null,'',url);},[deviceOnly]);
  const [view, setView] = useState<"shelf" | "timeline">(() => {
    try {
      if (new URLSearchParams(location.search).get("visualizacao") === "timeline") return "timeline";
      if (new URLSearchParams(location.search).get("visualizacao") === "shelf") return "shelf";
      return localStorage.getItem("biblioteca.visualizacao") === "timeline"
        ? "timeline"
        : "shelf";
    } catch {
      return "shelf";
    }
  });
  const [volume, setVolume] = useState<CollectionFilter>(initialVolume);
  const [groupMode, setGroupMode] = useState<GroupMode>(() => {
    const mode = new URLSearchParams(location.search).get("organizar");
    return mode && mode in groupModes ? mode as GroupMode : "theme";
  });
  const [group, setGroup] = useState(() => new URLSearchParams(location.search).get("grupo") || "all");
  const [routeId, setRouteId] = useState(() => {
    const requested=new URLSearchParams(location.search).get("roteiro");
    const origin=initialVolume();
    return requested || (origin===3||origin===4 ? "volumes-3-4" : "all");
  });
  const [status, setStatus] = useState<StatusFilter>("all");
  const [format, setFormat] = useState<FormatFilter>(() => {
    const value = new URLSearchParams(location.search).get("formato");
    return value === "epub" || value === "pdf" || value === "pdf-only" ? value : "all";
  });
  const [category, setCategory] = useState("all");
  const [materialType, setMaterialType] = useState("all");
  const [availability, setAvailability] = useState("all");
  const [technicalPriority, setTechnicalPriority] = useState("all");
  const isTechnical = shelf === "technical";
  const [query, setQuery] = useState("");
  const [xteinkOpen,setXteinkOpen]=useState(()=>new URLSearchParams(location.search).get("dispositivo")==="xteink");
  const [audio, setAudio] = useState<{id?:string;fileIndex?:number}|null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [reader, setReader] = useState<{
    id: string;
    fileIndex: number;
  } | null>(() => {
    const params = new URLSearchParams(location.search);
    const id = params.get("ler");
    const index = Number(params.get("arquivo") || 0);
    return id && bookIdPattern.test(id) && Number.isInteger(index) && index >= 0
      ? { id, fileIndex: index }
      : null;
  });
  const [mobileNav, setMobileNav] = useState(false);
  const [importing, setImporting] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const optionsPanel = useRef<HTMLDetailsElement>(null);
  const allBooks = useMemo(() => (catalog?.books || []).map(book => ({...book, canEdit:canSave})),[catalog,canSave]);
  const books = useMemo(
    () => allBooks.filter((book) => shelfOf(book) === shelf),
    [allBooks, shelf],
  );
  const groups = useMemo(() => [...new Set(books.flatMap(book => bookGroups(book, groupMode)))].sort((a,b) => a.localeCompare(b, "pt-BR")), [books, groupMode]);
  useEffect(() => {
    const url = new URL(location.href);
    if (group === "all") { url.searchParams.delete("grupo"); url.searchParams.delete("organizar"); }
    else { url.searchParams.set("grupo", group); url.searchParams.set("organizar", groupMode); }
    if (routeId === "all") url.searchParams.delete("roteiro"); else url.searchParams.set("roteiro", routeId);
    url.searchParams.set("visualizacao", view);
    history.replaceState(null, "", url);
  }, [group, groupMode, routeId, view]);
  useEffect(() => {
    try {
      localStorage.setItem("biblioteca.acervo", shelf);
    } catch {
      // A navegação continua disponível quando o armazenamento está bloqueado.
    }
    const url = new URL(window.location.href);
    url.searchParams.set(
      "acervo",
      shelf === "technical"
        ? "zero"
        : shelf === "comics"
          ? "quadrinhos"
          : shelf === "languages" ? "idiomas" : "livros",
    );
    window.history.replaceState(null, "", url);
  }, [shelf]);
  useEffect(() => {
    const url = new URL(location.href);
    if (typeof volume === "number")
      url.searchParams.set("volume", String(volume));
    else url.searchParams.delete("volume");
    window.history.replaceState(null, "", url);
  }, [volume]);
  useEffect(() => {
    const url = new URL(location.href);
    if (format === "all") url.searchParams.delete("formato");
    else url.searchParams.set("formato", format);
    history.replaceState(null, "", url);
  }, [format]);
  useEffect(() => {
    try {
      localStorage.setItem("biblioteca.visualizacao", view);
    } catch {
      /* A visualização continua utilizável sem armazenamento local. */
    }
  }, [view]);
  const totals = useMemo(
    () => ({
      downloaded: books.filter((book) => book.filePresent).length,
      pending: books.filter((book) => !book.filePresent).length,
      read: books.filter((book) => book.status === "read").length,
      files: books.reduce((count, book) => count + book.files.length, 0),
      unlocated: books.filter(isMarkedWithoutFile).length,
    }),
    [books],
  );
  const categories = useMemo(
    () =>
      [
        ...new Set(
          books
            .filter((book) => inCollection(book, volume))
            .flatMap((book) => book.areas || [book.category]),
        ),
      ].sort((a, b) => a.localeCompare(b, "pt-BR")),
    [books, volume],
  );
  const filtered = useMemo(() => {
    const search = normalize(/^[0-9Xx\s-]{10,25}$/.test(query.trim()) ? query.replace(/[\s-]/g, "") : query.trim());
    return books.filter(
      (book) =>
        inCollection(book, volume) &&
        (isTechnical || group === "all" || bookGroups(book, groupMode).includes(group)) &&
        matchesStatusFilter(book, status) &&
        matchesFormatFilter(book, format) &&
        (!deviceOnly||book.files.some((_,index)=>device.downloads.some(d=>d.key===deviceBookKey(book,index))))&&
        (category === "all" ||
          (book.areas || [book.category]).includes(category)) &&
        (availability === "all" || (availability === "offline" ? book.filePresent : availability === "online" ? !book.filePresent : book.files.some(file => file.format === availability))) &&
        (materialType === "all" || book.kind === materialType) &&
        (technicalPriority === "all" ||
          book.priorityLabel === technicalPriority ||
          book.references?.some((ref) => ref.priority === technicalPriority)) &&
        (!search ||
          normalize(
            `${book.title} ${book.originalTitle} ${book.author} ${book.category} ${(book.areas || []).join(" ")} ${book.kind || ""} ${(book.aliases || []).join(" ")} ${book.sourceId || ""} ${(book.musicReferences||[]).map(r=>r.artist).join(" ")} ${(book.metadata?.work.subjects || []).join(" ")} ${(book.metadata?.editions || []).flatMap(e=>[e.title, ...(e.authors || []), e.publisher, ...(e.isbn13 || []), ...(e.isbn10 || []), ...(e.translators || []), e.series]).filter(Boolean).join(" ")}`,
          ).includes(search)),
    ).sort((a,b)=>groupMode==="curated"&&(group==="A Biblioteca dos MCs"||group.startsWith("MCs · "))?(a.musicPriority??999)-(b.musicPriority??999)||a.title.localeCompare(b.title,"pt-BR"):0);
  }, [books, volume, status, format, category, query, materialType, technicalPriority, group, groupMode, isTechnical, availability,deviceOnly,device.downloads]);
  const active = allBooks.find((book) => book.id === activeId);
  const audioBook = audio?.id ? allBooks.find(book=>book.id===audio.id) : undefined;
  const readingBook = reader && allBooks.find((book) => book.id === reader.id);
  const openReader = (id: string, fileIndex: number) => {
    setActiveId(null);
    setReader({ id, fileIndex });
    const url = new URL(location.href);
    url.searchParams.set("ler", id);
    url.searchParams.set("arquivo", String(fileIndex));
    history.replaceState(null, "", url);
  };
  const closeReader = () => {
    setReader(null);
    const url = new URL(location.href);
    url.searchParams.delete("ler");
    url.searchParams.delete("arquivo");
    history.replaceState(null, "", url);
  };
  const activeRoute = catalog?.routes?.find(route => route.id === routeId);
  const chooseVolume = (next: CollectionFilter) => {
    setVolume(next);
    setRouteId(next === "nordeste" ? "nordeste" : next === 3 || next === 4 ? "volumes-3-4" : "all");
    setCategory("all");
    setMobileNav(false);
  };
  const chooseShelf = (next: Shelf) => {
    setShelf(next);
    setGroup("all");
    setRouteId("all");
    setVolume("all");
    setStatus("all");
    setFormat("all");
    setCategory("all");
    setMaterialType("all");
    setAvailability("all");
    setTechnicalPriority("all");
    setQuery("");
    setActiveId(null);
    setMobileNav(false);
    window.scrollTo(0, 0);
  };
  const openBook = (id: string) => {
    const target = allBooks.find((book) => book.id === id);
    if (!target) return;
    const nextShelf = shelfOf(target);
    if (nextShelf !== shelf) chooseShelf(nextShelf);
    setActiveId(id);
  };
  const reset = () => {
    setDeviceOnly(false);
    setGroup("all");
    setVolume("all");
    setStatus("all");
    setFormat("all");
    setCategory("all");
    setMaterialType("all");
    setAvailability("all");
    setTechnicalPriority("all");
    setQuery("");
  };
  const onImport = async (file?: File) => {
    if (!file) return;
    if (file.size > 1024 * 1024) {
      setError("O backup deve ter no máximo 1 MB.");
      return;
    }
    if (
      !window.confirm(
        "Restaurar este backup vai substituir os status e as notas atuais. Os arquivos dos livros serão preservados. Continuar?",
      )
    )
      return;
    setImporting(true);
    try {
      await importBackup(JSON.parse(await file.text()));
    } catch {
      setError(
        "Não foi possível ler o arquivo. Selecione um backup JSON da biblioteca.",
      );
    } finally {
      setImporting(false);
      if (fileInput.current) fileInput.current.value = "";
    }
  };
  const collections: {
    value: CollectionFilter;
    label: string;
    Icon: LucideIcon;
  }[] = [
    {
      value: "all",
      label: isTechnical
        ? "Todas as referências"
        : shelf === "comics"
          ? "Todos os quadrinhos"
          : "Todos os livros",
      Icon: LibraryBig,
    },
  ];
  for (const group of isTechnical ? [] : catalog?.volumeGroups || []) {
    if ((shelf === "books" ? group.bookCount : group.comicCount) > 0)
      collections.push({
        value: group.volume,
        label: group.label,
        Icon: BookOpen,
      });
  }
  if (books.some((book) => inCollection(book, "nordeste")))
    collections.push({ value: "nordeste", label: "Nordeste", Icon: MapPin });
  if (books.some((book) => inCollection(book, "contemporary")))
    collections.push({
      value: "contemporary",
      label: shelf === "comics" ? "Contemporâneos" : "Literatura contemporânea",
      Icon: Feather,
    });
  if (books.some((book) => book.inUnified === false))
    collections.push({
      value: "previous",
      label: "Catálogo anterior",
      Icon: Archive,
    });
  const mcsSelected=groupMode==="curated"&&(group==="A Biblioteca dos MCs"||group.startsWith("MCs · "));
  const mcsBooks=allBooks.filter(b=>b.musicReferences?.length);
  const showXteink=()=>{setMobileNav(false);setXteinkOpen(true);const url=new URL(location.href);url.searchParams.set("dispositivo","xteink");history.replaceState(null,"",url);window.scrollTo(0,0)};
  if(xteinkOpen)return <><PasswordDialog/><Suspense fallback={<main className="main-content">Abrindo seu Xteink…</main>}><XteinkCenter books={allBooks} onClose={()=>{setXteinkOpen(false);const url=new URL(location.href);url.searchParams.delete("dispositivo");history.replaceState(null,"",url);void load(true);window.scrollTo(0,0)}}/></Suspense></>;
  return (
    <>
      <PasswordDialog/>
      <div
        className="app-shell"
        inert={Boolean(readingBook || audio)}
        aria-hidden={readingBook || audio ? true : undefined}
      >
        <button
          className="mobile-menu icon-button"
          aria-label="Abrir navegação"
          aria-expanded={mobileNav}
          aria-controls="library-navigation"
          onClick={() => setMobileNav(true)}
        >
          <Menu size={23} />
        </button>
        {mobileNav && (
          <div className="nav-scrim" onClick={() => setMobileNav(false)} />
        )}
        <LibrarySidebar onDevice={showXteink} passwordProtected={canSave} canWrite={canWrite} key={shelf} books={books} groups={groups} categories={categories} collections={collections} shelf={shelf} groupMode={groupMode} group={group} volume={volume} category={category} status={status} open={mobileNav} saving={saving.size>0} importing={importing} fileInput={fileInput} onClose={()=>setMobileNav(false)} onMode={mode=>{setGroupMode(mode);setGroup("all");setVolume("all");}} onGroup={label=>{if(label==="A Biblioteca dos MCs"||label.startsWith("MCs · "))setView("shelf");setGroup(label);setVolume("all");setCategory("all");setMobileNav(false);}} onAll={()=>{setGroup("all");chooseVolume("all");}} onOrigin={chooseVolume} onCategory={area=>{setCategory(category===area?"all":area);setMobileNav(false);}} onStatus={value=>{setStatus(status===value?"all":value);setMobileNav(false);}} onClear={()=>{setGroup("all");setVolume("all");setCategory("all");setStatus("all");setRouteId("all");}} onImport={file=>void onImport(file)}/>
        <main className="main-content content-first" id="main" data-shelf={shelf}>
          <header className="page-header">
            <h1>
              {mcsSelected ? "A Biblioteca dos MCs." : isTechnical
                ? "Biblioteca Zero."
                : shelf === "comics"
                  ? "Histórias em quadrinhos."
                  : shelf === "languages" ? "Leituras em outros idiomas." : view === "timeline" ? "Suas leituras." : "Sua biblioteca."}
            </h1>
            <p>
              {mcsSelected ? "Música, literatura e repertório. A relação com cada artista está indicada nos detalhes da obra." : isTechnical
                ? "Conhecimento aplicado para consultar, estudar e construir."
                : shelf === "comics"
                  ? "Encontre sua próxima HQ e acompanhe suas leituras."
                  : shelf === "languages" ? "Edições em outros idiomas, com seu próprio acompanhamento e sugestões." : "Livros em português do Brasil para sua próxima leitura."}
            </p>
          </header>
          <nav className="shelf-switcher" aria-label="Seções do acervo">
            {(
              [
                ["books", "Livros", BookOpen],
                ["comics", "Quadrinhos", MessageCircle],
                ["technical", "Biblioteca Zero", Layers],
                ["languages", "Outros idiomas", Languages],
              ] as const
            ).map(([value, label, Icon]) => (
              <button
                key={value}
                className={shelf === value ? "selected" : ""}
                aria-pressed={shelf === value}
                onClick={() => chooseShelf(value)}
              >
                <Icon size={20} strokeWidth={1.7} aria-hidden="true" />
                <span>{label}</span>
                <small>
                  {catalog
                    ? allBooks.filter((book) => shelfOf(book) === value).length
                    : "…"}
                </small>
              </button>
            ))}
          </nav>
          {mcsSelected && (
            <section
              className="mcs-collection-intro"
              aria-label="Coleção complementar dos MCs"
            >
              <div>
                <strong>
                  {group === "A Biblioteca dos MCs"
                    ? `${mcsBooks.length} títulos na coleção`
                    : group.replace("MCs · ", "Leituras ligadas a ")}
                </strong>
                <p>
                  Recomendações documentadas, leituras declaradas e sugestões
                  temáticas. As novas obras ficam fora da timeline planejada; os
                  registros que já existiam mantêm seu lugar.
                </p>
              </div>
              <nav aria-label="Acervos da Biblioteca dos MCs">
                {(
                  [
                    ["books", "Livros"],
                    ["comics", "HQs"],
                    ["languages", "Outros idiomas"],
                  ] as const
                )
                  .filter(([value]) =>
                    mcsBooks.some((b) => shelfOf(b) === value),
                  )
                  .map(([value, label]) => (
                    <a
                      key={value}
                      aria-current={shelf === value ? "page" : undefined}
                      href={
                        "/?" +
                        new URLSearchParams({
                          acervo:
                            value === "comics"
                              ? "quadrinhos"
                              : value === "languages"
                                ? "idiomas"
                                : "livros",
                          organizar: "curated",
                          grupo: "A Biblioteca dos MCs",
                          visualizacao: "shelf",
                        })
                      }
                    >
                      {label}{" "}
                      <span>
                        {mcsBooks.filter((b) => shelfOf(b) === value).length}
                      </span>
                    </a>
                  ))}
              </nav>
            </section>
          )}
          <div className="catalog-primary">
            <div className="search-control">
              <Search size={20} aria-hidden="true" />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={
                  isTechnical
                    ? "Buscar referência, área ou instituição"
                    : "Buscar título ou autor"
                }
                aria-label={
                  isTechnical
                    ? "Buscar referência, área ou instituição"
                    : "Buscar título ou autor"
                }
              />
              {query && (
                <button
                  className="icon-button"
                  aria-label="Limpar busca"
                  onClick={() => setQuery("")}
                >
                  <X size={16} />
                </button>
              )}
            </div>
          {!loading && !isTechnical && (
            <div className="catalog-view-bar">
              <div
                className="catalog-view-toggle"
                role="group"
                aria-label="Visualização do catálogo"
              >
                <button
                  aria-pressed={view === "shelf"}
                  onClick={() => setView("shelf")}
                >
                  <LibraryBig size={16} /> Estante
                </button>
                <button
                  aria-pressed={view === "timeline"}
                  onClick={() => setView("timeline")}
                >
                  <ListOrdered size={17} /> Timeline
                </button>
              </div>

            </div>
          )}
          </div>
          <details className={`library-options${!isTechnical && !loading ? " with-views" : ""}`} ref={optionsPanel}>
            <summary aria-label="Filtros e ferramentas"><SlidersHorizontal size={16} /> <span className="options-full">Filtros e ferramentas</span><span className="options-short">Filtros</span>
              {[category !== "all", status !== "all", format !== "all", deviceOnly, availability !== "all", materialType !== "all", technicalPriority !== "all", routeId !== "all", group !== "all", volume !== "all"].filter(Boolean).length > 0 && <small title="Filtros ativos">{[category !== "all", status !== "all", format !== "all", deviceOnly, availability !== "all", materialType !== "all", technicalPriority !== "all", routeId !== "all", group !== "all", volume !== "all"].filter(Boolean).length}</small>}
              <ChevronDown size={14} />
            </summary>
            <div className="library-options-content">
          <div className="catalog-toolbar has-format-filter">
            <div className="select-control">
              <select
                aria-label={
                  isTechnical ? "Filtrar por área" : "Filtrar por tema"
                }
                value={category}
                onChange={(event) => setCategory(event.target.value)}
              >
                <option value="all">
                  {isTechnical ? "Todas as áreas" : "Todos os temas"}
                </option>
                {categories.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
              <ChevronDown size={16} />
            </div>
            <div className="select-control">
              <select
                aria-label="Filtrar por status"
                value={status}
                onChange={(event) =>
                  setStatus(event.target.value as StatusFilter)
                }
              >
                <option value="all">Todos os status</option>
                {(Object.entries(statusLabels) as [Status, string][]).filter(([value])=>canWrite||value==="pending"||value==="downloaded").map(
                  ([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ),
                )}
                {canWrite && <option value="unlocated">
                  Marcados sem arquivo ({totals.unlocated})
                </option>}
              </select>
              <ChevronDown size={16} />
            </div>
            <div className="select-control format-control">
              <select
                aria-label="Filtrar por formato"
                value={format}
                onChange={(event) => setFormat(event.target.value as FormatFilter)}
              >
                <option value="all">Todos os formatos</option>
                <option value="epub">EPUB disponível</option>
                <option value="pdf">PDF disponível</option>
                <option value="pdf-only">Só PDF · falta EPUB</option>
              </select>
              <ChevronDown size={16} />
            </div>
            <button
              className="button button-primary refresh-button"
              aria-label={
                refreshing ? "Atualizando arquivos" : "Atualizar arquivos"
              }
              title="Verificar arquivos salvos"
              disabled={refreshing || saving.size > 0}
              onClick={() => void load()}
            >
              <RefreshCw size={17} className={refreshing ? "spin" : ""} />
              <span className="refresh-label">
                {refreshing ? "Atualizando…" : "Atualizar arquivos"}
              </span>
            </button>
          </div>
          {isTechnical && (
            <div className="technical-filters">
              <label>Disponibilidade
                <select aria-label="Filtrar disponibilidade offline" value={availability} onChange={event => setAvailability(event.target.value)}>
                  <option value="all">Todos os materiais</option><option value="offline">Arquivos prontos para baixar</option><option value="EPUB">EPUB · Xteink e KOReader</option><option value="PDF">PDF · KOReader</option><option value="online">Ainda precisa obter arquivo</option>
                </select>
              </label>
              <label>
                Tipo de material
                <select
                  aria-label="Filtrar por tipo de material"
                  value={materialType}
                  onChange={(event) => setMaterialType(event.target.value)}
                >
                  <option value="all">Todos os tipos</option>
                  {[...new Set(books.map((book) => book.kind))]
                    .sort()
                    .map((kind) => (
                      <option key={kind}>{kind}</option>
                    ))}
                </select>
              </label>
              <label>
                Prioridade de consulta
                <select
                  aria-label="Filtrar por prioridade de consulta"
                  value={technicalPriority}
                  onChange={(event) => setTechnicalPriority(event.target.value)}
                >
                  <option value="all">Todas as prioridades</option>
                  {[...new Set(books.map((book) => book.priorityLabel))].map(
                    (priority) => (
                      <option key={priority}>{priority}</option>
                    ),
                  )}
                </select>
              </label>
            </div>
          )}
              {shelf === "books" && <label className="route-picker">Roteiro de sugestões
                <select aria-label="Roteiro de sugestões" value={routeId} onChange={event => setRouteId(event.target.value)}>
                  <option value="all">Prioridades da biblioteca</option>
                  {catalog?.routes?.map(route => <option key={route.id} value={route.id}>{route.title}</option>)}
                </select>
              </label>}          <div
            className="summary-bar"
            aria-label={
              isTechnical
                ? "Resumo das referências"
                : shelf === "comics"
                  ? "Resumo dos quadrinhos"
                  : "Resumo dos livros"
            }
          >
            <div>
              <BookOpen size={26} strokeWidth={1.6} />
              <strong>
                {catalog ? books.length : "…"}{" "}
                <span>
                  {isTechnical
                    ? "referências"
                    : shelf === "comics"
                      ? "quadrinhos"
                      : "livros"}
                </span>
              </strong>
            </div>
            <button
              onClick={() =>
                setStatus(status === "downloaded" ? "all" : "downloaded")
              }
            >
              <Download size={23} />
              <span>
                <strong>{totals.downloaded}</strong> Baixados
              </span>
            </button>
            <button
              onClick={() =>
                setStatus(status === "pending" ? "all" : "pending")
              }
            >
              <CloudDownload size={24} />
              <span>
                <strong>{totals.pending}</strong> A baixar
              </span>
            </button>
            {canWrite && <button
              onClick={() => setStatus(status === "read" ? "all" : "read")}
            >
              <Check size={24} />
              <span>
                <strong>{totals.read}</strong> Lidos
              </span>
            </button>}
          </div>
              <section className="library-tools" aria-label="Ferramentas da biblioteca">
          <SyncSetup />
          <PublicAccess />
          <PwaPanel deviceOnly={deviceOnly} onDeviceOnly={setDeviceOnly} books={allBooks}/>
          <button className="audio-studio-link text-button" onClick={()=>setAudio({})}>Vozes e audiobooks · avaliar prévias</button>
          {isTechnical && !loading && (
            <>
              <OfflineLibrary offline={catalog?.offline} />
              <TechnicalGuide guide={catalog?.technicalGuide} />
            </>
          )}
              </section>
            </div>
          </details>
          {(!device.online || device.changes.length > 0 || device.error) && <div className="catalog-device-alert" role="status">{device.error || (!device.online ? "Você está offline." : `${device.changes.length} alteração(ões) aguardando sincronização.`)} <button className="text-button" onClick={() => { if(optionsPanel.current) optionsPanel.current.open = true; }}>Ver biblioteca no aparelho</button></div>}
          <div className="result-meta">
            <span>
              {loading
                ? "Abrindo sua estante…"
                : `${filtered.length} ${isTechnical ? (filtered.length === 1 ? "referência" : "referências") : shelf === "comics" ? (filtered.length === 1 ? "quadrinho" : "quadrinhos") : filtered.length === 1 ? "livro" : "livros"}${filtered.length !== books.length ? ` de ${books.length}` : ""}`}
            </span>
            <span>
              <span>
                {totals.files}{" "}
                {totals.files === 1
                  ? "arquivo no acervo"
                  : "arquivos no acervo"}
              </span>
              {totals.unlocated > 0 && (
                <button
                  className={`unlocated-filter ${status === "unlocated" ? "selected" : ""}`}
                  aria-pressed={status === "unlocated"}
                  aria-label="Mostrar obras marcadas sem arquivo no acervo"
                  onClick={() =>
                    setStatus(status === "unlocated" ? "all" : "unlocated")
                  }
                >
                  <FileWarning size={13} />
                  <span>{totals.unlocated} sem arquivo</span>
                </button>
              )}
              <span className="saved-indicator">
                <span />
                {!canWrite ? "Consulta pública" : saving.size ? "Salvando…" : "Alterações salvas"}
              </span>
            </span>
          </div>
          {error && (
            <div className="error-banner" role="alert">
              <AlertCircle size={19} />
              <p>{error}</p>
              <button onClick={() => void load()}>Tentar novamente</button>
              <button
                className="icon-button"
                aria-label="Fechar mensagem de erro"
                onClick={() => setError("")}
              >
                <X size={17} />
              </button>
            </div>
          )}
          {!loading && view === "shelf" && shelf === "books" && activeRoute && (
            <ReadingRoute
              key={activeRoute.id}
              route={activeRoute}
              books={allBooks}
              onOpen={openBook}
            />
          )}
          {group === "Poesia brasileira · 7 escolhas de leitores" && <aside className="selection-note"><Feather size={20}/><p>Sete obras de autores diferentes, selecionadas pela recepção entre leitores no Goodreads. É uma seleção orientada por avaliações, sem pretensão de um ranking universal. As fontes e a data da consulta estão nos detalhes de cada livro.</p></aside>}
          {loading ? (
            <div className="skeleton-grid" aria-label="Carregando catálogo">
              {Array.from({ length: 10 }, (_, index) => (
                <div className="skeleton" key={index} />
              ))}
            </div>
          ) : filtered.length && isTechnical ? (
            <div className="technical-grid">
              {filtered.map((book) => (
                <TechnicalCard
                  key={book.id}
                  book={book}
                  saving={saving.has(book.id)}
                  onOpen={() => setActiveId(book.id)}
                  onChange={(next) => void save(book, next)}
                />
              ))}
            </div>
          ) : filtered.length && view === "timeline" ? (
            <ReadingTimeline
              books={filtered}
              route={activeRoute}
              saving={saving}
              onOpen={openBook}
              onChange={(book, next) => void save(book, next)}
            />
          ) : filtered.length ? (
            <div className="books-grid">
              {filtered.map((book) => (
                <BookCard
                  key={book.id}
                  book={book}
                  saving={saving.has(book.id)}
                  onOpen={() => setActiveId(book.id)}
                  onChange={(next) => void save(book, next)}
                  onRead={(index) => openReader(book.id, index)}
                  onListen={(fileIndex) => setAudio({id:book.id,fileIndex})}
                />
              ))}
            </div>
          ) : (
            <div className="empty-state">
              <Search size={34} strokeWidth={1.4} />
              <h2>Nenhuma obra por aqui.</h2>
              <p>Tente outro título, autor ou combinação de filtros.</p>
              <button className="button button-primary" onClick={reset}>
                Limpar filtros
              </button>
            </div>
          )}
          <footer className="page-footer">
            <span>Feita para ler, descobrir e voltar.</span>
            {catalog?.syncedAt && (
              <span>
                Arquivos verificados às{" "}
                {new Date(catalog.syncedAt).toLocaleTimeString("pt-BR", {
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </span>
            )}
          </footer>
        </main>
        {notice && (
          <div className="toast" role="status">
            <CheckCircle2 size={19} />
            {notice}
          </div>
        )}
        {active && (
          <BookDetails
            key={active.id}
            book={active}
          onListen={(fileIndex) => {setActiveId(null);setAudio({id:active.id,fileIndex});}}
            saving={saving.has(active.id)}
            onClose={() => setActiveId(null)}
            onSave={(next, notes) => save(active, next, notes)}
            onRead={(index) => openReader(active.id, index)}
          />
        )}
      </div>
      {readingBook && reader && (
        <Suspense
          fallback={
            <div className="reader-opening" role="status">
              Abrindo seu livro…
            </div>
          }
        >
          <EpubReader
            key={`${reader.id}:${reader.fileIndex}`}
            book={readingBook}
            fileIndex={reader.fileIndex}
            onClose={closeReader}
          />
        </Suspense>
      )}
      {audio && <AudioPlayer key={(audio.id||"studio")+":"+(audio.fileIndex||0)} book={audioBook} fileIndex={audio.fileIndex} onClose={()=>setAudio(null)} onRead={audioBook?()=>{setAudio(null);openReader(audioBook.id,audio.fileIndex||0);}:undefined}/>}
    </>
  );
}
