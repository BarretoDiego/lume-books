import { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  FileText,
  FolderDown,
  HardDrive,
  LoaderCircle,
  Monitor,
  Play,
  RefreshCw,
  Search,
  Settings2,
  ShieldCheck,
  Upload,
  Wifi,
  X,
} from "lucide-react";
import type { Book } from "./types";
import { normalize, shelfOf } from "./types";
import { libraryFetch } from "./library-fetch";
import { access, ensureOwner } from "./access";
import { usePublicAccess } from "./PublicAccess";
import "./xteink.css";
type Profile = {
  model: "x4pro";
  variant: string;
  installed: string;
  version: string;
  address: string;
  received: boolean;
};
type Job = {
  id: string;
  kind: string;
  title: string;
  status: string;
  done: number;
  total: number;
  error?: string;
  message?: string;
  bytes?: number;
  downloadUrl?: string;
  previewUrl?: string;
  preview?: boolean;
  bookId?: string;
  fileIndex?: number;
  page?: number;
  layout?: string;
  crop?: boolean;
  monochrome?: string;
  result?: {
    sent?: number;
    skipped?: number;
    pages?: number;
    sourcePages?: number;
  };
};
type Progress = {
  document: string;
  device: string;
  percentage: number;
  timestamp: number;
  title?: string;
  bookIds?: string[];
};
type DeviceState = {
  profile: Profile;
  updatedAt: string | null;
  jobs: Job[];
  localBridge: boolean;
  progress: Progress[];
};
type Release = {
  id: string;
  name: string;
  version: string;
  publishedAt: string;
  releaseUrl: string;
  file: string;
  sha256: string;
  bytes: number;
  recommended: boolean;
  installer: string;
  downloadUrl: string;
  ready: boolean;
};
type Info = {
  releases: Release[];
  checkedAt: string;
  conversionReady: boolean;
  opds: string;
  localPortal: string;
};
const empty: Profile = {
  model: "x4pro",
  variant: "unknown",
  installed: "unknown",
  version: "",
  address: "",
  received: false,
};
const size = (bytes = 0) =>
  bytes >= 1024 ** 3
    ? (bytes / 1024 ** 3).toFixed(1) + " GB"
    : bytes >= 1024 ** 2
      ? (bytes / 1024 ** 2).toFixed(1) + " MB"
      : Math.ceil(bytes / 1024) + " KB";
const when = (time: number) =>
  new Intl.DateTimeFormat("pt-BR", {
    dateStyle: "short",
    timeStyle: "short",
  }).format(time * 1000);
async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const r = await libraryFetch(url, init);
  const data = await r.json();
  if (!r.ok)
    throw Error(data.error || data.message || "Não foi possível concluir.");
  return data;
}
const post = (url: string, value: unknown) =>
  api<any>(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(value),
  });
const jobLabels: Record<string, string> = {
  queued: "Na fila",
  running: "Preparando",
  complete: "Pronto",
  failed: "Não concluído",
  cancelled: "Cancelado",
  interrupted: "Interrompido",
};
export function XteinkCenter({
  books,
  onClose,
}: {
  books: Book[];
  onClose: () => void;
}) {
  const { canWrite } = usePublicAccess();
  const [tab, setTab] = useState(new URLSearchParams(location.search).get("area")==="pdf"?"pdf":"prepare"),
    [info, setInfo] = useState<Info | null>(null),
    [state, setState] = useState<DeviceState | null>(null),
    [profile, setProfile] = useState<Profile>(empty),
    [revision, setRevision] = useState<string | null>(null),
    [dirty, setDirty] = useState(false),
    [selected, setSelected] = useState<Set<string>>(new Set()),
    [query, setQuery] = useState(""),
    [section, setSection] = useState("books"),
    [busy, setBusy] = useState(""),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [connection, setConnection] = useState<{
      device: string;
      version: string;
    } | null>(null),
    [sync, setSync] = useState<{
      username: string;
      password: string;
      addresses: string[];
    } | null>(null),
    [firmwareId, setFirmwareId] = useState("crossink");
  const pdfs = useMemo(
    () =>
      books.flatMap((b) =>
        b.files.flatMap((f, index) =>
          f.format === "PDF" ? [{ book: b, index, file: f }] : [],
        ),
      ),
    [books],
  );
  const [pdfKey, setPdfKey] = useState(""),
    [page, setPage] = useState(1),
    [layout, setLayout] = useState("fit"),
    [crop, setCrop] = useState(true),
    [monochrome, setMonochrome] = useState("text");
  const epubBooks = useMemo(
    () => books.filter((b) => b.files.some((f) => f.format === "EPUB")),
    [books],
  );
  const chosen = useMemo(
    () => epubBooks.filter((b) => selected.has(b.id)),
    [epubBooks, selected],
  );
  const chosenBytes = chosen.reduce(
    (n, b) => n + (b.files.find((f) => f.format === "EPUB")?.bytes || 0),
    0,
  );
  const visible = useMemo(
    () =>
      epubBooks.filter(
        (b) =>
          (section === "all" || shelfOf(b) === section) &&
          (!query ||
            normalize(b.title + " " + b.author).includes(normalize(query))),
      ),
    [epubBooks, query, section],
  );
  const jobs = state?.jobs || [];
  const active = jobs.some((j) => ["queued", "running"].includes(j.status));
  const pdf = pdfs.find(
    (p) =>
      p.book.id + ":" + p.index ===
      (pdfKey || pdfs[0]?.book.id + ":" + pdfs[0]?.index),
  );
  const preview = jobs.find(
    (j) =>
      j.kind === "pdf" &&
      j.preview &&
      j.status === "complete" &&
      j.bookId === pdf?.book.id &&
      j.fileIndex === pdf?.index &&
      j.page === page &&
      j.layout === layout &&
      j.crop === crop &&
      (j.monochrome || "text") === monochrome,
  );
  useEffect(() => setConnection(null), [profile.address]);
  const release = info?.releases.find((r) => r.id === firmwareId);
  const current =
    books.find((b) => b.status === "reading") || chosen[0] || epubBooks[0];
  const load = async () => {
    const d = await api<DeviceState>("/api/xteink");
    setState(d);
    if (d.jobs.some((j) => j.kind === "firmware" && j.status === "complete"))
      void api<Info>("/api/xteink/info")
        .then(setInfo)
        .catch(() => {});
    return d;
  };
  useEffect(() => {
    void api<Info>("/api/xteink/info")
      .then(setInfo)
      .catch((e) => setError(e.message));
  }, []);
  useEffect(() => {
    if (canWrite)
      void load()
        .then((d) => {
          if (!dirty) {
            setProfile(d.profile);
            setRevision(d.updatedAt);
          }
        })
        .catch((e) => setError(e.message));
  }, [canWrite]);
  useEffect(() => {
    if (!canWrite || !active) return;
    const timer = setInterval(() => void load().catch(() => {}), 1200);
    return () => clearInterval(timer);
  }, [canWrite, active]);
  useEffect(() => {
    const title = document.title;
    document.title = "Meu Xteink · Minha biblioteca";
    return () => {
      document.title = title;
    };
  }, []);
  const action = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    setError("");
    setNotice("");
    try {
      await fn();
    } catch (e) {
      if ((e as Error).name !== "AbortError") setError((e as Error).message);
    } finally {
      setBusy("");
    }
  };
  const save = () =>
    action("save", async () => {
      const d = await api<{ profile: Profile; updatedAt: string }>(
        "/api/xteink/profile",
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ...profile, expectedUpdatedAt: revision }),
        },
      );
      setProfile(d.profile);
      setRevision(d.updatedAt);
      setDirty(false);
      await load();
      setNotice("Dados do leitor salvos.");
    });
  const update = (patch: Partial<Profile>) => {
    setDirty(true);
    setProfile((p) => ({ ...p, ...patch }));
  };
  const copy = (text: string) =>
    action("copy", async () => {
      await navigator.clipboard.writeText(text);
      setNotice("Copiado.");
    });
  const prepare = (kind: string, extra: Record<string, unknown> = {}) =>
    action(kind, async () => {
      await post("/api/xteink/jobs", {
        kind,
        bookIds: chosen.map((b) => b.id),
        address: profile.address,
        ...extra,
      });
      await load();
      setNotice("Preparo iniciado. Você pode acompanhar abaixo.");
    });
  const reveal = () =>
    action("sync", async () => {
      await ensureOwner();
      setSync(await api("/api/sync/config"));
      await load();
    });
  const add = (b: Book) =>
    setSelected((old) => {
      const n = new Set(old);
      if (n.has(b.id)) n.delete(b.id);
      else n.add(b.id);
      return n;
    });
  const copyUsb = () =>
    action("usb", async () => {
      const picker = (window as any).showDirectoryPicker;
      if (!picker)
        throw Error(
          "Neste navegador, use Baixar pacote e extraia a pasta Biblioteca para o cartão. A cópia direta funciona em Chrome/Edge no Mac.",
        );
      if (!(await access()).canWrite) {
        await ensureOwner();
        setNotice(
          "Aparelho autorizado. Clique novamente em Copiar para escolher o cartão.",
        );
        return;
      }
      const directory = await picker({
        mode: "readwrite",
        id: "biblioteca-xteink",
      });
      const folder = await directory.getDirectoryHandle("Biblioteca", {
        create: true,
      });
      let copied = 0,
        existing = 0;
      for (const b of chosen) {
        const index = b.files.findIndex((f) => f.format === "EPUB"),
          f = b.files[index];
        const name = f.name;
        let old;
        try {
          old = await folder.getFileHandle(name);
        } catch (e) {
          if ((e as Error).name !== "NotFoundError") throw e;
        }
        if (old) {
          existing++;
          continue;
        }
        const r = await libraryFetch("/api/files/" + b.id + "?index=" + index);
        if (!r.ok) throw Error("Não foi possível ler " + b.title);
        const bytes = await r.arrayBuffer();
        const hash = [
          ...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
        ]
          .map((b) => b.toString(16).padStart(2, "0"))
          .join("");
        if (f.sha256 && hash !== f.sha256)
          throw Error("A cópia recebida não confere: " + b.title);
        const handle = await folder.getFileHandle(name, { create: true }),
          writer = await handle.createWritable();
        try {
          await writer.write(bytes);
          await writer.close();
        } catch (e) {
          await writer.abort().catch(() => {});
          await folder.removeEntry(name).catch(() => {});
          throw e;
        }
        const saved = await handle.getFile();
        const verified = [
          ...new Uint8Array(
            await crypto.subtle.digest("SHA-256", await saved.arrayBuffer()),
          ),
        ]
          .map((b) => b.toString(16).padStart(2, "0"))
          .join("");
        if (hash !== verified)
          throw Error("Confira o cartão; a gravação não confere: " + b.title);
        copied++;
        setNotice(copied + " arquivo(s) conferido(s) no cartão.");
      }
      setNotice(
        (copied === 1
          ? "1 arquivo copiado e conferido. "
          : copied + " arquivos copiados e conferidos. ") +
          (existing === 1
            ? "1 arquivo já existia e foi preservado."
            : existing + " arquivos já existiam e foram preservados.") +
          " Ejete o cartão antes de remover.",
      );
    });
  const pickPdf = () => {
    setTab("pdf");
    setError("");
  };
  return (
    <main className="xt-center" id="main">
      <header className="xt-top">
        <button className="xt-back" onClick={onClose}>
          <ArrowLeft size={18} /> Biblioteca
        </button>
        <span>Meu Xteink</span>
        <a
          href="https://www.xteink.com/products/xteink-x4-pro-pocket-ereader"
          target="_blank"
          rel="noreferrer"
        >
          Sobre o X4 Pro <ExternalLink size={14} />
        </a>
      </header>
      <div className="xt-intro">
        <div>
          <h1>
            Sua biblioteca.
            <br />
            Pronta para o <span className="xt-model">X4 Pro.</span>
          </h1>
          <p>
            Escolha os livros, prepare o leitor e continue a leitura entre o
            Xteink, o celular e o Mac.
          </p>
          <div className="xt-status">
            <span className={profile.received ? "xt-dot ready" : "xt-dot"} />
            {profile.received
              ? "Aparelho recebido · conexão a conferir"
              : "Preparando para a chegada do aparelho"}
          </div>
          <div className="xt-summary">
            <span>
              <strong>{epubBooks.length}</strong>{" "}
              {epubBooks.length === 1 ? "título com EPUB" : "títulos com EPUB"}
            </span>
            <button onClick={pickPdf}>
              <strong>{pdfs.length}</strong>{" "}
              {pdfs.length === 1 ? "arquivo PDF" : "arquivos PDF"}{" "}
              <ChevronRight size={14} />
            </button>
          </div>
        </div>
        <div
          className="xt-device"
          aria-label="Ilustração do X4 Pro; não indica conexão real"
        >
          <div className="xt-device-screen">
            <span>Minha biblioteca</span>
            {current?.cover?.url ? (
              <img src={current.cover.url} alt="" />
            ) : (
              <BookOpen size={52} />
            )}
            <strong>{current?.title || "Sua próxima leitura"}</strong>
            <small>{current?.author}</small>
            <i />
          </div>
          <div className="xt-device-controls">
            <i />
            <i />
            <span>○</span>
          </div>
        </div>
      </div>
      <a className="xt-simulator-entry" href="/simulador/"><Play size={20}/><span><strong>Experimentar o X4 Pro agora</strong><small>Use o firmware real no celular ou computador, com seus livros num cartão virtual.</small></span><ChevronRight size={18}/></a>
      <nav className="xt-tabs" aria-label="Área do Xteink">
        {[
          ["prepare", "Preparar leitor", Settings2],
          ["books", "Levar livros", BookOpen],
          ["pdf", "Preparar PDFs", FileText],
          ["sync", "Continuar a leitura", RefreshCw],
        ].map(([id, label, Icon]: any) => (
          <button
            key={id}
            className={tab === id ? "active" : ""}
            aria-current={tab === id ? "page" : undefined}
            onClick={() => {
              setTab(id);
              setError("");
            }}
          >
            <Icon size={18} />
            {label}
          </button>
        ))}
      </nav>
      {error && (
        <div className="xt-alert" role="alert">
          <strong>Não foi possível concluir</strong>
          <span>{error}</span>
          <button aria-label="Fechar aviso" onClick={() => setError("")}>
            <X size={16} />
          </button>
        </div>
      )}
      {notice && (
        <div className="xt-notice" role="status">
          <CheckCircle2 size={18} />
          {notice}
        </div>
      )}
      {tab === "prepare" && (
        <div className="xt-columns">
          <section className="xt-main">
            <div className="xt-heading">
              <h2>Um caminho claro para começar.</h2>
              <p>
                O X4 Pro usa ESP32-S3 e tela de 480 × 800. O firmware do X4
                original é diferente.
              </p>
            </div>
            <ol className="xt-steps">
              <li>
                <span>1</span>
                <div>
                  <h3>Quando o leitor chegar</h3>
                  <p>
                    Confira o modelo e a versão em Configurações → Sobre.
                    Comprar de um vendedor na China não confirma qual firmware
                    veio instalado.
                  </p>
                  <button
                    className="xt-text"
                    onClick={() =>
                      document.getElementById("xt-profile")?.scrollIntoView({
                        behavior: "smooth",
                        block: "center",
                      })
                    }
                  >
                    Registrar os dados do aparelho <ChevronRight size={15} />
                  </button>
                </div>
              </li>
              <li>
                <span>2</span>
                <div>
                  <h3>Guardar o cartão antes de trocar firmware</h3>
                  <p>
                    Copie o conteúdo completo do microSD para uma pasta no Mac.
                    Preserve também as pastas ocultas, configurações e
                    progresso. Um backup do cartão não é backup da memória
                    interna do firmware.
                  </p>
                </div>
              </li>
              <li>
                <span>3</span>
                <div>
                  <h3>Escolher a versão certa</h3>
                  <p>
                    CrossInk é a recomendação para interface por toque e menus
                    de leitura. CrossPoint é a alternativa oficial da base, com
                    catálogo OPDS e KOSync. Ambos têm compilação própria para o
                    Pro.
                  </p>
                </div>
              </li>
            </ol>
            <div className="xt-firmware-update">
              <span>
                Consultar e preparar versões estáveis novas, sem gravar o
                aparelho.
              </span>
              <button
                className="xt-secondary"
                disabled={Boolean(busy) || active}
                onClick={() => prepare("firmware")}
              >
                <RefreshCw size={15} /> Conferir atualizações
              </button>
            </div>
            <div className="xt-firmware">
              <div className="xt-firmware-choices">
                {info?.releases.map((r) => (
                  <button
                    key={r.id}
                    onClick={() => setFirmwareId(r.id)}
                    className={firmwareId === r.id ? "selected" : ""}
                  >
                    <span>
                      {r.name}{" "}
                      {r.recommended && <small>Recomendado para UI</small>}
                    </span>
                    <strong>{r.version}</strong>
                    <span>
                      {r.id === "crossink"
                        ? "Menus para toque, temas e USB Drive"
                        : "Projeto base e recursos de leitura"}
                    </span>
                  </button>
                ))}
              </div>
              {release && (
                <div className="xt-firmware-detail">
                  <div>
                    <ShieldCheck size={20} />
                    <strong>
                      {release.name} {release.version} · X4 Pro
                    </strong>
                    <span>ESP32-S3</span>
                  </div>
                  <p>
                    Versão estável consultada em{" "}
                    {info?.checkedAt
                      ? new Date(
                          info.checkedAt + "T12:00:00Z",
                        ).toLocaleDateString("pt-BR")
                      : ""}
                    . Arquivo separado e conferido por SHA-256; a biblioteca não
                    grava firmware automaticamente.
                  </p>
                  <div className="xt-actions">
                    {release.ready ? (
                      <a className="xt-primary" href={release.downloadUrl}>
                        <Download size={16} /> Baixar firmware do Pro
                      </a>
                    ) : (
                      <span>Arquivo ainda não preparado neste servidor.</span>
                    )}
                    <a
                      className="xt-secondary"
                      href={release.installer}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Abrir instalador oficial <ExternalLink size={15} />
                    </a>
                    <a
                      className="xt-text"
                      href={release.releaseUrl}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Notas da versão
                    </a>
                  </div>
                  <details>
                    <summary>Conferir arquivo e checksum</summary>
                    <p>
                      {release.file} · {size(release.bytes)}
                    </p>
                    <code>{release.sha256}</code>
                    <button
                      className="xt-text"
                      onClick={() => copy(release.sha256)}
                    >
                      <Copy size={14} /> Copiar SHA-256
                    </button>
                  </details>
                </div>
              )}
            </div>
            <div className="xt-callout">
              <h3>Primeira instalação é diferente de atualização</h3>
              <p>
                <strong>Ainda original ou bloqueado:</strong> identifique a
                variante e siga o instalador oficial específico do X4 Pro. Não
                use os comandos de ESP32-C3 do X4/X3.
              </p>
              <p>
                No instalador oficial, selecione{" "}
                <strong>X4 Pro / ESP32-S3</strong>. Se o USB estiver bloqueado,
                use a opção <strong>I have a locked device</strong> no Inky e
                siga o fluxo próprio para gerar e instalar o update.bin. Não
                renomeie outro firmware para tentar substituir esse processo.
              </p>
              <p>
                <strong>Já usando CrossInk/CrossPoint:</strong> copie o .bin do
                Pro para o cartão e siga Settings → System → SD Card Firmware
                Update. Mantenha carga e conexão durante a atualização.
              </p>
              <a
                className="xt-text"
                href="https://github.com/uxjulia/CrossInk/blob/v1.6.1/docs/installation.md"
                target="_blank"
                rel="noreferrer"
              >
                Consultar instalação e recuperação <ExternalLink size={14} />
              </a>
            </div>
          </section>
          <aside className="xt-aside">
            <section id="xt-profile" className="xt-profile">
              <h2>Seu aparelho</h2>
              <p>
                Esses dados ficam salvos na biblioteca. Por enquanto, a variante
                está a confirmar.
              </p>
              <label className="xt-check">
                <input
                  type="checkbox"
                  checked={profile.received}
                  onChange={(e) => update({ received: e.target.checked })}
                />{" "}
                Já recebi o X4 Pro
              </label>
              <label>
                Variante informada no aparelho
                <select
                  value={profile.variant}
                  onChange={(e) => update({ variant: e.target.value })}
                >
                  <option value="unknown">Ainda não confirmada</option>
                  <option value="international">
                    Internacional / Developer
                  </option>
                  <option value="chinese">Firmware chinês</option>
                </select>
              </label>
              <label>
                Firmware atual
                <select
                  value={profile.installed}
                  onChange={(e) => update({ installed: e.target.value })}
                >
                  <option value="unknown">Ainda não conferi</option>
                  <option value="stock">Original Xteink</option>
                  <option value="crossink">CrossInk</option>
                  <option value="crosspoint">CrossPoint</option>
                </select>
              </label>
              <label>
                Versão em Configurações → Sobre
                <input
                  value={profile.version}
                  placeholder="Preencher quando chegar"
                  onChange={(e) => update({ version: e.target.value })}
                />
              </label>
              <button
                className="xt-primary"
                disabled={Boolean(busy)}
                onClick={save}
              >
                {busy === "save" ? (
                  <LoaderCircle size={16} className="spin" />
                ) : (
                  <Check size={16} />
                )}{" "}
                Salvar dados
              </button>
            </section>
            <section className="xt-quiet">
              <h3>Conforto para ler</h3>
              <p>
                Comece com uma fonte de 18–20 pt, margens pequenas e idioma
                português quando disponível. Ajuste a luz na intensidade
                necessária e confira acentos, notas e imagens num livro curto.
              </p>
              <button className="xt-text" onClick={() => setTab("books")}>
                Escolher um livro para testar <ChevronRight size={14} />
              </button>
            </section>
          </aside>
        </div>
      )}
      {tab === "books" && (
        <section className="xt-books">
          <div className="xt-heading">
            <h2>O acervo no seu leitor.</h2>
            <p>
              EPUBs com os mesmos bytes da biblioteca, prontos para leitura e
              comparação por conteúdo. Livros digitais não precisam ser
              reconvertidos.
            </p>
          </div>
          <div className="xt-opds">
            <Wifi size={26} />
            <div>
              <h3>O caminho mais simples: baixar no próprio Xteink</h3>
              <p>
                No CrossInk, abra File Transfer → OPDS Browser e adicione este
                catálogo. Busque pelo título ou pela autoria e baixe pela
                internet.
              </p>
              <div className="xt-copy">
                <code>{info?.opds || location.origin + "/opds/epub"}</code>
                <button
                  onClick={() =>
                    copy(info?.opds || location.origin + "/opds/epub")
                  }
                  aria-label="Copiar endereço OPDS"
                >
                  <Copy size={17} />
                </button>
              </div>
            </div>
          </div>
          <div className="xt-book-workspace">
            <div className="xt-book-list">
              <div className="xt-select-toolbar">
                <label className="xt-search">
                  <Search size={17} />
                  <input
                    aria-label="Buscar livros para Xteink"
                    placeholder="Título ou autoria"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                  />
                </label>
                <select
                  aria-label="Seção de livros para Xteink"
                  value={section}
                  onChange={(e) => setSection(e.target.value)}
                >
                  <option value="books">Livros em pt-BR</option>
                  <option value="languages">Outros idiomas</option>
                  <option value="technical">Biblioteca Zero</option>
                  <option value="comics">Quadrinhos</option>
                  <option value="all">Todos os EPUBs</option>
                </select>
              </div>
              <div className="xt-shortcuts">
                <button
                  onClick={() =>
                    setSelected(
                      new Set(
                        epubBooks
                          .filter((b) => b.status === "reading")
                          .map((b) => b.id),
                      ),
                    )
                  }
                >
                  Em leitura
                </button>
                <button
                  onClick={() =>
                    setSelected(
                      new Set(
                        epubBooks
                          .filter((b) => b.priority && shelfOf(b) === "books")
                          .slice(0, 10)
                          .map((b) => b.id),
                      ),
                    )
                  }
                >
                  Próximos 10
                </button>
                <button
                  onClick={() => setSelected(new Set(visible.map((b) => b.id)))}
                >
                  Selecionar esta lista ({visible.length})
                </button>
                <button onClick={() => setSelected(new Set())}>Limpar</button>
              </div>
              <div className="xt-list-count">
                {visible.length} títulos prontos · {selected.size} selecionados
              </div>
              <div className="xt-book-rows">
                {visible.map((b) => (
                  <label
                    key={b.id}
                    className={
                      "xt-book-row " + (selected.has(b.id) ? "selected" : "")
                    }
                  >
                    <input
                      type="checkbox"
                      checked={selected.has(b.id)}
                      onChange={() => add(b)}
                    />
                    {b.cover?.url ? (
                      <img src={b.cover.url} alt="" loading="lazy" />
                    ) : (
                      <BookOpen size={25} />
                    )}
                    <span>
                      <strong>{b.title}</strong>
                      <small>{b.author}</small>
                      <em>
                        {b.language} ·{" "}
                        {size(b.files.find((f) => f.format === "EPUB")?.bytes)}
                      </em>
                    </span>
                    <span className="xt-ready">
                      EPUB <Check size={13} />
                    </span>
                  </label>
                ))}
              </div>
            </div>
            <aside className="xt-transfer">
              <h3>Levar a seleção</h3>
              <p>
                <strong>{chosen.length} livros</strong>
                <span>{size(chosenBytes)}</span>
              </p>
              <button
                className="xt-primary"
                disabled={!chosen.length || Boolean(busy)}
                onClick={() => prepare("bundle")}
              >
                <FolderDown size={17} /> Baixar pacote para cartão
              </button>
              <button
                className="xt-secondary"
                disabled={!chosen.length || Boolean(busy)}
                onClick={copyUsb}
              >
                <HardDrive size={17} /> Copiar para cartão / USB
              </button>
              <small>
                O pacote contém uma pasta Biblioteca. A cópia direta pede que
                você escolha o cartão e confere SHA-256 dos novos arquivos.
                Arquivos existentes são preservados.
              </small>
              <hr />
              <h3>Enviar por Wi-Fi</h3>
              <p className="xt-small">
                Abra File Transfer no Xteink e conecte o Mac à mesma rede ou ao
                ponto de acesso do leitor.
              </p>
              <label>
                IP mostrado no Xteink
                <input
                  placeholder="192.168.4.1"
                  value={profile.address}
                  onChange={(e) => update({ address: e.target.value })}
                />
              </label>
              <div className="xt-actions">
                <button
                  className="xt-secondary"
                  disabled={Boolean(busy) || !profile.address}
                  onClick={() =>
                    action("probe", async () => {
                      const r = await post("/api/xteink/probe", {
                        address: profile.address,
                      });
                      setConnection(r);
                      setNotice("X4 Pro encontrado: " + r.version);
                    })
                  }
                >
                  <Wifi size={16} /> Testar conexão
                </button>
              </div>
              {connection && (
                <p className="xt-connection">
                  <CheckCircle2 size={15} />
                  {connection.device} · {connection.version}
                </p>
              )}
              {connection && (
                <button
                  className="xt-secondary"
                  disabled={Boolean(busy)}
                  onClick={() =>
                    action("catalog", async () => {
                      await post("/api/xteink/catalog", {
                        address: profile.address,
                      });
                      setNotice(
                        "Catálogo adicionado ao leitor. Seus outros catálogos foram preservados.",
                      );
                    })
                  }
                >
                  <BookOpen size={16} /> Adicionar catálogo ao leitor
                </button>
              )}
              <button
                className="xt-primary"
                disabled={!chosen.length || !connection || Boolean(busy)}
                onClick={() => prepare("wifi")}
              >
                <Upload size={16} /> Enviar seleção e conferir
              </button>
              {!state?.localBridge && (
                <div className="xt-local-note">
                  <Monitor size={17} />
                  <span>
                    O envio direto roda pelo Mac que alcança o leitor.{" "}
                    <a
                      href={
                        info?.localPortal ||
                        "http://127.0.0.1:4317/?dispositivo=xteink"
                      }
                      target="_blank"
                      rel="noreferrer"
                    >
                      Abrir painel local do Mac
                    </a>
                    . Para baixar no aparelho, use OPDS acima.
                  </span>
                </div>
              )}
            </aside>
          </div>
        </section>
      )}
      {tab === "pdf" && (
        <section className="xt-pdf">
          <div className="xt-heading">
            <h2>PDF, com uma prévia de verdade.</h2>
            <p>
              O firmware não abre PDF nativamente. O conversor prepara páginas
              XTC em preto e branco, na resolução de 480 × 800 do X4 Pro. O PDF
              original fica preservado.
            </p>
          </div>
          <div className="xt-columns">
            <section className="xt-main">
              <div className="xt-pdf-form">
                <label>
                  Arquivo PDF
                  <select
                    value={
                      pdfKey ||
                      (pdfs[0]?.book.id || "") + ":" + (pdfs[0]?.index || 0)
                    }
                    onChange={(e) => {
                      setPdfKey(e.target.value);
                      setPage(1);
                    }}
                  >
                    {pdfs.map((p) => (
                      <option
                        key={p.book.id + ":" + p.index}
                        value={p.book.id + ":" + p.index}
                      >
                        {p.book.title} — {size(p.file.bytes)}
                      </option>
                    ))}
                  </select>
                </label>
                <fieldset>
                  <legend>Como aproveitar a tela</legend>
                  {[
                    [
                      "fit",
                      "Página inteira",
                      "Mantém a página; texto pequeno pode ficar difícil.",
                    ],
                    [
                      "width",
                      "Largura e faixas",
                      "Recorta margens e divide páginas altas em faixas.",
                    ],
                    [
                      "landscape",
                      "Paisagem ampliada",
                      "Use o aparelho de lado; mais largura para texto e tabelas.",
                    ],
                  ].map(([id, title, desc]) => (
                    <label
                      className={
                        "xt-radio " + (layout === id ? "selected" : "")
                      }
                      key={id}
                    >
                      <input
                        type="radio"
                        name="xt-layout"
                        checked={layout === id}
                        onChange={() => setLayout(id)}
                      />
                      <span>
                        <strong>{title}</strong>
                        <small>{desc}</small>
                      </span>
                    </label>
                  ))}
                </fieldset>
                <div className="xt-pdf-options">
                  <label>
                    Página para amostra
                    <input
                      type="number"
                      min="1"
                      max="2000"
                      value={page}
                      onChange={(e) =>
                        setPage(Math.max(1, Number(e.target.value) || 1))
                      }
                    />
                  </label>
                  <label>
                    Preto e branco
                    <select
                      value={monochrome}
                      onChange={(e) => setMonochrome(e.target.value)}
                    >
                      <option value="text">Texto com mais contraste</option>
                      <option value="images">Tons para imagens</option>
                    </select>
                  </label>
                  <label className="xt-check">
                    <input
                      type="checkbox"
                      checked={crop}
                      onChange={(e) => setCrop(e.target.checked)}
                    />{" "}
                    Recortar margens brancas
                  </label>
                </div>
                <div className="xt-actions">
                  <button
                    className="xt-primary"
                    disabled={
                      !pdf || Boolean(busy) || info?.conversionReady === false
                    }
                    onClick={() =>
                      prepare("pdf", {
                        bookId: pdf?.book.id,
                        fileIndex: pdf?.index,
                        page,
                        layout,
                        crop,
                        monochrome,
                        preview: true,
                      })
                    }
                  >
                    <FileText size={16} /> Gerar amostra desta página
                  </button>
                  <button
                    className="xt-secondary"
                    disabled={
                      !pdf || Boolean(busy) || info?.conversionReady === false
                    }
                    onClick={() =>
                      prepare("pdf", {
                        bookId: pdf?.book.id,
                        fileIndex: pdf?.index,
                        page,
                        layout,
                        crop,
                        monochrome,
                        preview: false,
                      })
                    }
                  >
                    <Download size={16} /> Preparar PDF completo em XTC
                  </button>
                </div>
                {info?.conversionReady === false && (
                  <p role="alert">
                    O conversor ainda não está disponível neste servidor. Use o
                    painel local do Mac.
                  </p>
                )}
              </div>
              <div className="xt-preview">
                {preview ? (
                  <>
                    <div>
                      <strong>{preview.title}</strong>
                      <a href={preview.downloadUrl}>Baixar amostra XTC</a>
                    </div>
                    <img
                      src={preview.previewUrl}
                      alt="Página convertida para conferir texto e diagramas no Xteink"
                    />
                    <p>
                      Amostra do último preparo. Confira acentos, tamanho das
                      letras e diagramas. Na opção paisagem, gire o aparelho;
                      mantenha a orientação retrato do XTC no firmware.
                    </p>
                  </>
                ) : (
                  <div className="xt-preview-empty">
                    <FileText size={42} />
                    <h3>Teste uma página antes de converter tudo.</h3>
                    <p>
                      Escolha uma página com texto e figuras. A amostra mostra o
                      resultado do recorte e da resolução do leitor.
                    </p>
                  </div>
                )}
              </div>
            </section>
            <aside className="xt-aside">
              <section className="xt-quiet">
                <h3>O que funciona melhor</h3>
                <p>
                  <strong>Romances e texto corrido:</strong> prefira EPUB, com
                  tamanho de fonte ajustável e sincronização de leitura.
                </p>
                <p>
                  <strong>Diagramas e fórmulas:</strong> XTC preserva a
                  disposição, mas é página fixa e não recompõe o texto.
                </p>
                <p>
                  <strong>A4, duas colunas e digitalizações:</strong> a tela
                  pequena pode não ser confortável, mesmo após converter.
                  Confira a amostra; celular e Mac continuam sendo boas opções
                  para consultar esses PDFs.
                </p>
                <p>
                  O XTC tem progresso separado. A conversão não transforma uma
                  posição de PDF em uma posição de EPUB.
                </p>
                <a
                  className="xt-text"
                  href="https://github.com/crosspoint-reader/crosspoint-reader/blob/develop/lib/Xtc/Xtc/XtcTypes.h"
                  target="_blank"
                  rel="noreferrer"
                >
                  Formato usado pelo firmware <ExternalLink size={14} />
                </a>
              </section>
            </aside>
          </div>
        </section>
      )}
      {tab === "sync" && (
        <section className="xt-sync">
          <div className="xt-heading">
            <h2>Continue de onde parou.</h2>
            <p>
              O Xteink e o KOReader usam o mesmo servidor desta biblioteca. O
              progresso fica associado ao conteúdo do arquivo; por isso os
              pacotes mantêm os EPUBs intactos.
            </p>
          </div>
          <div className="xt-columns">
            <section className="xt-main">
              <ol className="xt-steps">
                <li>
                  <span>1</span>
                  <div>
                    <h3>Configurar uma vez</h3>
                    <p>
                      No CrossInk/CrossPoint, abra CrossPoint Sync / KOReader
                      Sync e escolha servidor personalizado. Use comparação{" "}
                      <strong>Binary / conteúdo</strong>.
                    </p>
                    <button
                      className="xt-secondary"
                      disabled={Boolean(busy)}
                      onClick={reveal}
                    >
                      <ShieldCheck size={16} /> Mostrar configuração do
                      sincronismo
                    </button>
                    {sync && (
                      <dl className="xt-credentials">
                        <dt>Servidor</dt>
                        <dd>
                          {sync.addresses[0] || location.origin}
                          <button
                            aria-label="Copiar servidor de sincronismo"
                            onClick={() =>
                              copy(sync.addresses[0] || location.origin)
                            }
                          >
                            <Copy size={15} />
                          </button>
                        </dd>
                        <dt>Usuário</dt>
                        <dd>
                          {sync.username}
                          <button
                            aria-label="Copiar usuário de sincronismo"
                            onClick={() => copy(sync.username)}
                          >
                            <Copy size={15} />
                          </button>
                        </dd>
                        <dt>Senha do sincronismo</dt>
                        <dd>
                          <details>
                            <summary>Mostrar senha</summary>
                            <code>{sync.password}</code>
                            <button
                              aria-label="Copiar senha do sincronismo"
                              onClick={() => copy(sync.password)}
                            >
                              <Copy size={15} />
                            </button>
                          </details>
                        </dd>
                      </dl>
                    )}
                  </div>
                </li>
                <li>
                  <span>2</span>
                  <div>
                    <h3>Enviar ao terminar; consultar antes de continuar</h3>
                    <p>
                      Sincronize no leitor com Wi-Fi ao pausar o livro. No
                      próximo aparelho, consulte o progresso antes de avançar.
                      Fora da rede, leia normalmente e sincronize quando voltar.
                    </p>
                    <p>
                      O protocolo atualiza a posição e o status Lendo; ao
                      receber 100%, marca Lido. Um livro já marcado como lido
                      não volta para Lendo automaticamente.
                    </p>
                  </div>
                </li>
                <li>
                  <span>3</span>
                  <div>
                    <h3>Conferir o primeiro livro nos dois aparelhos</h3>
                    <p>
                      Entre Xteink/KOReader e o leitor web, a retomada é
                      aproximada ao capítulo e porcentagem. Destaques e notas
                      não são sincronizados pelo KOSync. O teste do seu aparelho
                      ainda está pendente.
                    </p>
                  </div>
                </li>
              </ol>
              <div className="xt-progress-heading">
                <h3>Último progresso recebido</h3>
                <button
                  className="xt-secondary"
                  onClick={() =>
                    action("refresh", async () => {
                      await ensureOwner();
                      await load();
                      setNotice(
                        "Progresso recebido atualizado. O leitor precisa enviar sua posição pelo Wi-Fi.",
                      );
                    })
                  }
                >
                  <RefreshCw size={15} /> Atualizar consulta
                </button>
              </div>
              {state?.progress?.length ? (
                <div className="xt-progress-list">
                  {state.progress.map((p) => (
                    <div key={p.document}>
                      <BookOpen size={19} />
                      <span>
                        <strong>
                          {p.title || p.device || "Leitura sincronizada"}
                        </strong>
                        <small>
                          {p.device} · {when(p.timestamp)}
                        </small>
                        <progress value={p.percentage} max="1" />
                      </span>
                      <b>{Math.round(p.percentage * 100)}%</b>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="xt-empty">
                  {canWrite
                    ? "Nenhum progresso recebido ainda. Depois de configurar, sincronize um livro no leitor."
                    : "Confirme sua senha para consultar o progresso dos aparelhos."}
                </div>
              )}
            </section>
            <aside className="xt-aside">
              <section className="xt-quiet">
                <h3>Configuração no cartão</h3>
                <p>
                  Para uma primeira instalação, o pacote contém os arquivos do
                  servidor e do OPDS. As credenciais são do sincronismo,
                  diferentes da senha de gravação do portal.
                </p>
                <button
                  className="xt-secondary"
                  disabled={Boolean(busy)}
                  onClick={() =>
                    prepare("bundle", { bookIds: [], includeConfig: true })
                  }
                >
                  <FolderDown size={16} /> Preparar configuração inicial
                </button>
                <p className="xt-small">
                  Extraia em uma pasta temporária. Antes de copiar, guarde o
                  conteúdo de .crosspoint. Copie os JSONs de Primeira
                  configuracao para .crosspoint na raiz do cartão. Se já usa
                  outros catálogos, adicione o OPDS pela interface do leitor
                  para preservá-los.
                </p>
                <h3>O que já foi verificado</h3>
                <ul>
                  <li>Pacotes com bytes idênticos ao acervo.</li>
                  <li>Protocolo de transferência e conferência SHA-256.</li>
                  <li>
                    KOSync e atualização de status com preservação das notas.
                  </li>
                  <li>
                    Arquivo e amostra XTC compatíveis com a estrutura
                    documentada.
                  </li>
                </ul>
                <p>
                  <strong>No seu X4 Pro:</strong> instalação, Wi-Fi e qualidade
                  visual serão conferidos quando ele chegar.
                </p>
              </section>
            </aside>
          </div>
        </section>
      )}
      {jobs.length > 0 && (
        <section className="xt-jobs" aria-label="Preparos e transferências">
          <div className="xt-progress-heading">
            <h2>Seus preparos</h2>
            <button
              className="xt-text"
              onClick={() =>
                action("jobs", async () => {
                  await load();
                })
              }
            >
              <RefreshCw size={15} /> Atualizar
            </button>
          </div>
          <div className="xt-job-list">
            {jobs.slice(0, 8).map((j) => (
              <article key={j.id} className={"xt-job " + j.status}>
                <div>
                  {j.status === "complete" ? (
                    <CheckCircle2 size={21} />
                  ) : ["running", "queued"].includes(j.status) ? (
                    <LoaderCircle size={21} className="spin" />
                  ) : (
                    <FileText size={21} />
                  )}
                  <span>
                    <strong>{j.title}</strong>
                    <small>
                      {jobLabels[j.status]}
                      {j.bytes ? " · " + size(j.bytes) : ""}
                      {j.result?.pages
                        ? " · " + j.result.pages + " páginas XTC"
                        : ""}
                      {j.result?.sent !== undefined
                        ? " · " +
                          j.result.sent +
                          " enviado(s), " +
                          j.result.skipped +
                          " existente(s) preservado(s)"
                        : ""}
                    </small>
                  </span>
                  {j.downloadUrl && (
                    <a className="xt-secondary" href={j.downloadUrl}>
                      <Download size={15} /> Baixar{" "}
                      {j.preview
                        ? "amostra"
                        : j.kind === "pdf"
                          ? "XTC"
                          : "pacote"}
                    </a>
                  )}
                  {["queued", "running"].includes(j.status) && (
                    <button
                      className="xt-text"
                      onClick={() =>
                        action("cancel", async () => {
                          await post(
                            "/api/xteink/jobs/" + j.id + "/cancel",
                            {},
                          );
                          await load();
                        })
                      }
                    >
                      Cancelar
                    </button>
                  )}
                </div>
                {["running", "queued"].includes(j.status) && (
                  <progress max={j.total || 1} value={j.done} />
                )}
                {!["queued", "running"].includes(j.status) && (
                  <button
                    className="xt-text xt-remove"
                    onClick={() =>
                      action("remove", async () => {
                        await api("/api/xteink/jobs/" + j.id, {
                          method: "DELETE",
                        });
                        await load();
                        setNotice(
                          "Preparo removido. Os livros originais foram preservados.",
                        );
                      })
                    }
                  >
                    Remover preparo
                  </button>
                )}
                {j.message && <p>{j.message}</p>}
                {j.error && <p role="alert">{j.error}</p>}
              </article>
            ))}
          </div>
        </section>
      )}
      <footer className="xt-footer">
        <span>Fontes verificadas em 16/11/2026.</span>
        <a
          href="https://github.com/uxjulia/CrossInk"
          target="_blank"
          rel="noreferrer"
        >
          CrossInk <ExternalLink size={12} />
        </a>
        <a
          href="https://github.com/crosspoint-reader/crosspoint-reader"
          target="_blank"
          rel="noreferrer"
        >
          CrossPoint <ExternalLink size={12} />
        </a>
        <a
          href="https://www.xteink.com/products/xteink-x4-pro-pocket-ereader"
          target="_blank"
          rel="noreferrer"
        >
          Xteink <ExternalLink size={12} />
        </a>
      </footer>
    </main>
  );
}
