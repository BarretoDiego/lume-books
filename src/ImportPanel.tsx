import { useEffect, useRef, useState } from "react";
import {
  Link2,
  Download,
  CheckCircle2,
  LoaderCircle,
  X,
  RotateCcw,
  ExternalLink,
} from "lucide-react";
import type { Book } from "./types";
import {libraryFetch} from './library-fetch';
type Job = {
  id: string;
  url: string;
  status: string;
  message: string;
  bytes: number;
  totalBytes?: number;
  currentServer?: number;
  serverCount?: number;
  page?: { title: string; authors: string[] };
  attempts: { label: string; status: string; error?: string }[];
  result?: { url: string; path: string; title: string; duplicate: boolean };
};
const labels: Record<string, string> = {
  queued: "Na fila",
  analyzing: "Lendo a página",
  downloading: "Baixando",
  checking: "Validando",
  completed: "Concluído",
  failed: "Não concluído",
  cancelled: "Cancelado",
  interrupted: "Interrompido",
};
const finished = new Set(["completed", "failed", "cancelled", "interrupted"]);
const size = (bytes: number) =>
  bytes >= 1024 * 1024
    ? (bytes / 1024 / 1024).toFixed(1) + " MB"
    : Math.round(bytes / 1024) + " KB";
async function api<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await libraryFetch(url, options);
  const data = await response.json();
  if (!response.ok)
    throw new Error(data.error || "Não foi possível concluir a importação.");
  return data;
}
export function ImportPanel({
  books,
  onComplete,
}: {
  books: Book[];
  onComplete: () => void;
}) {
  const [open, setOpen] = useState(false),
    [url, setUrl] = useState(""),
    [html, setHtml] = useState(""),
    [bookId, setBookId] = useState(""),
    [collection, setCollection] = useState("books"),
    [jobs, setJobs] = useState<Job[]>([]),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const seen = useRef(new Set<string>()),
    complete = useRef(onComplete);
  complete.current = onComplete;
  const refresh = async () => {
    const result = await api<{ jobs: Job[] }>("/api/imports");
    setJobs(result.jobs);
    for (const j of result.jobs)
      if (j.status === "completed" && !seen.current.has(j.id)) {
        seen.current.add(j.id);
        complete.current();
      }
  };
  useEffect(() => {
    if (!open) return;
    let disposed = false;
    const read = async () => {
      try {
        const result = await api<{ jobs: Job[] }>("/api/imports");
        if (disposed) return;
        setJobs(result.jobs);
        for (const j of result.jobs)
          if (j.status === "completed" && !seen.current.has(j.id)) {
            seen.current.add(j.id);
            complete.current();
          }
      } catch (e) {
        if (!disposed) setError((e as Error).message);
      }
    };
    void read();
    const timer = setInterval(() => void read(), 2000);
    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, [open]);
  const start = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api("/api/imports", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url,
          html: html || undefined,
          bookId: bookId || undefined,
          collection,
        }),
      });
      setUrl("");
      setHtml("");
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const action = async (job: Job, kind: "cancel" | "retry") => {
    try {
      setError("");
      await api("/api/imports/" + job.id + (kind === "retry" ? "/retry" : ""), {
        method: kind === "retry" ? "POST" : "DELETE",
      });
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <details
      className="import-panel"
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary>
        <Link2 size={18} />
        <span>
          Adicionar por link<small>Importar um livro para ler offline</small>
        </span>
      </summary>
      {open && (
        <div className="import-panel-body">
          <p>
            Cole a página do livro ou o link do arquivo. Os servidores serão
            tentados um por vez, até receber um EPUB ou PDF válido.
          </p>
          <form onSubmit={start}>
            <label className="import-url">
              Link da página ou do arquivo
              <input
                type="url"
                required
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://…"
                maxLength={4096}
              />
            </label>
            <div className="import-options">
              <label>
                Seção para novos títulos
                <select
                  value={collection}
                  onChange={(e) => setCollection(e.target.value)}
                >
                  <option value="books">Livros</option>
                  <option value="comics">Quadrinhos</option>
                  <option value="technical">Biblioteca Zero</option>
                </select>
              </label>
              <label>
                Associar a uma obra
                <select
                  value={bookId}
                  onChange={(e) => setBookId(e.target.value)}
                >
                  <option value="">Detectar automaticamente</option>
                  {[...books]
                    .sort((a, b) => a.title.localeCompare(b.title, "pt-BR"))
                    .map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.title} — {b.author}
                      </option>
                    ))}
                </select>
              </label>
            </div>
            <details className="import-html">
              <summary>
                A página precisa de login ou carrega os dados depois?
              </summary>
              <p>
                O importador aguarda o carregamento. Se a origem exigir sua
                sessão, você também pode colar o HTML já carregado ou informar
                um link direto do arquivo.
              </p>
              <label>
                HTML da página carregada
                <textarea
                  value={html}
                  onChange={(e) => setHtml(e.target.value)}
                  placeholder="Cole o HTML aqui, se necessário"
                  spellCheck={false}
                />
              </label>
            </details>
            <button className="import-submit" disabled={busy} type="submit">
              {busy ? (
                <LoaderCircle className="spin" size={17} />
              ) : (
                <Download size={17} />
              )}
              Adicionar e baixar
            </button>
          </form>
          {error && (
            <p className="import-error" role="alert">
              {error}
            </p>
          )}
          {jobs.length > 0 && (
            <div className="import-jobs" aria-label="Importações">
              {jobs.slice(0, 15).map((job) => (
                <article className={"import-job " + job.status} key={job.id}>
                  <div className="import-job-heading">
                    <strong>
                      {job.page?.title ||
                        job.result?.title ||
                        new URL(job.url).hostname}
                    </strong>
                    <span>
                      {job.status === "completed" ? (
                        <CheckCircle2 size={14} />
                      ) : !finished.has(job.status) ? (
                        <LoaderCircle className="spin" size={14} />
                      ) : null}
                      {labels[job.status] || job.status}
                    </span>
                  </div>
                  <p role="status">{job.message}</p>
                  {!finished.has(job.status) && (
                    <>
                      <progress
                        aria-label="Progresso do download"
                        {...(job.totalBytes
                          ? { value: job.bytes, max: job.totalBytes }
                          : {})}
                      />
                      <small>
                        {job.currentServer
                          ? `Servidor ${job.currentServer} de ${job.serverCount} · `
                          : ""}
                        {size(job.bytes)}
                        {job.totalBytes ? " de " + size(job.totalBytes) : ""}
                      </small>
                    </>
                  )}
                  {job.attempts.length > 0 && (
                    <details className="import-attempts">
                      <summary>Tentativas · {job.attempts.length}</summary>
                      <ol>
                        {job.attempts.map((attempt, index) => (
                          <li key={index}>
                            <strong>{attempt.label}</strong>
                            <span>
                              {attempt.status === "completed"
                                ? "Arquivo validado"
                                : attempt.error || "Em andamento"}
                            </span>
                          </li>
                        ))}
                      </ol>
                    </details>
                  )}
                  <div className="import-job-actions">
                    {job.result && (
                      <a href={job.result.url}>
                        <Download size={15} />
                        Baixar arquivo salvo
                      </a>
                    )}
                    <a href={job.url} target="_blank" rel="noopener noreferrer">
                      <ExternalLink size={14} />
                      Abrir origem
                    </a>
                    {!finished.has(job.status) ? (
                      <button onClick={() => void action(job, "cancel")}>
                        <X size={14} />
                        Cancelar
                      </button>
                    ) : (
                      job.status !== "completed" && (
                        <button onClick={() => void action(job, "retry")}>
                          <RotateCcw size={14} />
                          Tentar novamente
                        </button>
                      )
                    )}
                  </div>
                  {job.result && (
                    <p className="import-saved">
                      {job.result.duplicate
                        ? "Arquivo já presente no acervo."
                        : "Salvo em: " + job.result.path}
                    </p>
                  )}
                </article>
              ))}
            </div>
          )}
        </div>
      )}
    </details>
  );
}
