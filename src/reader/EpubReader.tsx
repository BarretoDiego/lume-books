import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import ePub, {
  type Book as EpubBook,
  type Contents,
  type Location,
  type NavItem,
  type Rendition,
} from "epubjs";
import type Section from "epubjs/types/section";
import {
  ArrowLeft,
  Bookmark,
  BookmarkCheck,
  ChevronLeft,
  ChevronRight,
  List,
  Search,
  Settings2,
  X,
  Maximize,
  Minimize,
  Highlighter,
  Trash2,
  Check,
  Save,
  LoaderCircle,
  AlertCircle,
  Focus,
  RefreshCw,
  PanelRightClose,
} from "lucide-react";
import type { Book } from "../types";
import {
  THEME_COLORS,
  HIGHLIGHT_COLORS,
  type ReaderAnnotation,
  type ReaderPosition,
  type TocEntry,
} from "./types";
import { useReaderData, readerRequest } from "./useReaderData";
import {useDeviceState} from '../device-state';
import {
  applyContentStyle,
  applyDocumentStyle,
  contentsOf,
  sanitizeDocument,
} from "./content";
import ReaderSettingsPanel from "./ReaderSettingsPanel";
import { readingText } from "../../shared/text-locator.mjs";
import {
  sharedTarget,
  narrationCfi,
  type NarrationFocus,
  type TextPosition,
  type SharedProgress,
} from "./locator";
import { installTextSeek } from "./textSeek";
import { resolveBookLink } from "./links";
import "./reader.css";

type Panel = "toc" | "search" | "marks" | "settings" | null;
type Selection = { cfi: string; text: string };
type SearchResult = { cfi: string; excerpt: string; chapter: string };
const flatten = (items: NavItem[], level = 0): TocEntry[] =>
  items.flatMap((item) => [
    { id: item.id, href: item.href, label: item.label.trim(), level },
    ...flatten(item.subitems || [], level + 1),
  ]);

export default function EpubReader({
  book,
  fileIndex,
  onClose,
  embedded = false,
  narration,
  footerAddon,
  onBrowse,
  onPosition,
  onTextSeek,
}: {
  book: Book;
  fileIndex: number;
  onClose: () => void;
  embedded?: boolean;
  narration?: { focus: NarrationFocus | null; follow: boolean };
  footerAddon?: ReactNode;
  onBrowse?: () => void;
  onPosition?: (position: ReaderPosition) => void;
  onTextSeek?: (position: TextPosition) => void;
}) {
  const data = useReaderData(book.id, fileIndex);
  const partCount = Number(book.files[fileIndex]?.quality?.totalParts || 1);
  const part = Number(book.files[fileIndex]?.quality?.part || 1);
  const device=useDeviceState();
  useEffect(()=>{const previous=document.title;document.title=book.title+(partCount > 1 ? ` · Parte ${part}/${partCount}` : '')+' · Minha biblioteca';return()=>{document.title=previous;};},[book.title,part,partCount]);
  const { settings, reading } = data;
  const [panel, setPanel] = useState<Panel>(null);
  const [loading, setLoading] = useState(true);
  const [engineReady, setEngineReady] = useState(false);
  const [narrationLayout, setNarrationLayout] = useState(0);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [toc, setToc] = useState<TocEntry[]>([]);
  const [chapter, setChapter] = useState("");
  const [percentage, setPercentage] = useState(0);
  const [indexed, setIndexed] = useState(false);
  const [pageLabel, setPageLabel] = useState("");
  const [atStart, setAtStart] = useState(false);
  const [atEnd, setAtEnd] = useState(false);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [selectionColor, setSelectionColor] =
    useState<ReaderAnnotation["color"]>("yellow");
  const [draftNote, setDraftNote] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchDone, setSearchDone] = useState(false);
  const [focusMode, setFocusMode] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const paper = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const epub = useRef<EpubBook | null>(null);
  const rendition = useRef<Rendition | null>(null);
  const latest = useRef({ settings, reading, data });
  latest.current = { settings, reading, data };
  const shareNext = useRef(false);
  const narrationRef = useRef(narration);
  narrationRef.current = narration;
  const onPositionRef = useRef(onPosition);
  onPositionRef.current = onPosition;
  const onTextSeekRef = useRef(onTextSeek);
  onTextSeekRef.current = onTextSeek;
  const temporaryUnderline = useRef<string | null>(null);
  const captureSequence = useRef(0);
  const position = useRef<ReaderPosition | null>(null);
  const tocRef = useRef<TocEntry[]>([]);
  const busy = useRef(false);
  const restyling = useRef(false);
  const navigation = useRef<Promise<void>>(Promise.resolve());
  const recordLocation = useRef<(location: Location) => Promise<void> | void>(
    () => {},
  );
  const applied = useRef(new Map<string, ReaderAnnotation>());
  const searchSequence = useRef(0);
  const keyHandler = useRef<(event: KeyboardEvent) => void>(() => {});
  const colors =
    settings.theme === "custom"
      ? {
          background: settings.customBackground,
          text: settings.customText,
          surround: settings.customBackground,
        }
      : THEME_COLORS[settings.theme];
  const colorRef = useRef(colors);
  colorRef.current = colors;
  const currentBookmark = reading.annotations.find((entry) => {
    if (entry.type !== "bookmark") return false;
    if (entry.cfi === reading.position?.cfi) return true;
    const current = rendition.current?.location;
    if (!current?.start?.cfi || !current.end?.cfi) return false;
    try {
      const compare = rendition.current!.epubcfi.compare.bind(
        rendition.current!.epubcfi,
      );
      return (
        compare(entry.cfi, current.start.cfi) >= 0 &&
        compare(entry.cfi, current.end.cfi) <= 0
      );
    } catch {
      return false;
    }
  });
  const marks = [...reading.annotations].reverse();
  const file = book.files[fileIndex];

  useEffect(() => {
    const previous = document.activeElement as HTMLElement;
    const overflow = document.body.style.overflow;
    if (!embedded) {
      document.body.style.overflow = "hidden";
      closeButton.current?.focus();
    }
    const keydown = (event: KeyboardEvent) => keyHandler.current(event);
    const full = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("keydown", keydown);
    document.addEventListener("fullscreenchange", full);
    return () => {
      if (!embedded) document.body.style.overflow = overflow;
      document.removeEventListener("keydown", keydown);
      document.removeEventListener("fullscreenchange", full);
      if (!embedded) previous?.focus();
    };
  }, []);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 4000);
    return () => clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    if (!data.ready || !viewport.current) return;
    let disposed = false;
    const interactions: Array<() => void> = [];
    let observer: ResizeObserver | undefined;
    let instance: EpubBook | undefined;
    let background: Promise<unknown> = Promise.resolve();
    let retiring = false;
    const retire = (book: EpubBook) => {
      if (retiring) return;
      retiring = true;
      void Promise.allSettled([book.ready, background, navigation.current])
        .then(
          () =>
            new Promise<void>((resolve) =>
              requestAnimationFrame(() => resolve()),
            ),
        )
        .then(() => book.destroy())
        .catch(() => {});
    };
    const controller = new AbortController();
    setLoading(true);
    setError("");
    const boot = async () => {
      const response = await fetch(`/api/files/${book.id}?index=${fileIndex}`, {
        signal: controller.signal,
      });
      if (!response.ok)
        throw new Error("O EPUB não está mais disponível na biblioteca.");
      const buffer = await response.arrayBuffer();
      if (disposed) return;
      instance = ePub();
      epub.current = instance;
      const load = instance.load.bind(instance);
      instance.load = async (path: string) => {
        const result = await load(path);
        const doc = result as Document;
        if (
          /\.x?html?(?:[?#]|$)/i.test(path) &&
          typeof doc?.querySelector === "function" &&
          doc.querySelector("parsererror")
        ) {
          const source = await instance!.archive.getText(path);
          return new DOMParser().parseFromString(source, "text/html");
        }
        return result;
      };
      await instance.open(buffer, "binary");
      if (disposed) {
        retire(instance);
        return;
      }
      await instance.ready;
      if (disposed) {
        retire(instance);
        return;
      }
      instance.spine.hooks.content.register((doc: Document) => {
        sanitizeDocument(doc);
        applyDocumentStyle(
          doc,
          latest.current.settings,
          colorRef.current,
          book.language,
        );
      });
      const entries = flatten(instance.navigation.toc);
      const navigationPath =
        (
          instance.packaging as unknown as {
            navPath?: string;
            ncxPath?: string;
          }
        ).navPath ||
        (instance.packaging as unknown as { ncxPath?: string }).ncxPath ||
        "toc.ncx";
      for (const entry of entries) {
        const resolved = new URL(
          entry.href,
          new URL(navigationPath, "https://epub.local/"),
        );
        const candidate =
          decodeURIComponent(resolved.pathname.slice(1)) + resolved.hash;
        if (instance.spine.get(candidate)) entry.href = candidate;
      }
      if (!entries.length)
        instance.spine.each((section: Section) => {
          if (section.linear)
            entries.push({
              id: String(section.index),
              href: section.href,
              label: `Parte ${entries.length + 1}`,
              level: 0,
            });
        });
      tocRef.current = entries;
      setToc(entries);
      const preferences = latest.current.settings;
      const engine = instance.renderTo(viewport.current!, {
        width: viewport.current!.clientWidth,
        height: viewport.current!.clientHeight,
        flow: preferences.flow,
        spread: preferences.columns === "single" ? "none" : "auto",
        minSpreadWidth: preferences.columns === "double" ? 700 : 1100,
        allowScriptedContent: false,
        ignoreClass: "reader-highlight",
        resizeOnOrientationChange: true,
      });
      rendition.current = engine;
      engine.hooks.content.register((contents: Contents) => {
        applyContentStyle(
          contents,
          latest.current.settings,
          colorRef.current,
          book.language,
        );
        if (onTextSeekRef.current) {
          interactions.push(
            installTextSeek(
              contents.document,
              contents.sectionIndex,
              (position) => {
                if (!disposed) {
                  setNotice("");
                  onTextSeekRef.current?.(position);
                }
              },
              onBrowse,
            ),
          );
        }
        contents.document.addEventListener("keydown", (event) =>
          keyHandler.current(event),
        );
        let touch: { x: number; y: number } | null = null;
        contents.document.addEventListener(
          "touchstart",
          (event) => {
            const first = event.touches[0];
            if (first) touch = { x: first.clientX, y: first.clientY };
          },
          { passive: true },
        );
        contents.document.addEventListener(
          "touchend",
          (event) => {
            if (
              !touch ||
              latest.current.settings.flow !== "paginated" ||
              contents.window.getSelection()?.toString()
            )
              return;
            const end = event.changedTouches[0];
            if (
              end &&
              Math.abs(end.clientX - touch.x) > 65 &&
              Math.abs(end.clientY - touch.y) < 60
            ) {
              keyHandler.current(
                new KeyboardEvent("keydown", {
                  key: end.clientX < touch.x ? "ArrowRight" : "ArrowLeft",
                }),
              );
            }
            touch = null;
          },
          { passive: true },
        );
        const sectionHref = instance!.spine.get(contents.sectionIndex)?.href;
        if (sectionHref) {
          contents.document
            .querySelectorAll<HTMLAnchorElement>("a[href]")
            .forEach((link) => {
              const href = link.getAttribute("href") || "";
              if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(href.trim())) return;
              link.addEventListener(
                "click",
                (event) => {
                  event.preventDefault();
                  event.stopImmediatePropagation();
                  const target = resolveBookLink(href, sectionHref);
                  if (target && instance!.spine.get(target))
                    void navigate(target);
                  else setNotice("Este destino não foi encontrado no EPUB.");
                },
                true,
              );
            });
        }
        contents.document
          .querySelectorAll('a[href^="http"],a[href^="mailto:"]')
          .forEach((link) =>
            link.addEventListener(
              "click",
              (event) => {
                event.preventDefault();
                event.stopImmediatePropagation();
                setNotice(
                  "O link externo está disponível no arquivo original.",
                );
              },
              true,
            ),
          );
      });
      engine.on("selected", (cfi: string, contents: Contents) => {
        const text = contents.window.getSelection()?.toString().trim();
        if (text && !disposed) {
          setSelection({ cfi, text: text.slice(0, 4000) });
          setDraftNote("");
          setEditingId(null);
        }
      });
      const relocated = async (location: Location) => {
        const sequence = ++captureSequence.current;
        const share = shareNext.current;
        shareNext.current = false;
        if (disposed || restyling.current || !location.start?.cfi) return;
        const currentSection = instance!.spine.get(location.start.cfi);
        if (currentSection && !currentSection.linear) {
          setChapter(/(?:^|\/)pages\/p\d+\.xhtml$/.test(currentSection.href) ? "Página original · consulta" : "Conteúdo complementar");
          setPageLabel("");
          return;
        }
        const href = location.start.href;
        const entry = [...tocRef.current]
          .reverse()
          .find(
            (item) =>
              item.href.split("#")[0] === href.split("#")[0] ||
              href.endsWith(item.href.split("#")[0]),
          );
        const label = entry?.label || book.title;
        const sectionCount =
          (instance!.spine as unknown as { length: number }).length || 1;
        const sectionIndex =
          instance!.spine.get(location.start.cfi)?.index ??
          location.start.index ??
          0;
        const calculated =
          instance!.locations.length() > 1
            ? instance!.locations.percentageFromCfi(location.start.cfi)
            : sectionIndex / sectionCount;
        const progress = Math.max(
          0,
          Math.min(
            1,
            location.atEnd ? 1 : Number.isFinite(calculated) ? calculated : 0,
          ),
        );
        const value: ReaderPosition = {
          spineIndex: sectionIndex,
          cfi: location.start.cfi,
          href,
          chapter: label,
          percentage: progress,
        };
        position.current = value;
        setChapter(label);
        setPercentage(progress);
        setAtStart(location.atStart);
        setAtEnd(location.atEnd);
        setPageLabel(
          location.start.displayed
            ? `${location.start.displayed.page} / ${location.start.displayed.total} no capítulo`
            : "",
        );
        try {
          const range = await instance!.getRange(value.cfi);
          const doc = range.startContainer.ownerDocument!;
          const pre = range.cloneRange();
          pre.selectNodeContents(doc.body || doc.documentElement);
          pre.setEnd(range.startContainer, range.startOffset);
          value.charOffset = readingText(pre.cloneContents()).length;
        } catch {
          /* CFI still preserves exact local position when a text offset cannot be mapped. */
        }
        if (disposed || sequence !== captureSequence.current) return;
        onPositionRef.current?.(value);
        if (narrationRef.current) setNarrationLayout((value) => value + 1);
        if (!embedded) latest.current.data.savePosition(value, share);
      };
      recordLocation.current = relocated;
      engine.on("relocated", relocated);
      engine.on("displayError", () => {
        if (!disposed)
          setError(
            "Este capítulo não pôde ser exibido. Tente outra entrada do sumário ou uma edição diferente do EPUB.",
          );
      });
      position.current = latest.current.reading.position;
      let initialCfi = position.current?.cfi;
      const shared = latest.current.data.shared;
      const localTime =
        Date.parse(latest.current.reading.updatedAt || "") / 1000 || 0;
      if (
        shared &&
        shared.device_id !== "biblioteca-web" &&
        shared.timestamp > localTime
      ) {
        const target = await sharedTarget(instance!, shared);
        if (target) initialCfi = target;
        setNotice(
          "Retomando progresso de " +
            shared.device +
            ". " +
            (shared.locator
              ? "Posição de texto e áudio."
              : "Posição aproximada ao capítulo."),
        );
      }
      restyling.current = true;
      try {
        await engine.display(initialCfi);
        await Promise.all(
          contentsOf(engine).map((contents) => contents.document.fonts.ready),
        );
        if (initialCfi) await engine.display(initialCfi);
      } catch {
        await engine.display();
        setNotice(
          "A posição anterior não foi encontrada nesta edição. A leitura começou no início.",
        );
      }
      restyling.current = false;
      void engine.reportLocation();
      if (disposed) return;
      setLoading(false);
      setEngineReady(true);
      observer = new ResizeObserver(() => {
        if (!disposed && viewport.current && viewport.current.clientWidth > 0)
          engine.resize(
            viewport.current.clientWidth,
            viewport.current.clientHeight,
          );
      });
      observer.observe(viewport.current!);
      (instance.locations as unknown as { pause: number }).pause = 5;
      background = instance.locations
        .generate(1600)
        .then(() => {
          if (!disposed) {
            setIndexed(true);
            void engine.reportLocation();
          }
        })
        .catch(() => {
          if (!disposed)
            setNotice("O progresso desta edição será estimado por capítulos.");
        });
    };
    void boot().catch(() => {
      if (!disposed) {
        setLoading(false);
        setError(
          "Não foi possível abrir esta edição de EPUB. Confirme se o arquivo está completo e tente reabrir o leitor.",
        );
      }
    });
    return () => {
      disposed = true;
      for (const cleanup of interactions) cleanup();
      searchSequence.current++;
      controller.abort();
      observer?.disconnect();
      rendition.current = null;
      epub.current = null;
      if (instance) retire(instance);
    };
  }, [data.ready, book.id, fileIndex]);

  useEffect(() => {
    const engine = rendition.current;
    if (!engineReady || !engine || !viewport.current) return;
    const anchor = position.current?.cfi;
    restyling.current = true;
    for (const contents of contentsOf(engine))
      applyContentStyle(contents, settings, colors, book.language);
    if (engine.settings.flow !== settings.flow) engine.flow(settings.flow);
    engine.spread(
      settings.columns === "single" ? "none" : "auto",
      settings.columns === "double" ? 700 : 1100,
    );
    const timer = setTimeout(async () => {
      if (rendition.current === engine && viewport.current) {
        engine.resize(
          viewport.current.clientWidth,
          viewport.current.clientHeight,
        );
        if (anchor) await engine.display(anchor).catch(() => {});
        restyling.current = false;
        void engine.reportLocation();
      }
    }, 100);
    return () => clearTimeout(timer);
  }, [settings, engineReady]);
  useEffect(() => {
    const engine = rendition.current;
    if (!engineReady || !engine) return;
    const highlights = reading.annotations.filter(
      (item) => item.type === "highlight",
    );
    for (const [id, item] of applied.current)
      if (
        !highlights.some(
          (mark) =>
            mark.id === id && JSON.stringify(mark) === JSON.stringify(item),
        )
      ) {
        engine.annotations.remove(item.cfi, "highlight");
        applied.current.delete(id);
      }
    for (const item of highlights)
      if (!applied.current.has(item.id)) {
        try {
          engine.annotations.highlight(
            item.cfi,
            { id: item.id },
            () => {
              setPanel("marks");
              setEditingId(item.id);
              setDraftNote(item.note);
            },
            "reader-highlight",
            {
              fill: HIGHLIGHT_COLORS[item.color],
              "fill-opacity": ".35",
              "mix-blend-mode": "multiply",
            },
          );
          applied.current.set(item.id, item);
        } catch {
          setNotice(
            "Uma marcação não pôde ser localizada nesta edição. Ela permanece disponível no painel de marcações.",
          );
        }
      }
  }, [reading.annotations, engineReady]);

  useEffect(() => {
    const engine = rendition.current,
      instance = epub.current;
    if (!engineReady || !engine || !instance) return;
    let cancelled = false;
    const clear = () => {
      if (temporaryUnderline.current) {
        engine.annotations.remove(temporaryUnderline.current, "underline");
        temporaryUnderline.current = null;
      }
      for (const content of contentsOf(engine)) {
        (
          content.window as unknown as {
            CSS?: { highlights?: Map<string, unknown> };
          }
        ).CSS?.highlights?.delete("biblioteca-narracao");
        content.document.body?.removeAttribute("data-narration-active");
      }
    };
    const focus = narration?.focus;
    if (!focus) {
      clear();
      return;
    }
    const paint = async () => {
      const target = await narrationCfi(instance, focus);
      if (cancelled || !target || rendition.current !== engine) return;
      const location = engine.currentLocation() as unknown as Location;
      const compare = engine.epubcfi.compare.bind(engine.epubcfi);
      const visible =
        location?.start?.cfi &&
        location?.end?.cfi &&
        compare(target.start, location.start.cfi) >= 0 &&
        compare(target.start, location.end.cfi) <= 0;
      if (narrationRef.current?.follow && !visible) {
        await engine.display(target.start);
        if (cancelled || rendition.current !== engine) return;
      }
      clear();
      let painted = false;
      for (const content of contentsOf(engine)) {
        const doc = content.document;
        const view = content.window as unknown as {
          Highlight?: new (...ranges: Range[]) => unknown;
          CSS?: { highlights?: Map<string, unknown> };
        };
        try {
          const range = content.range(target.range);
          if (!range || !range.toString().trim()) continue;
          if (view.Highlight && view.CSS?.highlights) {
            let style = doc.getElementById("narration-paint");
            if (!style) {
              style = doc.createElement("style");
              style.id = "narration-paint";
              doc.head.appendChild(style);
            }
            style.textContent =
              "::highlight(biblioteca-narracao){background-color:" +
              (settings.theme === "night" ? "#74613b" : "#f4dfa2") +
              ";color:inherit;text-decoration:underline;text-decoration-color:#b58a39;text-underline-offset:3px;}";
            view.CSS.highlights.set(
              "biblioteca-narracao",
              new view.Highlight(range),
            );
            painted = true;
          }
          doc.body.setAttribute("data-narration-active", String(focus.start));
        } catch {
          /* The active range can belong to the other page of a spread. */
        }
      }
      if (!painted) {
        engine.annotations.underline(
          target.range,
          { temporary: true },
          undefined,
          "narration-highlight",
          { stroke: "#c49b43", "stroke-width": "3", "stroke-opacity": ".9" },
        );
        temporaryUnderline.current = target.range;
      }
    };
    void paint().catch(() => {});
    return () => {
      cancelled = true;
      clear();
    };
  }, [
    engineReady,
    narrationLayout,
    narration?.focus?.spineIndex,
    narration?.focus?.start,
    narration?.focus?.end,
    narration?.follow,
    settings,
  ]);

  const move = async (direction: number) => {
    const engine = rendition.current;
    if (!engine || busy.current || restyling.current || loading) return;
    busy.current = true;
    setSelection(null);
    setError("");
    try {
      onBrowse?.();
      shareNext.current = true;
      navigation.current = direction > 0 ? engine.next() : engine.prev();
      await navigation.current;
      if (
        !matchMedia("(prefers-reduced-motion: reduce)").matches &&
        settings.effect !== "none" &&
        settings.flow === "paginated"
      ) {
        paper.current?.animate(
          settings.effect === "fade"
            ? [{ opacity: 0.35 }, { opacity: 1 }]
            : [
                {
                  opacity: 0.6,
                  transform: `perspective(1400px) translateX(${direction * 14}px) rotateY(${direction * 1.2}deg)`,
                },
                {
                  opacity: 1,
                  transform: "perspective(1400px) translateX(0) rotateY(0)",
                },
              ],
          {
            duration: settings.effect === "fade" ? 240 : 300,
            easing: "cubic-bezier(.2,.7,.2,1)",
          },
        );
      }
    } catch {
      setError(
        "Não foi possível avançar neste trecho. Tente navegar pelo sumário.",
      );
    } finally {
      busy.current = false;
    }
  };
  const navigate = async (target: string) => {
    onBrowse?.();
    shareNext.current = true;
    setSelection(null);
    setError("");
    try {
      if (rendition.current) {
        navigation.current = rendition.current.display(target);
        await navigation.current;
      }
      if (innerWidth < 900) setPanel(null);
    } catch {
      setError("Não foi possível localizar este trecho no EPUB.");
    }
  };
  const close = async () => {
    const originalNote =
      reading.annotations.find((item) => item.id === editingId)?.note || "";
    if (
      ((selection && draftNote.trim()) ||
        (editingId && draftNote !== originalNote)) &&
      !confirm(
        "Você tem uma anotação não salva. Fechar sem salvar essa anotação?",
      )
    )
      return;
    await navigation.current.catch(() => {});
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
    if (!restyling.current && rendition.current) {
      const location =
        rendition.current.currentLocation() as unknown as Location;
      if (location?.start) await recordLocation.current(location);
    }
    await data.flush();
    if (
      data.hasUnsaved() &&
      !confirm(
        "Não foi possível salvar todas as alterações. Fechar mesmo assim?",
      )
    )
      return;
    if (document.fullscreenElement)
      await document.exitFullscreen().catch(() => {});
    onClose();
  };
  const syncProgress = async () => {
    if(!data.canWrite){setNotice("Entre na administração para sincronizar seu progresso.");return;}
    try {
      await data.flush();
      const result = await readerRequest<{ progress: SharedProgress | null }>(
        "/api/sync/books/" + book.id + "?index=" + fileIndex,
      );
      if (result.progress && result.progress.device_id !== "biblioteca-web") {
        const target = await sharedTarget(epub.current!, result.progress);
        if (target) await navigate(target);
        setNotice(
          "Progresso de " +
            result.progress.device +
            " retomado. " +
            (result.progress.locator
              ? "Texto e áudio compartilham o marcador."
              : "Aproximação por capítulo."),
        );
      } else if (position.current && epub.current) {
        const p = position.current;
        await readerRequest(
          "/api/sync/books/" + book.id + "?index=" + fileIndex,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              ...p,
              spineIndex: epub.current.spine.get(p.cfi)?.index || 0,
            }),
          },
        );
        setNotice("Posição enviada para os outros leitores.");
      } else setNotice("Abra uma página antes de sincronizar.");
    } catch (error) {
      setNotice((error as Error).message);
    }
  };
  const toggleFullscreen = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await root.current?.requestFullscreen();
    } catch {
      setNotice("Tela cheia indisponível neste navegador.");
    }
  };
  const togglePanel = (next: Panel) =>
    setPanel((current) => (current === next ? null : next));
  const bookmark = () => {
    if (!reading.position) return;
    if (currentBookmark) data.removeAnnotation(currentBookmark.id);
    else
      data.upsertAnnotation({
        id: crypto.randomUUID(),
        type: "bookmark",
        cfi: reading.position.cfi,
        label: chapter || book.title,
        text: "",
        note: "",
        color: "yellow",
      });
  };
  const highlight = () => {
    if (!selection) return;
    const existing = reading.annotations.find(
      (item) => item.type === "highlight" && item.cfi === selection.cfi,
    );
    data.upsertAnnotation({
      id: existing?.id || crypto.randomUUID(),
      type: "highlight",
      cfi: selection.cfi,
      label: chapter || book.title,
      text: selection.text,
      note: draftNote,
      color: selectionColor,
    });
    for (const contents of contentsOf(rendition.current!))
      contents.window.getSelection()?.removeAllRanges();
    setSelection(null);
    setDraftNote("");
    setNotice("Destaque salvo");
  };
  const runSearch = async (event: React.FormEvent) => {
    event.preventDefault();
    const query = search.trim();
    if (query.length < 2 || !epub.current) return;
    const sequence = ++searchSequence.current;
    setSearching(true);
    setSearchDone(false);
    setResults([]);
    const sections: Section[] = [];
    const instance = epub.current;
    instance.spine.each((section: Section) => {
      if (section.linear) sections.push(section);
    });
    const found: SearchResult[] = [];
    try {
      for (const section of sections) {
        if (sequence !== searchSequence.current) return;
        await section.load(instance.load.bind(instance));
        const matches = section.find(query) as unknown as {
          cfi: string;
          excerpt: string;
        }[];
        const name =
          tocRef.current.find(
            (item) => item.href.split("#")[0] === section.href,
          )?.label || `Parte ${section.index + 1}`;
        found.push(
          ...matches
            .slice(0, 100 - found.length)
            .map((item) => ({ ...item, chapter: name })),
        );
        if (found.length >= 100) break;
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      if (sequence === searchSequence.current) {
        setResults(found);
        setSearchDone(true);
      }
    } catch {
      setNotice(
        "A busca não conseguiu percorrer todos os capítulos desta edição.",
      );
      if (sequence === searchSequence.current) {
        setResults(found);
        setSearchDone(true);
      }
    } finally {
      if (sequence === searchSequence.current) setSearching(false);
    }
  };
  const restore = async (backup: File) => {
    if(!data.canWrite){setNotice("Entre na administração para restaurar os dados de leitura.");return;}
    if (backup.size > 20 * 1024 * 1024) {
      setNotice("O backup deve ter no máximo 20 MB.");
      return;
    }
    if (
      !confirm(
        "Restaurar este backup substituirá os ajustes, posições e marcações do leitor. Continuar?",
      )
    )
      return;
    try {
      await data.flush();
      data.suspendWrites(true);
      await readerRequest("/api/reader/backup", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: await backup.text(),
      });
      location.reload();
    } catch (failure) {
      data.suspendWrites(false);
      setNotice((failure as Error).message);
    }
  };
  keyHandler.current = (event) => {
    if(document.querySelector('.password-dialog[open]'))return;
    if (event.key === "Tab" && root.current) {
      const controls = [
        ...root.current.querySelectorAll<HTMLElement>(
          "button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea,a[href],audio[controls],iframe",
        ),
      ].filter((item) => item.getClientRects().length);
      const first = controls[0],
        last = controls.at(-1);
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
        return;
      }
      if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
        return;
      }
    }
    const target = event.target as HTMLElement | null;
    if (
      event.key !== "Escape" &&
      target?.closest?.(
        'input,textarea,select,audio,.narration-dock,[contenteditable="true"]',
      )
    )
      return;
    if (event.key === "Escape") {
      event.preventDefault();
      if (selection) setSelection(null);
      else if (panel) setPanel(null);
      else if (focusMode) setFocusMode(false);
      else void close();
    } else if (
      (event.ctrlKey || event.metaKey) &&
      event.key.toLowerCase() === "f"
    ) {
      event.preventDefault();
      setPanel("search");
    } else if (
      !event.ctrlKey &&
      !event.metaKey &&
      ["ArrowRight", "PageDown", " "].includes(event.key)
    ) {
      event.preventDefault();
      void move(event.shiftKey ? -1 : 1);
    } else if (
      !event.ctrlKey &&
      !event.metaKey &&
      ["ArrowLeft", "PageUp"].includes(event.key)
    ) {
      event.preventDefault();
      void move(-1);
    } else if (
      event.key.toLowerCase() === "f" &&
      !event.ctrlKey &&
      !event.metaKey
    ) {
      event.preventDefault();
      void toggleFullscreen();
    }
  };

  const style = {
    "--reader-paper": colors.background,
    "--reader-text": colors.text,
    "--reader-surround": colors.surround,
    "--reader-width": `${settings.width}px`,
    "--reader-brightness": settings.brightness / 100,
  } as CSSProperties;
  return (
    <div
      ref={root}
      className={`epub-reader ${embedded ? "reader-embedded" : ""} ${footerAddon ? "reader-with-audio" : ""} ${settings.theme === "night" ? "reader-dark" : ""} ${focusMode ? "reader-focused" : ""}`}
      style={style}
      role={embedded ? "region" : "dialog"}
      aria-modal={embedded ? undefined : true}
      aria-label={`Leitor de ${book.title}`}
      data-theme={settings.theme}
      data-flow={settings.flow}
      data-effect={settings.effect}
      data-follow-audio={narration?.follow ? "true" : "false"}
    >
      <header className="reader-header">
        <button
          ref={closeButton}
          className="reader-back"
          onClick={() => void close()}
          aria-label="Voltar à biblioteca"
        >
          <ArrowLeft size={21} />
          <span>Biblioteca</span>
        </button>
        <div className={`reader-title${partCount > 1 ? " has-parts" : ""}`}>
          <h1>{book.title}</h1>
          <p>{partCount > 1 ? `Parte ${part} de ${partCount} · ` : ""}{book.author}</p>
        </div>
        <div className="reader-tools">
          <button
            aria-label="Sincronizar progresso"
            title="Retomar ou enviar posição entre aparelhos"
            disabled={!engineReady}
            onClick={() => void syncProgress()}
          >
            <RefreshCw size={20} />
          </button>
          <button
            aria-label="Sumário"
            title="Sumário"
            aria-pressed={panel === "toc"}
            onClick={() => togglePanel("toc")}
          >
            <List size={21} />
          </button>
          <button
            aria-label="Buscar no livro"
            title="Buscar no livro"
            aria-pressed={panel === "search"}
            onClick={() => togglePanel("search")}
          >
            <Search size={21} />
          </button>
          <button
            aria-label="Marcadores e destaques"
            title="Marcadores e destaques"
            aria-pressed={panel === "marks"}
            onClick={() => togglePanel("marks")}
          >
            <Highlighter size={20} />
          </button>
          <button
            aria-label="Ajustes de leitura"
            title="Ajustes de leitura"
            aria-pressed={panel === "settings"}
            onClick={() => togglePanel("settings")}
          >
            <Settings2 size={21} />
          </button>
        </div>
      </header>
      <div className="reader-body">
        <main className="reader-stage" aria-label="Páginas do livro">
          <div className="reader-paper" ref={paper}>
            <div ref={viewport} className="epub-viewport" />
            {(loading || !data.ready) && !error && !data.error && (
              <div className="reader-loading" role="status">
                <LoaderCircle className="spin" size={28} />
                <strong>Preparando sua leitura…</strong>
                <span>Organizando as páginas desta edição.</span>
              </div>
            )}
          </div>
          {(error || data.error) && (
            <div className="reader-error" role="alert">
              <AlertCircle size={19} />
              <span>{error || data.error}</span>
              {data.ready && !error && (
                <button onClick={data.retry}>Tentar salvar</button>
              )}
              <button onClick={() => setPanel("toc")}>Abrir sumário</button>
              <button onClick={() => location.reload()}>Reabrir leitor</button>
            </div>
          )}
          <div className="reader-page-controls">
            <button
              aria-label="Página anterior"
              disabled={!engineReady || atStart}
              onClick={() => void move(-1)}
            >
              <ChevronLeft size={21} />
            </button>
            <span>
              {chapter || "Sua leitura"}
              <small>{pageLabel}</small>
            </span>
            <button
              aria-label="Próxima página"
              disabled={!engineReady || atEnd}
              onClick={() => void move(1)}
            >
              <ChevronRight size={21} />
            </button>
          </div>
        </main>
        {panel && (
          <>
            <button
              className="reader-panel-scrim"
              aria-label="Fechar painel de leitura"
              onClick={() => setPanel(null)}
            />
            <aside
              className="reader-panel"
              aria-label={
                {
                  toc: "Sumário do livro",
                  search: "Busca no livro",
                  marks: "Suas marcações",
                  settings: "Personalizar leitura",
                }[panel]
              }
            >
              <header>
                <h2>
                  {
                    {
                      toc: "Sumário",
                      search: "Buscar no livro",
                      marks: "Suas marcações",
                      settings: "Sua forma de ler",
                    }[panel]
                  }
                </h2>
                <button
                  aria-label="Fechar painel"
                  onClick={() => setPanel(null)}
                >
                  <X size={19} />
                </button>
              </header>
              <div className="reader-panel-content">
                {panel === "toc" && (
                  <nav aria-label="Capítulos">
                    {toc.length ? (
                      toc.map((entry, index) => (
                        <button
                          className="reader-toc-entry"
                          key={`${entry.id}-${index}`}
                          style={{
                            paddingLeft: 16 + Math.min(entry.level, 3) * 14,
                          }}
                          onClick={() => void navigate(entry.href)}
                          aria-current={
                            entry.label === chapter ? "location" : undefined
                          }
                        >
                          {entry.label}
                          <ChevronRight size={15} />
                        </button>
                      ))
                    ) : (
                      <p className="reader-empty">
                        Esta edição não possui sumário navegável.
                      </p>
                    )}
                  </nav>
                )}
                {panel === "search" && (
                  <>
                    <form
                      className="reader-search"
                      onSubmit={(event) => void runSearch(event)}
                    >
                      <label htmlFor="reader-search">
                        Palavra ou expressão
                      </label>
                      <div>
                        <input
                          id="reader-search"
                          autoFocus
                          value={search}
                          minLength={2}
                          maxLength={120}
                          onChange={(e) => setSearch(e.target.value)}
                          placeholder="O que você procura?"
                        />
                        <button
                          type="submit"
                          disabled={searching || search.trim().length < 2}
                          aria-label="Pesquisar no EPUB"
                        >
                          {searching ? (
                            <LoaderCircle size={18} className="spin" />
                          ) : (
                            <Search size={18} />
                          )}
                        </button>
                      </div>
                    </form>
                    {searchDone && (
                      <p className="reader-hint">
                        {results.length === 100
                          ? "Primeiros 100 resultados"
                          : `${results.length} resultados`}
                      </p>
                    )}
                    <ol className="reader-search-results">
                      {results.map((result, index) => (
                        <li key={`${result.cfi}-${index}`}>
                          <button onClick={() => void navigate(result.cfi)}>
                            <small>{result.chapter}</small>
                            <span>{result.excerpt}</span>
                          </button>
                        </li>
                      ))}
                    </ol>
                    {searchDone && !results.length && (
                      <p className="reader-empty">
                        Nenhum trecho encontrado. Experimente outra palavra.
                      </p>
                    )}
                  </>
                )}
                {panel === "marks" && (
                  <>
                    {selection && (
                      <div className="reader-note-draft">
                        <h3>Nova anotação</h3>
                        <blockquote>{selection.text.slice(0, 300)}</blockquote>
                        <label>
                          Sua anotação
                          <textarea
                            maxLength={5000}
                            value={draftNote}
                            onChange={(e) => setDraftNote(e.target.value)}
                            placeholder="O que este trecho fez você pensar?"
                          />
                        </label>
                        <button className="reader-primary" onClick={highlight}>
                          <Save size={16} />
                          Salvar destaque e nota
                        </button>
                      </div>
                    )}
                    {!marks.length && !selection && (
                      <p className="reader-empty">
                        Guarde uma página pelo ícone de marcador ou selecione um
                        trecho do texto para destacar e anotar.
                      </p>
                    )}
                    {marks.map((item) => (
                      <article className="reader-mark" key={item.id}>
                        <div>
                          <small>
                            {item.type === "bookmark" ? "Marcador" : "Destaque"}{" "}
                            · {item.label}
                          </small>
                          <button
                            className="reader-delete"
                            aria-label={`Remover ${item.type === "bookmark" ? "marcador" : "destaque"} de ${item.label}`}
                            onClick={() => data.removeAnnotation(item.id)}
                          >
                            <Trash2 size={16} />
                          </button>
                        </div>
                        <button
                          className="reader-mark-link"
                          onClick={() => void navigate(item.cfi)}
                        >
                          {item.text || item.label}
                        </button>
                        {editingId === item.id ? (
                          <>
                            <label>
                              Sua anotação
                              <textarea
                                aria-label="Editar anotação"
                                value={draftNote}
                                maxLength={5000}
                                onChange={(e) => setDraftNote(e.target.value)}
                              />
                            </label>
                            <button
                              className="reader-outline"
                              onClick={() => {
                                data.upsertAnnotation({
                                  ...item,
                                  note: draftNote,
                                });
                                setEditingId(null);
                              }}
                            >
                              Salvar anotação
                            </button>
                          </>
                        ) : (
                          <>
                            {item.note && <p>{item.note}</p>}
                            <button
                              className="reader-text-button"
                              onClick={() => {
                                setEditingId(item.id);
                                setDraftNote(item.note);
                              }}
                            >
                              {item.note
                                ? "Editar anotação"
                                : "Adicionar anotação"}
                            </button>
                          </>
                        )}
                      </article>
                    ))}
                  </>
                )}
                {panel === "settings" && (
                  <ReaderSettingsPanel
                    settings={settings}
                    onChange={data.updateSettings}
                    onRestore={(backup) => void restore(backup)}
                  />
                )}
              </div>
            </aside>
          </>
        )}
      </div>
      {selection && (
        <div
          className="reader-selection"
          role="region"
          aria-label="Texto selecionado"
        >
          <div className="reader-highlight-colors">
            {(Object.keys(HIGHLIGHT_COLORS) as ReaderAnnotation["color"][]).map(
              (color) => (
                <button
                  key={color}
                  style={{ background: HIGHLIGHT_COLORS[color] }}
                  aria-label={`Cor de destaque ${{ yellow: "amarelo", green: "verde", blue: "azul", pink: "rosa" }[color]}`}
                  aria-pressed={selectionColor === color}
                  onClick={() => setSelectionColor(color)}
                >
                  {selectionColor === color && <Check size={15} />}
                </button>
              ),
            )}
          </div>
          <button onClick={highlight}>
            <Highlighter size={16} />
            Destacar
          </button>
          <button onClick={() => setPanel("marks")}>
            <Save size={16} />
            Anotar
          </button>
          <button
            aria-label="Cancelar seleção"
            onClick={() => setSelection(null)}
          >
            <X size={16} />
          </button>
        </div>
      )}
      <footer className="reader-footer">
        <button
          aria-label={
            currentBookmark
              ? "Remover marcador desta página"
              : "Marcar esta página"
          }
          aria-pressed={Boolean(currentBookmark)}
          disabled={!engineReady}
          onClick={bookmark}
        >
          {currentBookmark ? (
            <BookmarkCheck size={20} />
          ) : (
            <Bookmark size={20} />
          )}
        </button>
        <div className={`reader-progress${partCount > 1 ? " has-parts" : ""}`}>
          <label htmlFor="reader-progress">
            {Math.round(percentage * 100)}%
            <span>{indexed ? partCount > 1 ? "desta parte" : "do livro" : "por capítulos"}</span>
          </label>
          <input
            id="reader-progress"
            aria-label="Ir para posição no livro"
            type="range"
            min={0}
            max={100}
            value={Math.round(percentage * 100)}
            disabled={!indexed}
            onChange={(e) => {
              const target = epub.current?.locations.cfiFromPercentage(
                Number(e.target.value) / 100,
              );
              if (target) void navigate(target);
            }}
          />
        </div>
        <span className="reader-save-state" role="status">
          {data.error ? (
            <AlertCircle size={15} />
          ) : data.saving ? (
            <LoaderCircle size={15} className="spin" />
          ) : (
            <Check size={15} />
          )}
          <span>
            {!data.canWrite ? "Leitura pública · sem salvar" : data.error
              ? "Não salvo"
              : device.changes.length ? "Salvo neste aparelho · sincronização pendente"
              : !data.authenticated ? "Avance ou marque para salvar seu progresso"
              : data.saving
                ? "Salvando…"
                : "Salvo na biblioteca"}
          </span>
        </span>
        <button
          aria-label={focusMode ? "Mostrar controles" : "Modo de foco"}
          title="Modo de foco"
          aria-pressed={focusMode}
          onClick={() => {
            setFocusMode(!focusMode);
            setPanel(null);
          }}
        >
          <Focus size={20} />
        </button>
        <button
          aria-label={fullscreen ? "Sair da tela cheia" : "Tela cheia"}
          title="Tela cheia"
          onClick={() => void toggleFullscreen()}
        >
          {fullscreen ? <Minimize size={20} /> : <Maximize size={20} />}
        </button>
      </footer>
      {focusMode && (
        <button
          className="reader-show-controls"
          onClick={() => setFocusMode(false)}
        >
          <PanelRightClose size={17} />
          Mostrar controles
        </button>
      )}
      {notice && (
        <div className="reader-notice" role="status">
          {notice}
        </div>
      )}
      <span className="sr-only">Arquivo: {file?.name}</span>
      {footerAddon}
    </div>
  );
}
