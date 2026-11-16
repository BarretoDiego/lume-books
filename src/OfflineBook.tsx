import { useState } from "react";
import { Download, Check, Trash2, X } from "lucide-react";
import type { Book } from "./types";
import { useDeviceState } from "./device-state";
import { deviceBookKey, downloadBook, removeDownload } from "./device-books";
export function OfflineBook({ book }: { book: Book }) {
  const { downloads, online } = useDeviceState();
  const [progress, setProgress] = useState<number | null>(null),
    [error, setError] = useState(""),
    [abort, setAbort] = useState<AbortController | null>(null);
  const index = Math.max(
    0,
    book.files.findIndex((f) => f.format === "EPUB"),
  );
  const file = book.files[index];
  const record = downloads.find((d) => d.key === deviceBookKey(book, index));
  if (!file || !["EPUB", "PDF"].includes(file.format)) return null;
  return (
    <div className="offline-book">
      {record ? (
        <>
          <span className="device-ready">
            <Check size={13} />
            Neste aparelho · {record.format}
          </span>
          <div className="offline-book-actions">
            {record.format === "PDF" && (
              <a
                href={record.url + "&inline=1"}
                target="_blank"
                rel="noopener noreferrer"
              >
                Abrir PDF offline
              </a>
            )}
            <button
              type="button"
              className="text-button"
              aria-label={`Remover cópia offline de ${book.title}`}
              title="Remover apenas deste aparelho"
              onClick={() => void removeDownload(record)}
            >
              <Trash2 size={13} />
            </button>
          </div>
        </>
      ) : progress !== null ? (
        <div className="device-downloading">
          <progress
            max={100}
            value={progress}
            aria-label={`Download de ${book.title}`}
          />
          <span>{progress}%</span>
          <button
            type="button"
            aria-label="Cancelar download offline"
            onClick={() => abort?.abort()}
          >
            <X size={13} />
          </button>
        </div>
      ) : (
        <button
          type="button"
          className="offline-save"
          disabled={!online}
          onClick={async () => {
            setError("");
            setProgress(0);
            const controller = new AbortController();
            setAbort(controller);
            try {
              await downloadBook(book, index, setProgress, controller.signal);
            } catch (error) {
              if ((error as Error).name !== "AbortError")
                setError((error as Error).message);
            } finally {
              setProgress(null);
              setAbort(null);
            }
          }}
        >
          <Download size={13} />
          Salvar offline{" "}
          <small>
            {(file.bytes / 1024 / 1024).toLocaleString("pt-BR", {
              maximumFractionDigits: 1,
            })}{" "}
            MB
          </small>
        </button>
      )}
      {error && (
        <small className="device-error" role="alert">
          {error}
        </small>
      )}
    </div>
  );
}
