import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  X,
  Headphones,
  Download,
  Play,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Focus,
  Volume2,
  Settings2,
  LoaderCircle,
} from "lucide-react";
import type { Book } from "./types";
import { usePublicAccess } from "./PublicAccess";
import {libraryFetch} from './library-fetch';
import type {
  SharedProgress,
  NarrationFocus,
  TextPosition,
} from "./reader/locator";
import type { ReaderPosition } from "./reader/types";
import {
  narrationCue,
  narrationTime,
  type TimedWord,
} from "../shared/narration.mjs";
import "./audio.css";
const EpubReader = lazy(() => import("./reader/EpubReader"));
type Sample = {
  id: string;
  model: string;
  voice: string;
  url: string;
  duration: number;
  approved: boolean;
  qualityStatus: string;
};
type Segment = {
  index: number;
  spineIndex: number;
  charStart: number;
  charEnd: number;
  globalStart: number;
  globalEnd: number;
  chapter: string;
  text: string;
  ready: boolean;
  duration?: number;
  words?: TimedWord[];
  alignmentVersion?: number;
};
type AudioBook = {
  fileKey: string;
  totalCharacters: number;
  segments: Segment[];
  progress: SharedProgress | null;
  job: { status: string; action?: string; error?: string } | null;
};
async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const r = await libraryFetch(url, init);
  const d = await r.json();
  if (!r.ok) throw Error(d.error || "Não foi possível acessar o áudio.");
  return d;
}
function initialVoice() {
  try {
    return localStorage.getItem("biblioteca.voz.v1") === "qwen-narrativa"
      ? "qwen-narrativa"
      : "kokoro-dora";
  } catch {
    return "kokoro-dora";
  }
}
function VoiceStudio({
  samples,
  voice,
  onVoice,
  onReview,
}: {
  samples: Sample[];
  voice: string;
  onVoice: (id: string) => void;
  onReview: (id: string, approved: boolean) => void;
}) {
  const {canSave:canWrite}=usePublicAccess();
  const card = (sample: Sample) => (
    <article key={sample.id} className={voice === sample.id ? "chosen" : ""}>
      <label>
        <input
          type="radio"
          name="voice"
          checked={voice === sample.id}
          onChange={() => onVoice(sample.id)}
        />
        <strong>
          {sample.id === "kokoro-dora"
            ? "Dora · Kokoro"
            : "Qwen3 · experimental"}
        </strong>
      </label>
      <p>
        {sample.id === "kokoro-dora"
          ? "Sua voz preferida para acompanhar os livros em português brasileiro."
          : "Sotaque ainda em avaliação. Esta prévia não é a voz padrão."}
      </p>
      <audio
        controls
        preload="metadata"
        src={sample.url}
        aria-label={"Amostra " + sample.id}
      />
      <small>
        {Math.round(sample.duration)} s ·{" "}
        {sample.id === "kokoro-dora"
          ? "Português brasileiro"
          : "Português · sotaque em revisão"}{" "}
        · Voz sintética
      </small>
      <div className="voice-review">
        <button
          onClick={() => onReview(sample.id, true)}
          disabled={!canWrite || sample.approved}
        >
          {sample.approved ? (
            <>
              <CheckCircle2 size={15} />
              Voz aprovada
            </>
          ) : (
            "Aprovar esta voz"
          )}
        </button>
        <button disabled={!canWrite} onClick={() => onReview(sample.id, false)}>
          Ainda não serve
        </button>
      </div>
    </article>
  );
  return (
    <section className="voice-studio">
      <h2>A voz da sua leitura.</h2>
      <p>
        A Kokoro está em primeiro plano. Você pode comparar as prévias e mudar a
        voz; os áudios já gerados permanecem salvos.
      </p>
      <div className="voice-samples">
        {samples.filter((s) => s.id === "kokoro-dora").map(card)}
        <details className="other-voices">
          <summary>Outras vozes em avaliação</summary>
          {samples.filter((s) => s.id !== "kokoro-dora").map(card)}
        </details>
      </div>
      {!samples.length && <p>Carregando as prévias de voz…</p>}
    </section>
  );
}
export function AudioPlayer({
  book,
  fileIndex = 0,
  onClose,
  onRead,
}: {
  book?: Book;
  fileIndex?: number;
  onClose: () => void;
  onRead?: () => void;
}) {
  const {canSave:canWrite}=usePublicAccess();
  const [samples, setSamples] = useState<Sample[]>([]),
    [voice, setVoice] = useState(initialVoice),
    [data, setData] = useState<AudioBook | null>(null),
    [index, setIndex] = useState(0);
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [playing, setPlaying] = useState(false),
    [rate, setRate] = useState(1),
    [elapsed, setElapsed] = useState(0),
    [seekMessage, setSeekMessage] = useState("");
  const [follow, setFollow] = useState(true),
    [focus, setFocus] = useState<NarrationFocus | null>(null),
    [studioOpen, setStudioOpen] = useState(false),
    [readerReady, setReaderReady] = useState(false);
  const audio = useRef<HTMLAudioElement>(null),
    root = useRef<HTMLDivElement>(null),
    lastSave = useRef(0),
    initialized = useRef(false),
    autoPlay = useRef(false),
    resumeFraction = useRef<number | null>(null),
    hasListened = useRef(false),
    pendingSeek = useRef<(TextPosition & { index: number }) | null>(null);
  const lastPosition = useRef<{
      spineIndex: number;
      charOffset: number;
      percentage: number;
    } | null>(null),
    viewPosition = useRef<ReaderPosition | null>(null),
    sequence = useRef(0),
    saveQueue = useRef(Promise.resolve()),
    alignRequested = useRef(new Set<string>());
  const endpoint = book
    ? "/api/audio/books/" + book.id + "?index=" + fileIndex + "&voice=" + voice
    : "";
  const load = useCallback(async () => {
    const current = ++sequence.current;
    try {
      const [voices, value] = await Promise.all([
        request<{ samples: Sample[] }>("/api/audio/samples"),
        endpoint ? request<AudioBook>(endpoint) : Promise.resolve(null),
      ]);
      if (current !== sequence.current) return;
      setSamples(voices.samples);
      setData(value);
      if (value && !initialized.current) {
        const p = value.progress;
        const found = p?.locator
          ? value.segments.find(
              (s) =>
                s.spineIndex === p.locator!.spineIndex &&
                s.charEnd > p.locator!.charOffset,
            )
          : p
            ? value.segments.find(
                (s) => s.globalEnd / value.totalCharacters >= p.percentage,
              )
            : null;
        setIndex(found?.index || 0);
        if (found && p?.locator)
          resumeFraction.current = Math.max(
            0,
            Math.min(
              1,
              (p.locator.charOffset - found.charStart) /
                (found.charEnd - found.charStart),
            ),
          );
        else if (found && p)
          resumeFraction.current = Math.max(
            0,
            Math.min(
              1,
              (p.percentage * value.totalCharacters - found.globalStart) /
                (found.globalEnd - found.globalStart),
            ),
          );
        initialized.current = true;
      }
    } catch (e) {
      if (current === sequence.current) setError((e as Error).message);
    }
  }, [endpoint]);
  useEffect(() => {
    initialized.current = false;
    setData(null);
    void load();
    return () => {
      sequence.current++;
    };
  }, [load]);
  useEffect(() => {
    const old = document.activeElement as HTMLElement;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    root.current?.focus();
    return () => {
      document.body.style.overflow = overflow;
      old?.focus();
    };
  }, []);
  useEffect(() => {
    if (!data?.job || !["queued", "running"].includes(data.job.status)) return;
    const timer = setInterval(() => void load(), 2000);
    return () => clearInterval(timer);
  }, [data?.job?.status, load]);
  const segment = data?.segments[index],
    approved = samples.find((s) => s.id === voice)?.approved === true;
  const stream =
    segment?.ready && data
      ? "/api/audio/stream/" + data.fileKey + "/" + voice + "/" + index + ".m4a"
      : undefined;
  const clock = useRef({ segment, data });
  clock.current = { segment, data };
  const updateClock = useCallback(() => {
    const { segment, data } = clock.current;
    const a = audio.current;
    if (!segment || !data) return;
    const cue = narrationCue(segment, a?.currentTime || 0);
    const next = {
      spineIndex: segment.spineIndex,
      start: cue.start,
      end: cue.end,
      segmentStart: segment.charStart,
      segmentText: segment.text,
      timed: cue.timed,
    };
    setFocus((previous) =>
      previous?.spineIndex === next.spineIndex &&
      previous.start === next.start &&
      previous.end === next.end
        ? previous
        : next,
    );
    setElapsed(Math.floor(a?.currentTime || 0));
    if (a && hasListened.current && a.duration) {
      const fraction = Math.max(0, Math.min(1, a.currentTime / a.duration));
      const offset = cue.timed
        ? cue.start
        : Math.round(
            segment.charStart +
              (segment.charEnd - segment.charStart) * fraction,
          );
      lastPosition.current = {
        spineIndex: segment.spineIndex,
        charOffset: offset,
        percentage:
          (segment.globalStart + (offset - segment.charStart)) /
          data.totalCharacters,
      };
    }
  }, []);
  useEffect(() => {
    updateClock();
  }, [index, segment?.words, segment?.charStart, updateClock]);
  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    const tick = () => {
      updateClock();
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, updateClock]);
  const save = useCallback(() => {
    if (!canWrite || !book || !lastPosition.current || !hasListened.current)
      return saveQueue.current;
    const value = { ...lastPosition.current, medium: "audio" };
    lastSave.current = Date.now();
    const task = saveQueue.current
      .catch(() => {})
      .then(() =>
        request("/api/sync/books/" + book.id + "?index=" + fileIndex, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(value),
        }),
      )
      .then(() => {});
    saveQueue.current = task;
    return task;
  }, [book?.id, fileIndex, canWrite]);
  const checkpoint = () => {
    void save().catch((e) => setError((e as Error).message));
  };
  const prepare = async (start = index, action?: "align") => {
    if (!canWrite || !endpoint) return;
    setBusy(true);
    setError("");
    try {
      await request(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ start, action }),
      });
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    if (
      !canWrite || !data ||
      !segment?.ready ||
      segment.alignmentVersion === 1 ||
      data.job?.status === "running" ||
      data.job?.status === "queued"
    )
      return;
    const key = data.fileKey + voice + index;
    if (alignRequested.current.has(key)) return;
    alignRequested.current.add(key);
    void prepare(index, "align");
  }, [
    data?.fileKey,
    segment?.ready,
    segment?.alignmentVersion,
    data?.job?.status,
    index,
    voice,
    canWrite,
  ]);
  const changeVoice = (id: string) => {
    audio.current?.pause();
    checkpoint();
    pendingSeek.current = null;
    autoPlay.current = false;
    setSeekMessage("");
    setVoice(id);
    try {
      localStorage.setItem("biblioteca.voz.v1", id);
    } catch {}
    setFocus(null);
  };
  const review = async (id: string, approved: boolean) => {
    if(!canWrite)return;
    try {
      await request("/api/audio/voices/" + id, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ approved }),
      });
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const close = async () => {
    audio.current?.pause();
    try {
      await save();
      onClose();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const browse = useCallback(() => setFollow(false), []);
  const capturePosition = useCallback((p: ReaderPosition) => {
    viewPosition.current = p;
    setReaderReady(true);
  }, []);
  const jump = (next: number) => {
    if (!data || next < 0 || next >= data.segments.length) return;
    checkpoint();
    pendingSeek.current = null;
    setSeekMessage("");
    audio.current?.pause();
    resumeFraction.current = null;
    autoPlay.current = playing;
    setIndex(next);
    setFollow(true);
    setElapsed(0);
    if (!data.segments[next].ready && approved) void prepare(next);
  };
  const commitTextSeek = (
    a: HTMLAudioElement,
    next: Segment,
    target: TextPosition,
  ) => {
    const timing = narrationTime(next, target.charOffset);
    a.currentTime = Math.max(
      0,
      Math.min(timing.time, Math.max(0, a.duration - 0.02)),
    );
    pendingSeek.current = null;
    updateClock();
    setSeekMessage(
      timing.timed
        ? "Áudio posicionado no texto selecionado."
        : "Áudio no início deste trecho, ainda sem marcação por palavra.",
    );
    checkpoint();
  };
  const seekToText = (target: TextPosition, forcePlay?: boolean) => {
    if (!data) return;
    const next =
      data.segments.find(
        (s) =>
          s.spineIndex === target.spineIndex &&
          s.charStart <= target.charOffset &&
          s.charEnd > target.charOffset,
      ) ||
      data.segments.find(
        (s) =>
          s.spineIndex === target.spineIndex && s.charEnd > target.charOffset,
      );
    if (!next) {
      setSeekMessage("Este ponto não tem texto disponível para narração.");
      return;
    }
    if (!next.ready && !approved) {
      setError("Aprove uma voz nas configurações para preparar este trecho.");
      return;
    }
    const shouldPlay =
      forcePlay ??
      Boolean((audio.current && !audio.current.paused) || autoPlay.current);
    checkpoint();
    pendingSeek.current = { ...target, index: next.index };
    resumeFraction.current = null;
    autoPlay.current = shouldPlay;
    setFollow(true);
    setError("");
    if (next.index !== index) audio.current?.pause();
    hasListened.current = true;
    lastPosition.current = {
      spineIndex: next.spineIndex,
      charOffset: target.charOffset,
      percentage:
        (next.globalStart + Math.max(0, target.charOffset - next.charStart)) /
        data.totalCharacters,
    };
    setIndex(next.index);
    if (
      next.index === index &&
      next.ready &&
      audio.current &&
      audio.current.readyState >= 1
    ) {
      commitTextSeek(audio.current, next, target);
      autoPlay.current = false;
      if (shouldPlay)
        void audio.current
          .play()
          .catch(() =>
            setError("Ponto selecionado. Toque em reproduzir para continuar."),
          );
    } else {
      setSeekMessage(
        next.ready
          ? "Posicionando o áudio no texto selecionado…"
          : "Preparando o áudio do texto selecionado…",
      );
      checkpoint();
      if (!next.ready) void prepare(next.index);
    }
  };
  useEffect(() => {
    if (
      pendingSeek.current?.index === index &&
      segment &&
      !segment.ready &&
      approved &&
      !busy &&
      data?.job?.status === "ready"
    )
      void prepare(index);
  }, [index, segment?.ready, approved, busy, data?.job?.status,canWrite]);
  const startAtPage = () => {
    const p = viewPosition.current;
    if (p?.spineIndex != null)
      seekToText(
        { spineIndex: p.spineIndex, charOffset: p.charOffset || 0 },
        true,
      );
  };
  useEffect(() => {
    if (audio.current) audio.current.playbackRate = rate;
  }, [rate, stream]);
  const narration = useMemo(() => ({ focus, follow }), [focus, follow]);
  const studio = (
    <VoiceStudio
      samples={samples}
      voice={voice}
      onVoice={changeVoice}
      onReview={(id, value) => void review(id, value)}
    />
  );
  if (!book)
    return (
      <div
        className="audio-overlay"
        role="dialog"
        aria-modal="true"
        aria-label="Estúdio de audiobooks"
        tabIndex={-1}
        ref={root}
        onKeyDown={(e) => {
          if (e.key === "Escape") void close();
          if (e.key === "Tab" && root.current) {
            const items = [
              ...root.current.querySelectorAll<HTMLElement>(
                "button:not([disabled]),input:not([disabled]),audio[controls],summary,a[href]",
              ),
            ].filter((el) => el.getClientRects().length);
            const first = items[0],
              last = items.at(-1);
            if (e.shiftKey && document.activeElement === first) {
              e.preventDefault();
              last?.focus();
            } else if (!e.shiftKey && document.activeElement === last) {
              e.preventDefault();
              first?.focus();
            }
          }
        }}
      >
        <div className="audio-panel">
          <button
            className="audio-close icon-button"
            aria-label="Fechar áudio"
            onClick={() => void close()}
          >
            <X size={23} />
          </button>
          <header className="audio-heading">
            <Headphones size={29} />
            <div>
              <h1>Vozes para sua biblioteca.</h1>
              <p>Uma boa história precisa de uma boa narração.</p>
            </div>
          </header>
          {error && (
            <p className="audio-error" role="alert">
              {error}
            </p>
          )}
          {studio}
        </div>
      </div>
    );
  const running =
    data?.job?.status === "running" || data?.job?.status === "queued";
  const dock = (
    <section
      className="narration-dock audio-book"
      aria-label="Controles da narração"
    >
      <div className="narration-dock-top">
        <div className="narration-voice">
          <Volume2 size={17} />
          <strong>
            {voice === "kokoro-dora" ? "Kokoro · Dora" : "Qwen3 · experimental"}
          </strong>
          <span>{playing ? "Narrando" : "Pronto para ouvir"}</span>
        </div>
        <div className="narration-mode">
          <button
            aria-label="Acompanhar texto"
            aria-pressed={follow}
            onClick={() => setFollow((value) => !value)}
          >
            <Focus size={16} />
            {follow ? "Acompanhando o texto" : "Texto livre"}
          </button>
          <button
            aria-label="Configurar voz"
            aria-expanded={studioOpen}
            onClick={() => {
              audio.current?.pause();
              setStudioOpen((value) => !value);
            }}
          >
            <Settings2 size={16} />
            <span>Voz</span>
          </button>
        </div>
      </div>
      {error && (
        <p className="audio-error" role="alert">
          {error}
          <button onClick={() => void load()}>Tentar novamente</button>
        </p>
      )}
      <div className="narration-playback">
        <button
          className="narration-step"
          aria-label="Trecho anterior"
          disabled={index === 0}
          onClick={() => jump(index - 1)}
        >
          <ChevronLeft size={21} />
        </button>
        <audio
          key={stream}
          ref={audio}
          controls
          preload="metadata"
          src={stream}
          aria-label="Reprodução do audiobook"
          onPlay={() => {
            hasListened.current = true;
            setPlaying(true);
          }}
          onPause={() => {
            setPlaying(false);
            if (pendingSeek.current && pendingSeek.current.index !== index)
              return;
            updateClock();
            checkpoint();
          }}
          onLoadedMetadata={() => {
            const a = audio.current;
            if (!a) return;
            a.playbackRate = rate;
            if (pendingSeek.current?.index === index && segment)
              commitTextSeek(a, segment, pendingSeek.current);
            else if (resumeFraction.current != null) {
              a.currentTime = a.duration * resumeFraction.current;
              resumeFraction.current = null;
            }
            updateClock();
            if (autoPlay.current) {
              autoPlay.current = false;
              void a
                .play()
                .catch(() =>
                  setError(
                    "Trecho pronto. Toque em reproduzir para continuar.",
                  ),
                );
            }
          }}
          onTimeUpdate={() => {
            if (pendingSeek.current && pendingSeek.current.index !== index)
              return;
            updateClock();
            if (Date.now() - lastSave.current > 5000) checkpoint();
          }}
          onSeeked={() => {
            if (!pendingSeek.current || pendingSeek.current.index === index)
              updateClock();
          }}
          onEnded={() => {
            checkpoint();
            if (data && index < data.segments.length - 1) {
              autoPlay.current = true;
              pendingSeek.current = null;
              setSeekMessage("");
              setIndex(index + 1);
              setElapsed(0);
              resumeFraction.current = null;
              if (!data.segments[index + 1].ready && approved)
                void prepare(index + 1);
            }
          }}
        />
        <button
          className="narration-step"
          aria-label="Próximo trecho"
          disabled={!data || index === data.segments.length - 1}
          onClick={() => jump(index + 1)}
        >
          <ChevronRight size={21} />
        </button>
        <label className="narration-speed">
          <span className="sr-only">Velocidade da narração</span>
          <select
            aria-label="Velocidade da narração"
            value={rate}
            onChange={(e) => setRate(Number(e.target.value))}
          >
            {[0.8, 1, 1.1, 1.25, 1.5, 1.75, 2].map((value) => (
              <option key={value} value={value}>
                {value}×
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="narration-meta">
        <label>
          <span className="sr-only">Escolher trecho do audiobook</span>
          <select
            aria-label="Escolher trecho do audiobook"
            value={index}
            onChange={(e) => jump(Number(e.target.value))}
          >
            {data?.segments.map((s) => (
              <option key={s.index} value={s.index}>
                {s.index + 1}. {s.chapter} · {s.ready ? "Pronto" : "A gerar"}
              </option>
            ))}
          </select>
        </label>
        <span>
          {focus?.timed ? "Destaque por palavra" : "Destaque por trecho"} ·{" "}
          {elapsed} s
        </span>
        <button disabled={!readerReady || !approved} onClick={startAtPage}>
          Ouvir desta página
        </button>
        {onRead && (
          <button
            onClick={() => {
              audio.current?.pause();
              void save()
                .then(onRead)
                .catch((e) => setError(e.message));
            }}
          >
            Continuar no texto
          </button>
        )}
        {stream && (
          <a href={stream} download aria-label="Salvar este áudio">
            <Download size={15} />
          </a>
        )}
      </div>
      <p className="narration-text-seek-help" role="status">
        {seekMessage || "Clique ou toque no texto para mudar o ponto do áudio."}
      </p>
      {!segment?.ready && (
        <div className="narration-buffer">
          {running ? (
            <>
              <LoaderCircle className="spin" size={16} />
              Preparando os próximos trechos…
            </>
          ) : (
            <>
              <span>
                {!canWrite ? <>Este trecho ainda não foi preparado. <a href="/admin">Entre na administração</a> para gerar novos áudios.</> : approved
                  ? "O texto já está aberto. Prepare o áudio para começar."
                  : "Escolha uma voz aprovada para preparar o áudio."}
              </span>
              <button
                disabled={!canWrite || busy || !approved || !data}
                onClick={() => void prepare()}
              >
                <Play size={15} />
                Preparar áudio
              </button>
            </>
          )}
        </div>
      )}
      {data?.job?.status === "error" && (
        <p className="audio-error" role="alert">
          {data.job.error}
          <button disabled={!canWrite} onClick={() => void prepare()}>Tentar novamente</button>
        </p>
      )}
      {studioOpen && (
        <div className="narration-studio">
          {studio}
          <button className="button" onClick={() => setStudioOpen(false)}>
            Voltar ao livro
          </button>
        </div>
      )}
    </section>
  );
  return (
    <div
      className="narration-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={"Audiobook de " + book.title}
      tabIndex={-1}
      ref={root}
      onKeyDownCapture={(e) => {
        if (e.key === "Escape" && studioOpen) {
          e.preventDefault();
          e.stopPropagation();
          setStudioOpen(false);
        }
      }}
    >
      <Suspense
        fallback={
          <div className="reader-opening" role="status">
            Abrindo o livro com narração…
          </div>
        }
      >
        <EpubReader
          book={book}
          fileIndex={fileIndex}
          onClose={() => void close()}
          embedded
          narration={narration}
          footerAddon={dock}
          onBrowse={browse}
          onPosition={capturePosition}
          onTextSeek={seekToText}
        />
      </Suspense>
    </div>
  );
}
