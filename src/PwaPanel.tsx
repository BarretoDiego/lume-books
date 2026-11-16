import { useEffect, useState } from "react";
import { Download, WifiOff, RefreshCw } from "lucide-react";
import { useDeviceState } from "./device-state";
import { flushChanges, resolveChange } from "./library-fetch";
import { ensureOwner } from "./access";
import { statusLabels, type Book, type Status } from "./types";
interface InstallEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: string }>;
}
let installEvent: InstallEvent | null = null;
window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  installEvent = event as InstallEvent;
  window.dispatchEvent(new Event("biblioteca:install"));
});
let registration: ServiceWorkerRegistration | undefined;
export async function startPwa() {
  if (!("serviceWorker" in navigator) || !import.meta.env.PROD) return;
  try {
    registration = await navigator.serviceWorker.register("/sw.js", {
      updateViaCache: "none",
    });
    const signal = () => window.dispatchEvent(new Event("biblioteca:install"));
    registration.addEventListener("updatefound", () => {
      const worker = registration?.installing;
      worker?.addEventListener("statechange", signal);
    });
    signal();
  } catch {}
  window.addEventListener("online", () => void flushChanges());
  window.addEventListener("focus", () => void flushChanges());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void flushChanges();
  });
  window.addEventListener("focus", () => void flushChanges());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void flushChanges();
  });
  window.addEventListener("biblioteca:access", () => void flushChanges());
  void flushChanges();
}
export function PwaPanel({
  deviceOnly,
  onDeviceOnly,
  books,
}: {
  deviceOnly: boolean;
  onDeviceOnly: (value: boolean) => void;
  books: Book[];
}) {
  const { downloads, changes, online, error } = useDeviceState();
  const [instructions, setInstructions] = useState(false),
    [waiting, setWaiting] = useState(false),
    [, render] = useState(0),
    [syncError, setSyncError] = useState("");
  useEffect(() => {
    const refresh = () => {
      setWaiting(Boolean(registration?.waiting));
      render((n) => n + 1);
    };
    window.addEventListener("biblioteca:install", refresh);
    return () => window.removeEventListener("biblioteca:install", refresh);
  }, []);
  const standalone = matchMedia("(display-mode: standalone)").matches;
  return (
    <section className="pwa-panel" aria-label="Biblioteca no aparelho">
      <div className="pwa-controls">
        <span
          className={online ? "device-caption" : "device-caption is-offline"}
        >
          {!online && <WifiOff size={15} />}{" "}
          {online ? "Sua biblioteca, com você" : "Você está offline"}
        </span>
        <label>
          <input
            type="checkbox"
            checked={deviceOnly}
            onChange={(e) => onDeviceOnly(e.target.checked)}
          />
          Só neste aparelho <small>({downloads.length})</small>
        </label>
        {!standalone && (
          <button
            className="text-button"
            onClick={async () => {
              if (installEvent) {
                await installEvent.prompt();
                installEvent = null;
                render((n) => n + 1);
              } else setInstructions(!instructions);
            }}
          >
            <Download size={14} />
            Instalar biblioteca
          </button>
        )}
        {waiting && (
          <button
            className="text-button"
            onClick={() => {
              const worker = registration?.waiting;
              if (!worker) return;
              navigator.serviceWorker.addEventListener(
                "controllerchange",
                () => location.reload(),
                { once: true },
              );
              worker.postMessage("ACTIVATE");
            }}
          >
            <RefreshCw size={14} />
            Atualizar aplicativo
          </button>
        )}
      </div>
      {instructions && (
        <p className="device-note">
          No Chrome ou Edge, use “Instalar aplicativo” no menu do navegador. No
          iPhone ou iPad: Compartilhar → Adicionar à Tela de Início. Antes de
          ficar sem conexão, use “Salvar offline” nos livros desejados.
        </p>
      )}
      {error && (
        <p className="device-error" role="alert">
          {error}
        </p>
      )}
      {changes.length > 0 && (
        <div className="device-sync">
          <span>
            {changes.length}{" "}
            {changes.length === 1 ? "alteração salva" : "alterações salvas"}{" "}
            neste aparelho,{" "}
            {online
              ? "aguardando sincronização"
              : "para sincronizar ao reconectar"}
            .
          </span>
          {online && (
            <button
              className="text-button"
              onClick={async () => {
                try {
                  setSyncError("");
                  await ensureOwner();
                  await flushChanges();
                } catch (error) {
                  setSyncError((error as Error).message);
                }
              }}
            >
              Sincronizar agora
            </button>
          )}
          {changes
            .filter((c) => c.conflict)
            .map((change) => (
              <div className="device-conflict" key={change.id}>
                <strong>
                  {books.find(
                    (b) =>
                      b.id === change.entity.split("?")[0].split("/").at(-1),
                  )?.title || "Preferências de leitura"}
                  : mudou em outro aparelho
                </strong>
                {change.body.status && (
                  <p>
                    Na biblioteca:{" "}
                    {statusLabels[change.conflict?.current?.status as Status] ||
                      "Sem marcação"}
                    . Neste aparelho:{" "}
                    {statusLabels[change.body.status as Status]}.
                  </p>
                )}
                {change.body.type === "position" && (
                  <p>
                    Sua posição: {change.body.value.chapter || "capítulo atual"}
                    .{" "}
                    {change.conflict?.current?.position?.chapter &&
                      `Na biblioteca: ${change.conflict.current.position.chapter}.`}
                  </p>
                )}
                {change.body.notes !== undefined && (
                  <details>
                    <summary>Comparar as notas</summary>
                    <p>
                      Na biblioteca:{" "}
                      {change.conflict?.current?.notes || "Sem nota"}
                    </p>
                    <p>Neste aparelho: {change.body.notes || "Sem nota"}</p>
                  </details>
                )}
                <p>
                  As duas versões foram preservadas. Escolha qual deve ficar na
                  biblioteca.
                </p>
                <div className="device-actions">
                  <button
                    className="button secondary small"
                    onClick={() => void resolveChange(change, false)}
                  >
                    Usar versão da biblioteca
                  </button>
                  {!change.conflict?.message?.includes("O arquivo mudou") && (
                    <button
                      className="button button-primary small"
                      onClick={() =>
                        void resolveChange(change, true).catch((e) =>
                          setSyncError(e.message),
                        )
                      }
                    >
                      Manter minha alteração
                    </button>
                  )}
                </div>
              </div>
            ))}
          {syncError && (
            <p className="device-error" role="alert">
              {syncError}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
