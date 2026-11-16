import { useCallback, useEffect, useRef, useState } from "react";
import type { Book, Catalog, Status } from "./types";
import { usePublicAccess } from "./PublicAccess";
import {libraryFetch} from './library-fetch';

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await libraryFetch(url, init);
  const data = await response.json();
  if (!response.ok)
    throw new Error(data.error || "Não foi possível salvar. Tente novamente.");
  return data as T;
}

export function useCatalog() {
  const { canWrite,canSave, accessReady } = usePublicAccess();
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [saving, setSaving] = useState<Set<string>>(new Set());
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const mounted = useRef(true);
  const mutations = useRef(0);
  const loadSequence = useRef(0);

  const load = useCallback(async (silent = false) => {
    const sequence = ++loadSequence.current;
    if (!silent) setRefreshing(true);
    try {
      const data = await api<Catalog>("/api/catalog");
      if (
        mounted.current &&
        sequence === loadSequence.current &&
        mutations.current === 0
      ) {
        setCatalog(data);
        setError("");
      }
    } catch (failure) {
      if (mounted.current && !silent) setError((failure as Error).message);
    } finally {
      if (mounted.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    void load();
    const focus = () => {
      if (!mutations.current) void load(true);
    };
    window.addEventListener("focus", focus);
    window.addEventListener('biblioteca:data',focus);
    window.addEventListener('biblioteca:access',focus);
    const interval = window.setInterval(focus, 30000);
    return () => {
      mounted.current = false;
      window.removeEventListener("focus", focus);
      window.removeEventListener('biblioteca:data',focus);
      window.removeEventListener('biblioteca:access',focus);
      clearInterval(interval);
    };
  }, [load]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 3500);
    return () => clearTimeout(timer);
  }, [notice]);

  const save = useCallback(
    async (book: Book, status: Status | null, notes?:string) => {
      if(!canSave){setError("Entre como administrador para alterar o acompanhamento.");return false;}
      mutations.current++;
      loadSequence.current++;
      setSaving((current) => new Set([...current, book.id]));
      setError("");
      try {
        const result = await api<{ savedAt: string;queued?:boolean;progress?:{notes:string;updatedAt:string} }>("/api/books/" + book.id, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status,expectedUpdatedAt:book.updatedAt,...notes!==undefined?{notes}:{} }),
        });
        setCatalog((current) =>
          current
            ? {
                ...current,
                savedAt: result.savedAt,
                books: current.books.map((item) =>
                  item.id === book.id
                    ? {
                        ...item,
                        manualStatus: status,
                        status: status && ["reading","read","owned"].includes(status)
                          ? status : item.filePresent ? "downloaded" : "pending",
                        notes: result.progress?.notes??notes??item.notes,
                        updatedAt: result.progress?.updatedAt??item.updatedAt,
                      }
                    : item,
                ),
              }
            : current,
        );
        setNotice(result.queued?"Salvo neste aparelho. A sincronização está pendente.":"Acompanhamento salvo");
        return true;
      } catch (failure) {
        setError((failure as Error).message);
        return false;
      } finally {
        mutations.current--;
        setSaving((current) => {
          const next = new Set(current);
          next.delete(book.id);
          return next;
        });
      }
    },
    [canSave],
  );

  const importBackup = async (value: unknown) => {
    if(!canSave){setError("Entre como administrador para restaurar o backup.");return false;}
    try {
      await api("/api/backup", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(value),
      });
      await load();
      setNotice("Backup restaurado");
      return true;
    } catch (failure) {
      setError((failure as Error).message);
      return false;
    }
  };
  return {
    canWrite,
    canSave,
    accessReady,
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
  };
}
