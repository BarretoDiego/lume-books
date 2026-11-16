import { useCallback, useEffect, useRef, useState } from "react";
import { usePublicAccess } from "../PublicAccess";
import {libraryFetch} from '../library-fetch';
import {
  DEFAULT_SETTINGS,
  type ReadingData,
  type ReaderAnnotation,
  type ReaderPayload,
  type ReaderPosition,
  type ReaderSettings,
} from "./types";

export async function readerRequest<T>(
  url: string,
  init?: RequestInit,
): Promise<T> {
  const response = await libraryFetch(url, init);
  const data = await response.json();
  if (!response.ok)
    throw new Error(
      data.error || "Não foi possível acessar os dados de leitura.",
    );
  return data as T;
}
type Task = { url: string; body: unknown };
export function useReaderData(bookId: string, fileIndex: number) {
  const {canWrite,canSave}=usePublicAccess();
  const writeAllowed=useRef(false);writeAllowed.current=canSave;
  const [shared, setShared] = useState<import("./locator").SharedProgress | null>(null);
  const sharePosition = useRef(false);
  const [ready, setReady] = useState(false);
  const [settings, setSettings] = useState<ReaderSettings>(DEFAULT_SETTINGS);
  const [reading, setReading] = useState<ReadingData>({
    position: null,
    annotations: [],
  });
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const mounted = useRef(true);
  const suspended = useRef(false);
  const key = useRef("");
  const pending = useRef(new Map<string, Task>());
  const queue = useRef(Promise.resolve());
  const settingsPatch = useRef<Partial<ReaderSettings>>({});
  const position = useRef<ReaderPosition | null>(null);
  const settingsTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const positionTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const endpoint = `/api/reader/books/${bookId}?index=${fileIndex}`;
  const enqueue = useCallback((name: string, task: Task) => {
    if (suspended.current || !writeAllowed.current) return Promise.resolve();
    pending.current.set(name, task);
    if (mounted.current) setSaving(true);
    queue.current = queue.current
      .catch(() => {})
      .then(async () => {
        try {
          await readerRequest(task.url, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(task.body),
            keepalive: true,
          });
          if (pending.current.get(name) === task) pending.current.delete(name);
          if (mounted.current && pending.current.size === 0) {
            setError("");
            setSaving(false);
          }
        } catch (failure) {
          if (mounted.current) {
            setError((failure as Error).message);
            setSaving(false);
          }
        }
      });
    return queue.current;
  }, []);
  const flush = useCallback(() => {
    if (suspended.current || !writeAllowed.current) return queue.current;
    clearTimeout(settingsTimer.current);
    clearTimeout(positionTimer.current);
    if (Object.keys(settingsPatch.current).length) {
      void enqueue("settings", {
        url: "/api/reader/settings",
        body: settingsPatch.current,
      });
      settingsPatch.current = {};
    }
    if (position.current && key.current) {
      void enqueue("position", {
        url: endpoint + "&fileKey=" + key.current,
        body: { type: "position", value: position.current, share: sharePosition.current },
      });
      position.current = null;
      sharePosition.current = false;
    }
    return queue.current;
  }, [endpoint, enqueue]);
  useEffect(() => {
    mounted.current = true;
    let cancelled = false;
    readerRequest<ReaderPayload>(endpoint)
      .then((value) => {
        if (cancelled) return;
        key.current = value.fileKey;
        setSettings(value.settings);
        setReading(value.reading);
        setShared(value.shared || null);
        setReady(true);
      })
      .catch((failure) => {
        if (!cancelled) setError((failure as Error).message);
      });
    const visibility = () => {
      if (document.visibilityState === "hidden") void flush();
    };
    const unload = () => {
      void flush();
    };
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", unload);
    return () => {
      cancelled = true;
      mounted.current = false;
      void flush();
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", unload);
    };
  }, [endpoint, flush]);
  const updateSettings = (patch: Partial<ReaderSettings>) => {
    setSettings((current) => ({ ...current, ...patch }));
    if(!writeAllowed.current)return;
    settingsPatch.current = { ...settingsPatch.current, ...patch };
    setSaving(true);
    clearTimeout(settingsTimer.current);
    settingsTimer.current = setTimeout(() => {
      void flush();
    }, 350);
  };
  const savePosition = useCallback(
    (value: ReaderPosition, share = false) => {
      if (suspended.current) return;
      setReading((current) => ({ ...current, position: value }));
      if(!writeAllowed.current||(!canWrite&&!share))return;
      position.current = value;
      sharePosition.current ||= share;
      setSaving(true);
      clearTimeout(positionTimer.current);
      positionTimer.current = setTimeout(() => {
        void flush();
      }, 600);
    },
    [flush,canWrite],
  );
  const upsertAnnotation = (item: ReaderAnnotation) => {
    setReading((current) => ({
      ...current,
      annotations: [
        ...current.annotations.filter((entry) => entry.id !== item.id),
        item,
      ],
    }));
    void enqueue(item.id, {
      url: endpoint + "&fileKey=" + key.current,
      body: { type: "upsert", value: item },
    });
  };
  const removeAnnotation = (id: string) => {
    setReading((current) => ({
      ...current,
      annotations: current.annotations.filter((entry) => entry.id !== id),
    }));
    void enqueue(id, {
      url: endpoint + "&fileKey=" + key.current,
      body: { type: "remove", id },
    });
  };
  const retry = () => {
    for (const [name, task] of [...pending.current]) void enqueue(name, task);
  };
  return {
    canWrite:canSave,
    authenticated:canWrite,
    shared,
    ready,
    settings,
    reading,
    error,
    saving,
    updateSettings,
    savePosition,
    upsertAnnotation,
    removeAnnotation,
    retry,
    flush,
    hasUnsaved: () => pending.current.size > 0,
    suspendWrites: (value: boolean) => {
      suspended.current = value;
    },
  };
}
