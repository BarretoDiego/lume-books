import { useEffect, useRef, useState } from "react";
import { finishAuthorization, rememberAccess } from "./access";
export function PasswordDialog() {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [password, setPassword] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const close = () => {
    if (busy) return;
    setPassword("");
    setError("");
    dialog.current?.close();
    finishAuthorization(
      Error("Gravação cancelada. Seus dados foram preservados."),
    );
  };
  useEffect(() => {
    const open = () => {
      setPassword("");
      setError("");
      dialog.current?.showModal();
      input.current?.focus();
    };
    window.addEventListener("biblioteca:password", open);
    return () => window.removeEventListener("biblioteca:password", open);
  }, []);
  return (
    <dialog
      ref={dialog}
      className="password-dialog"
      aria-labelledby="password-title"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy) return;
          setBusy(true);
          setError("");
          try {
            const r = await fetch("/api/session", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ password }),
              signal: AbortSignal.timeout(12000),
            });
            const v = await r.json();
            if (!r.ok)
              throw Error(v.error || "Não foi possível confirmar a senha.");
            rememberAccess(true);
            setPassword("");
            dialog.current?.close();
            finishAuthorization();
          } catch (e) {
            setError(
              e instanceof TypeError || (e as Error).name === "TimeoutError"
                ? "Sem conexão com a biblioteca. Conecte-se e tente novamente."
                : (e as Error).message,
            );
            input.current?.select();
          } finally {
            setBusy(false);
          }
        }}
      >
        <h2 id="password-title">Salvar na sua biblioteca</h2>
        <p>
          Confirme a senha uma vez. Este aparelho guardará sua sessão para
          salvar as próximas alterações, inclusive durante a leitura offline.
        </p>
        <label>
          Senha da biblioteca
          <input
            ref={input}
            name="password"
            type="password"
            autoComplete="current-password"
            maxLength={256}
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            disabled={busy}
          />
        </label>
        {error && (
          <p className="device-error" role="alert">
            {error}
          </p>
        )}
        <div className="device-actions">
          <button
            type="button"
            className="button secondary"
            onClick={close}
            disabled={busy}
          >
            Cancelar
          </button>
          <button className="button button-primary" disabled={busy}>
            {busy ? "Confirmando…" : "Confirmar e salvar"}
          </button>
        </div>
      </form>
    </dialog>
  );
}
