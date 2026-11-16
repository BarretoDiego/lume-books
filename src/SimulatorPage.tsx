import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowUp,
  ArrowDown,
  BookOpen,
  Check,
  ChevronRight,
  Download,
  Folder,
  FolderPlus,
  HardDrive,
  Home,
  Keyboard,
  LoaderCircle,
  Maximize2,
  Minimize2,
  Play,
  Power,
  RefreshCw,
  Search,
  Settings2,
  Upload,
  X,
  Camera,
  FileText,
  Trash2,
} from "lucide-react";
import {
  ReaderSimulator,
  simulatorBuilds,
  type CardEntry,
} from "./simulator-runtime";
import { libraryFetch } from "./library-fetch";
import { normalize, shelfOf, type Book } from "./types";
import "./simulator.css";
const filesCount = (n: number) => n + " " + (n === 1 ? "arquivo" : "arquivos");
const formatBytes = (n: number) =>
  n >= 1048576 ? (n / 1048576).toFixed(1) + " MB" : Math.ceil(n / 1024) + " KB";
const saveFile = (bytes: Uint8Array | Blob, name: string) => {
  const blob = bytes instanceof Blob ? bytes : new Blob([bytes as BlobPart]);
  const url = URL.createObjectURL(blob),
    a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
};
const initial = new URLSearchParams(location.search);
export default function SimulatorPage() {
  const [buildId, setBuildId] = useState(
      initial.get("firmware") ||
        simulatorBuilds.find((b) => b.name === "CrossInk")!.id,
    ),
    [battery, setBattery] = useState(
      Math.max(1, Math.min(100, Number(initial.get("battery")) || 80)),
    ),
    [usb, setUsb] = useState(initial.get("usb") === "1");
  const build =
    simulatorBuilds.find((b) => b.id === buildId) || simulatorBuilds[0];
  const engine = useRef<ReaderSimulator | null>(null),
    canvas = useRef<HTMLCanvasElement>(null),
    fileInput = useRef<HTMLInputElement>(null),
    backupInput = useRef<HTMLInputElement>(null);
  const [phase, setPhase] = useState<"idle" | "loading" | "ready" | "error">(
      "idle",
    ),
    [message, setMessage] = useState(
      "Escolha o firmware e ligue seu leitor virtual.",
    ),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [books, setBooks] = useState<Book[]>([]),
    [query, setQuery] = useState(""),
    [section, setSection] = useState("books"),
    [selected, setSelected] = useState<Set<string>>(new Set()),
    [panel, setPanel] = useState("library"),
    [directory, setDirectory] = useState("books"),
    [entries, setEntries] = useState<CardEntry[]>([]),
    [expanded, setExpanded] = useState(false),
    [screenOnly, setScreenOnly] = useState(false),
    [orientation, setOrientation] = useState(false),
    [newFolder, setNewFolder] = useState(""),
    [cardError, setCardError] = useState("");
  const ready = phase === "ready";
  const activeBuild = engine.current?.build || build;
  const updateCard = () => {
    const r = engine.current;
    if (r?.ready)
      try {
        setEntries(r.list(directory));
      } catch {
        setDirectory("");
        setEntries(r.list(""));
      }
  };
  useEffect(() => {
    document.title = "Simulador X4 Pro | Minha biblioteca";
    void libraryFetch("/api/catalog")
      .then((r) => {
        if (!r.ok) throw Error();
        return r.json();
      })
      .then((v) => setBooks(v.books || []))
      .catch(() =>
        setCardError(
          "Não foi possível consultar a biblioteca. Você ainda pode importar arquivos do aparelho.",
        ),
      );
  }, []);
  useEffect(() => {
    updateCard();
  }, [directory, phase]);
  useEffect(() => {
    if (!ready) return;
    const id = setInterval(() => {
      void engine.current
        ?.save()
        .then(() => {
          updateCard();
        })
        .catch((e) => setCardError(e.message));
    }, 5000);
    const save = () => {
      void engine.current?.save().catch(() => {});
    };
    window.addEventListener("pagehide", save);
    document.addEventListener("visibilitychange", save);
    return () => {
      clearInterval(id);
      window.removeEventListener("pagehide", save);
      document.removeEventListener("visibilitychange", save);
    };
  }, [ready, directory]);
  useEffect(() => {
    if (!canvas.current) return;
    const observe = new MutationObserver(() =>
      setOrientation(
        Boolean(canvas.current && canvas.current.width > canvas.current.height),
      ),
    );
    observe.observe(canvas.current, {
      attributes: true,
      attributeFilter: ["width", "height"],
    });
    return () => observe.disconnect();
  }, []);
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape" && expanded) {
        e.stopPropagation();
        setExpanded(false);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [expanded]);
  const compatible = useMemo(
    () =>
      books.flatMap((b) =>
        b.files.flatMap((f, index) =>
          ["EPUB", "TXT", "XTC", "XTCH"].includes(f.format)
            ? [{ book: b, file: f, index, key: b.id + ":" + index }]
            : [],
        ),
      ),
    [books],
  );
  const available = useMemo(
    () =>
      compatible
        .filter(
          (e) =>
            (section === "all" || shelfOf(e.book) === section) &&
            (!query ||
              normalize(e.book.title + " " + e.book.author).includes(
                normalize(query),
              )),
        )
        .sort((a, b) => a.book.title.localeCompare(b.book.title, "pt-BR")),
    [compatible, section, query],
  );
  const start = async () => {
    if (engine.current) {
      await reboot();
      return;
    }
    setError("");
    setPhase("loading");
    history.replaceState(
      null,
      "",
      "/simulador/?" +
        new URLSearchParams({
          firmware: buildId,
          battery: String(battery),
          usb: usb ? "1" : "0",
          ligar: "1",
        }),
    );
    const r = new ReaderSimulator(build, setMessage, () => {
      if (engine.current && !engine.current.ready) setPhase("error");
    });
    engine.current = r;
    try {
      await r.boot(canvas.current!, battery, usb);
      setPhase("ready");
      setEntries(r.list("books"));
    } catch (e) {
      setPhase("error");
      setError((e as Error).message);
    }
  };
  const reboot = async () => {
    setError("");
    try {
      await engine.current?.save();
      location.assign(
        "/simulador/?" +
          new URLSearchParams({
            firmware: buildId,
            battery: String(battery),
            usb: usb ? "1" : "0",
            ligar: "1",
          }),
      );
    } catch (e) {
      setError((e as Error).message);
    }
  };
  useEffect(() => {
    if (initial.get("ligar") === "1" && !engine.current) void start();
  }, []);
  const action = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setCardError("");
    try {
      await fn();
      updateCard();
    } catch (e) {
      setCardError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const importBooks = () =>
    action(async () => {
      const r = engine.current;
      if (!r?.ready) throw Error("Ligue o simulador primeiro.");
      let copied = 0,
        kept = 0;
      for (const entry of compatible.filter((e) => selected.has(e.key))) {
        const name = entry.file.name.replace(/[\\/:*?"<>|]/g, "_");
        if (r.exists("books/" + name)) {
          kept++;
          continue;
        }
        if (entry.file.bytes > 100 * 1048576)
          throw Error(
            "Este arquivo supera o limite de 100 MB para o cartão virtual.",
          );
        const res = await libraryFetch(
          "/api/files/" + entry.book.id + "?index=" + entry.index,
        );
        if (!res.ok) throw Error("Não foi possível ler " + entry.book.title);
        const bytes = new Uint8Array(await res.arrayBuffer());
        if (entry.file.sha256) {
          const hash = [
            ...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
          ]
            .map((n) => n.toString(16).padStart(2, "0"))
            .join("");
          if (hash !== entry.file.sha256)
            throw Error("A cópia não confere: " + entry.book.title);
        }
        await r.write("books/" + name, bytes);
        copied++;
      }
      setSelected(new Set());
      setDirectory("books");
      setPanel("card");
      setMessage(
        `${filesCount(copied)} no cartão virtual. ${kept ? filesCount(kept) + " já existentes foram preservados. " : ""}Abra a pasta books no leitor.`,
      );
    });
  const importFiles = (files: File[]) =>
    action(async () => {
      let added = 0;
      for (const f of files) {
        if (f.name.toLowerCase().endsWith(".pdf"))
          throw Error("Converta o PDF para XTC em Meu Xteink → Preparar PDFs.");
        if (f.size > 100 * 1048576) throw Error("Use arquivos de até 100 MB.");
        if (
          await engine.current!.write(
            (directory ? directory + "/" : "") +
              f.name.replace(/[\\/:*?"<>|]/g, "_"),
            new Uint8Array(await f.arrayBuffer()),
          )
        )
          added++;
      }
      setMessage(
        `${filesCount(added)} no cartão virtual. Arquivos existentes foram preservados.`,
      );
    });
  const exportCard = () =>
    action(async () => {
      const { default: JSZip } = await import("jszip");
      const zip = new JSZip();
      for (const f of await engine.current!.exportCard())
        zip.file(f.path, f.bytes);
      zip.file(
        "LEIA-ME-simulador.txt",
        "Cartão virtual de " +
          build.name +
          " " +
          build.version +
          " para X4 Pro. Contém cópias de livros e estado de leitura do simulador. Preserve os arquivos ocultos. Não contém firmware nem deve substituir todo o cartão de um aparelho real.\n",
      );
      saveFile(
        await zip.generateAsync({ type: "blob", compression: "DEFLATE" }),
        "Cartao-virtual-" +
          build.name +
          "-" +
          new Date().toISOString().slice(0, 10) +
          ".zip",
      );
      setMessage("Cópia do cartão virtual exportada.");
    });
  const restoreCard = (file: File) =>
    action(async () => {
      if (file.size > 150 * 1048576)
        throw Error("O backup deve ter até 150 MB.");
      const { default: JSZip } = await import("jszip");
      const zip = await JSZip.loadAsync(file);
      let total = 0;
      const restored = [];
      for (const f of Object.values(zip.files)) {
        if (f.dir || f.name === "LEIA-ME-simulador.txt") continue;
        if (
          f.name.startsWith("/") ||
          f.name.split("/").some((p) => p === ".." || p === ".") ||
          f.name.includes("\\")
        )
          throw Error("Backup com um caminho inválido.");
        total += (f as any)._data?.uncompressedSize || 0;
        if (total > 150 * 1048576)
          throw Error("O conteúdo do backup excede 150 MB.");
        restored.push(f);
      }
      for (const f of restored)
        await engine.current!.write(f.name, await f.async("uint8array"), true);
      setMessage(
        "Backup restaurado no cartão virtual. Reinicie o simulador para recarregar as configurações.",
      );
    });
  const key = (key: string) => {
    const r = engine.current;
    r?.key(key, "keydown");
    setTimeout(() => r?.key(key, "keyup"), 140);
  };
  const screenshot = () => {
    const c = canvas.current;
    if (!c) return;
    const out = document.createElement("canvas");
    out.width = c.width;
    out.height = c.height;
    out.getContext("2d")!.drawImage(c, 0, 0);
    out.toBlob((b) => {
      if (b) saveFile(b, "X4-Pro-" + build.name + ".png");
    });
  };
  const touch = useRef<{ x: number; y: number } | null>(null);
  const mouse = (type: string, x: number, y: number) =>
    canvas.current?.dispatchEvent(
      new MouseEvent(type, {
        clientX: x,
        clientY: y,
        button: 0,
        buttons: type === "mouseup" ? 0 : 1,
        bubbles: true,
        cancelable: true,
        view: window,
      }),
    );
  const W = orientation ? 982 : 620,
    H = orientation ? 620 : 982,
    x = orientation ? 127 : 72,
    y = orientation ? 72 : 59,
    w = orientation ? 796 : 476,
    h = orientation ? 476 : 796;
  return (
    <main className="sim-page">
      <header className="sim-top">
        <a href="/?dispositivo=xteink">
          <ArrowLeft size={17} /> Meu Xteink
        </a>
        <span>Minha biblioteca</span>
        <a
          href="https://github.com/PewPewzxc/reader-simulator"
          target="_blank"
          rel="noreferrer"
        >
          Sobre o simulador
        </a>
      </header>
      <div className="sim-intro">
        <div>
          <h1>
            Seu X4 Pro.
            <br />
            Pode experimentar.
          </h1>
          <p>
            Toque na tela, explore os menus e leia seus livros. O código do
            firmware roda aqui, com um cartão virtual salvo neste navegador.
          </p>
        </div>
        <div className="sim-mode">
          <span className={ready ? "is-running" : ""} />
          {ready
            ? activeBuild.name + " " + activeBuild.version + " ligado"
            : "X4 Pro · ambiente de teste"}
        </div>
      </div>
      <div className="sim-workbench">
        <section
          className={"sim-reader" + (expanded ? " is-expanded" : "")}
          aria-label="Leitor virtual"
        >
          <div className="sim-reader-heading">
            <div>
              <strong>Xteink X4 Pro</strong>
              <span>
                {activeBuild.name} {activeBuild.version}
              </span>
            </div>
            <div>
              <button
                title={screenOnly ? "Mostrar aparelho" : "Apenas tela"}
                aria-label={screenOnly ? "Mostrar aparelho" : "Apenas tela"}
                aria-pressed={screenOnly}
                disabled={!ready}
                onClick={() => setScreenOnly(!screenOnly)}
              >
                <BookOpen size={17} />
              </button>
              <button
                aria-label={expanded ? "Reduzir leitor" : "Ampliar leitor"}
                onClick={() => setExpanded(!expanded)}
              >
                {expanded ? <Minimize2 size={17} /> : <Maximize2 size={17} />}
              </button>
            </div>
          </div>
          <div className="sim-stage">
            <div
              className={"sim-device-view" + (screenOnly ? " screen-only" : "")}
              style={{
                aspectRatio: screenOnly ? `${w}/${h}` : `${W}/${H}`,
                maxWidth: expanded
                  ? "min(100%, calc((100dvh - 210px) * " +
                    (screenOnly ? w / h : W / H) +
                    "))"
                  : undefined,
              }}
            >
              {phase === "idle" && (
                <div className="sim-off">
                  <img
                    src="/simulator-assets/frames/x4-pro.png"
                    alt="Desenho do Xteink X4 Pro"
                  />
                  <div>
                    <BookOpen size={40} />
                    <strong>Um leitor para explorar.</strong>
                    <button
                      className="sim-primary"
                      onClick={() => void start()}
                    >
                      <Play size={15} /> Ligar simulador
                    </button>
                  </div>
                </div>
              )}
              <canvas
                ref={canvas}
                id="canvas"
                aria-label="Tela interativa do firmware X4 Pro"
                tabIndex={0}
                className={phase === "idle" ? "is-hidden" : ""}
                style={
                  screenOnly
                    ? {
                        width: (W / w) * 100 + "%",
                        marginLeft: (-x / w) * 100 + "%",
                        marginTop: (-y / w) * 100 + "%",
                      }
                    : {}
                }
                onContextMenu={(e) => e.preventDefault()}
                onPointerDown={(e) => {
                  if (e.pointerType === "touch") {
                    e.preventDefault();
                    e.currentTarget.setPointerCapture(e.pointerId);
                    touch.current = { x: e.clientX, y: e.clientY };
                    mouse("mousemove", e.clientX, e.clientY);
                    mouse("mousedown", e.clientX, e.clientY);
                  }
                }}
                onPointerMove={(e) => {
                  if (e.pointerType === "touch" && touch.current) {
                    e.preventDefault();
                    mouse("mousemove", e.clientX, e.clientY);
                  }
                }}
                onPointerUp={(e) => {
                  if (e.pointerType === "touch" && touch.current) {
                    e.preventDefault();
                    mouse("mouseup", e.clientX, e.clientY);
                    touch.current = null;
                  }
                }}
                onPointerCancel={(e) => {
                  if (touch.current) {
                    mouse("mouseup", e.clientX, e.clientY);
                    touch.current = null;
                  }
                }}
              />
              {phase === "loading" && (
                <div className="sim-loading">
                  <LoaderCircle className="spin" size={25} />
                  <strong>Ligando o leitor…</strong>
                  <span>{message}</span>
                </div>
              )}
            </div>
          </div>
          <div className="sim-controls" aria-label="Controles do leitor">
            {[
              [Escape, "Voltar", ArrowLeft],
              ["h", "Início", Home],
              ["ArrowUp", "Anterior", ArrowUp],
              ["ArrowDown", "Próxima", ArrowDown],
              ["Enter", "Confirmar", Check],
            ].map(([k, label, Icon]) => (
              <button
                key={String(k)}
                disabled={!ready}
                onClick={() => key(String(k))}
              >
                <Icon size={17} />
                <span>{String(label)}</span>
              </button>
            ))}
          </div>
          <div className="sim-reader-foot">
            <span>
              {ready
                ? "Toque e deslize na tela. Use os botões nas bordas do aparelho ou os controles acima."
                : "A tela acende ao ligar o simulador."}
            </span>
            <button disabled={!ready} onClick={screenshot}>
              <Camera size={15} /> Capturar
            </button>
          </div>
        </section>
        <aside className="sim-console">
          <section className="sim-session">
            <div className="sim-section-title">
              <Settings2 size={18} />
              <h2>Seu ambiente de teste</h2>
            </div>
            <label>
              Firmware
              <select
                value={buildId}
                onChange={(e) => setBuildId(e.target.value)}
                disabled={phase === "loading"}
              >
                {simulatorBuilds.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name} {b.version}
                    {b.name === "CrossInk" ? " · recomendado" : ""}
                  </option>
                ))}
              </select>
            </label>
            <div className="sim-session-actions">
              <button
                className="sim-primary"
                disabled={phase === "loading"}
                onClick={() => void (engine.current ? reboot() : start())}
              >
                {phase === "loading" ? (
                  <LoaderCircle size={16} className="spin" />
                ) : engine.current ? (
                  <RefreshCw size={16} />
                ) : (
                  <Play size={16} />
                )}{" "}
                {engine.current ? "Reiniciar simulador" : "Ligar simulador"}
              </button>
              <button
                className="sim-icon"
                aria-label="Energia do leitor"
                title="Energia (P)"
                disabled={!ready}
                onClick={() => key("p")}
              >
                <Power size={17} />
              </button>
            </div>
            <p className="sim-message" role="status">
              {message}
            </p>
            {error && (
              <p role="alert" className="sim-error">
                {error}
              </p>
            )}
            {engine.current && buildId !== engine.current.build.id && (
              <p className="sim-note">
                Reinicie para usar {build.name} {build.version}. O cartão atual
                permanece preservado.
              </p>
            )}
            <details>
              <summary>Bateria, conexão e atalhos</summary>
              <label>
                Bateria simulada <output>{battery}%</output>
                <input
                  aria-label="Bateria simulada"
                  type="range"
                  min="1"
                  max="100"
                  value={battery}
                  onChange={(e) => setBattery(Number(e.target.value))}
                />
              </label>
              <label className="sim-check">
                <input
                  type="checkbox"
                  checked={usb}
                  onChange={(e) => setUsb(e.target.checked)}
                />{" "}
                Cabo USB simulado
              </label>
              <p>
                Reinicie para aplicar. A rede virtual usa a internet deste
                navegador; não cria Wi-Fi nem expõe o celular por USB.
              </p>
              <div className="sim-shortcuts">
                <Keyboard size={16} />
                <span>
                  ↑ ↓ páginas · Enter confirma · Esc volta · H início · P
                  energia · S repouso. Clique na tela antes de usar o teclado.
                </span>
              </div>
              <p>
                Menus, leitura, temas e configurações vêm do firmware real. Tela
                e-ink, consumo, hardware e instalação de firmware são simulados.
              </p>
            </details>
          </section>
          <section className="sim-card">
            <div className="sim-section-title">
              <HardDrive size={18} />
              <h2>Cartão virtual</h2>
              <span>{ready ? "Neste navegador" : "Pronto para criar"}</span>
            </div>
            <div className="sim-card-tabs">
              <button
                aria-pressed={panel === "library"}
                onClick={() => setPanel("library")}
              >
                Da biblioteca
              </button>
              <button
                aria-pressed={panel === "card"}
                onClick={() => {
                  setPanel("card");
                  updateCard();
                }}
              >
                Arquivos do cartão
              </button>
            </div>
            {panel === "library" ? (
              <>
                <div className="sim-search">
                  <Search size={16} />
                  <input
                    aria-label="Buscar livros para o simulador"
                    placeholder="Título ou autor"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                  />
                  {query && (
                    <button
                      aria-label="Limpar busca"
                      onClick={() => setQuery("")}
                    >
                      <X size={14} />
                    </button>
                  )}
                </div>
                <select
                  aria-label="Acervo para o simulador"
                  value={section}
                  onChange={(e) => {
                    setSection(e.target.value);
                    setSelected(new Set());
                  }}
                >
                  <option value="books">Livros em português</option>
                  <option value="technical">Biblioteca Zero</option>
                  <option value="languages">Outros idiomas</option>
                  <option value="comics">Quadrinhos</option>
                  <option value="all">Todos os arquivos compatíveis</option>
                </select>
                <p className="sim-list-info">
                  {filesCount(available.length)}{" "}
                  {available.length === 1 ? "compatível" : "compatíveis"} · até
                  20 por envio
                </p>
                <div className="sim-books">
                  {available.slice(0, 80).map((e) => (
                    <label key={e.key}>
                      <input
                        type="checkbox"
                        checked={selected.has(e.key)}
                        disabled={selected.size >= 20 && !selected.has(e.key)}
                        onChange={() =>
                          setSelected((previous) => {
                            const next = new Set(previous);
                            next.has(e.key)
                              ? next.delete(e.key)
                              : next.add(e.key);
                            return next;
                          })
                        }
                      />
                      <span>
                        <strong>{e.book.title}</strong>
                        <small>{e.book.author}</small>
                      </span>
                      <em>{e.file.format}</em>
                    </label>
                  ))}
                  {available.length === 0 && (
                    <p>
                      Nenhum arquivo encontrado. Tente outro título ou acervo.
                    </p>
                  )}
                  {available.length > 80 && (
                    <p>Use a busca para encontrar os demais títulos.</p>
                  )}
                </div>
                <button
                  className="sim-primary"
                  disabled={!ready || busy || !selected.size}
                  onClick={() => void importBooks()}
                >
                  {busy ? (
                    <LoaderCircle size={16} className="spin" />
                  ) : (
                    <BookOpen size={16} />
                  )}{" "}
                  Carregar no leitor
                  {selected.size ? " (" + selected.size + ")" : ""}
                </button>
                <p className="sim-note">
                  Os livros são copiados sem alteração para a pasta{" "}
                  <strong>books</strong>. Depois, abra essa pasta no menu
                  Arquivos do leitor.
                </p>
              </>
            ) : (
              <>
                <div className="sim-breadcrumb">
                  <button onClick={() => setDirectory("")} disabled={!ready}>
                    Cartão
                  </button>
                  {directory
                    .split("/")
                    .filter(Boolean)
                    .map((part, i, parts) => (
                      <span key={i}>
                        <ChevronRight size={12} />
                        <button
                          onClick={() =>
                            setDirectory(parts.slice(0, i + 1).join("/"))
                          }
                        >
                          {part}
                        </button>
                      </span>
                    ))}
                </div>
                <div className="sim-files">
                  {ready && directory && (
                    <button
                      className="sim-directory"
                      onClick={() =>
                        setDirectory(
                          directory.split("/").slice(0, -1).join("/"),
                        )
                      }
                    >
                      <ArrowLeft size={16} /> Voltar uma pasta
                    </button>
                  )}
                  {entries.map((f) => (
                    <div key={f.path}>
                      {f.directory ? (
                        <button
                          className="sim-directory"
                          onClick={() => setDirectory(f.path)}
                        >
                          <Folder size={17} />
                          <span>{f.name}</span>
                          <ChevronRight size={13} />
                        </button>
                      ) : (
                        <>
                          <FileText size={16} />
                          <span>
                            <strong>{f.name}</strong>
                            <small>{formatBytes(f.bytes)}</small>
                          </span>
                          <button
                            aria-label={"Baixar " + f.name}
                            onClick={() =>
                              saveFile(engine.current!.read(f.path), f.name)
                            }
                          >
                            <Download size={15} />
                          </button>
                          <button
                            aria-label={"Remover " + f.name}
                            onClick={() =>
                              void action(async () => {
                                await engine.current!.remove(f.path);
                                setMessage(
                                  "Arquivo removido só do cartão virtual.",
                                );
                              })
                            }
                          >
                            <Trash2 size={14} />
                          </button>
                        </>
                      )}
                    </div>
                  ))}
                  {!ready && <p>Ligue o leitor para abrir o cartão.</p>}
                  {ready && !entries.length && <p>Esta pasta está vazia.</p>}
                </div>
                <div className="sim-folder-create">
                  <input
                    aria-label="Nome da nova pasta"
                    placeholder="Nova pasta"
                    value={newFolder}
                    onChange={(e) => setNewFolder(e.target.value)}
                  />
                  <button
                    disabled={!ready || !newFolder.trim() || busy}
                    aria-label="Criar pasta no cartão virtual"
                    onClick={() =>
                      void action(async () => {
                        await engine.current!.mkdir(
                          (directory ? directory + "/" : "") + newFolder.trim(),
                        );
                        setNewFolder("");
                      })
                    }
                  >
                    <FolderPlus size={17} />
                  </button>
                </div>
              </>
            )}
            <div className="sim-import-actions">
              <button
                disabled={!ready || busy}
                onClick={() => fileInput.current?.click()}
              >
                <Upload size={15} /> Importar arquivo
              </button>
              <button
                disabled={!ready || busy}
                onClick={() => void exportCard()}
              >
                <Download size={15} /> Exportar cartão
              </button>
            </div>
            <input
              ref={fileInput}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                void importFiles(Array.from(e.target.files || []));
                e.target.value = "";
              }}
            />
            <details className="sim-backup">
              <summary>Restaurar um cartão exportado</summary>
              <p>
                Importa livros e configurações do ZIP no cartão desta versão. Os
                arquivos com o mesmo nome serão substituídos apenas no
                simulador. Reinicie depois de restaurar.
              </p>
              <button
                disabled={!ready || busy}
                onClick={() => backupInput.current?.click()}
              >
                Escolher backup ZIP
              </button>
              <input
                ref={backupInput}
                type="file"
                accept=".zip"
                hidden
                onChange={(e) => {
                  if (e.target.files?.[0]) void restoreCard(e.target.files[0]);
                  e.target.value = "";
                }}
              />
            </details>
            {cardError && (
              <p role="alert" className="sim-error">
                {cardError}
              </p>
            )}
            <div className="sim-card-caption">
              <span className={ready ? "saved" : ""} />
              {ready
                ? "Cartão e leitura guardados neste navegador."
                : "Um cartão separado para cada versão do firmware."}
            </div>
          </section>
        </aside>
      </div>
      <section className="sim-explain">
        <div>
          <h2>O mesmo código. Um espaço para praticar.</h2>
          <p>
            Você pode explorar o firmware, carregar livros, trocar fontes e
            retomar a leitura depois de fechar esta página. O cartão virtual
            pertence a este navegador; exporte uma cópia para levar a outro
            aparelho.
          </p>
        </div>
        <div>
          <h3>PDF e sincronismo</h3>
          <p>
            Para PDFs,{" "}
            <a href="/?dispositivo=xteink&area=pdf">prepare um XTC</a> e importe
            o arquivo aqui. A leitura do simulador fica separada dos seus status
            reais; KOSync só é usado se você configurá-lo no firmware. Serviços
            externos dependem das permissões do navegador.
          </p>
        </div>
      </section>
      <footer className="sim-footer">
        <span>
          Integração Minha biblioteca · simulador comunitário não oficial
        </span>
        <a href="/simulator-assets/LICENSE-simulator.txt" target="_blank">
          Licença do simulador
        </a>
        <a
          href={"/simulator-assets/" + build.id + "/LICENSE-firmware.txt"}
          target="_blank"
        >
          Licença {build.name}
        </a>
        <a href="/simulator-assets/CREDITS.md" target="_blank">
          Créditos
        </a>
        <a
          href="https://github.com/PewPewzxc/reader-simulator"
          target="_blank"
          rel="noreferrer"
        >
          Código e fontes
        </a>
      </footer>
    </main>
  );
}
const Escape = "Escape";
