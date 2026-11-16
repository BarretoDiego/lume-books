export type Access = { canWrite: boolean; canAuthenticate: boolean };
let request: Promise<Access> | null = null;
let pending: Promise<void> | null = null;
let finish: ((error?: Error) => void) | null = null;
for (const event of ["online", "offline"])
  window.addEventListener(event, () => {
    request = null;
  });
export const remembered = () => {
  try {
    return localStorage.getItem("biblioteca.owner") === "1";
  } catch {
    return false;
  }
};
export function rememberAccess(value: boolean) {
  try {
    if (value) localStorage.setItem("biblioteca.owner", "1");
    else localStorage.removeItem("biblioteca.owner");
  } catch {}
  request = null;
  window.dispatchEvent(new Event("biblioteca:access"));
}
export function access(force = false): Promise<Access> {
  if (force) request = null;
  return (request ||= (async () => {
    try {
      if (!navigator.onLine) throw Error("offline");
      const r = await fetch("/api/access", {
        cache: "no-store",
        signal: AbortSignal.timeout(8000),
      });
      if (
        r.status === 404 &&
        ["127.0.0.1", "localhost", "[::1]"].includes(location.hostname)
      )
        return { canWrite: true, canAuthenticate: false };
      const v = r.ok ? await r.json() : {};
      if (v.canWrite)
        try {
          localStorage.setItem("biblioteca.owner", "1");
        } catch {}
      return {
        canWrite: v.canWrite === true,
        canAuthenticate: v.canAuthenticate === true,
      };
    } catch {
      return { canWrite: remembered(), canAuthenticate: true };
    }
  })());
}
export async function ensureOwner() {
  if ((await access()).canWrite) return;
  if (!navigator.onLine)
    throw Error(
      "Conecte-se uma vez para confirmar a senha neste aparelho. Depois, a leitura e as alterações poderão continuar offline.",
    );
  if (!pending) {
    pending = new Promise<void>((resolve, reject) => {
      finish = (error) => {
        finish = null;
        pending = null;
        if (error) reject(error);
        else resolve();
      };
    });
    window.dispatchEvent(new Event("biblioteca:password"));
  }
  return pending;
}
export function finishAuthorization(error?: Error) {
  finish?.(error);
}
