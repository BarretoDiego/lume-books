import { useEffect, useState } from "react";

let accessRequest: Promise<boolean> | null = null;
function queryAccess() {
  if (!accessRequest)
    accessRequest = fetch("/api/access", { cache: "no-store" })
      .then(async (response) => {
        // The development server is loopback-only and predates the public proxy.
        if (
          response.status === 404 &&
          ["127.0.0.1", "localhost", "[::1]"].includes(location.hostname)
        )
          return true;
        return response.ok && (await response.json()).canWrite === true;
      })
      .catch(() => false);
  return accessRequest;
}
export function usePublicAccess() {
  const [canWrite, setCanWrite] = useState(false);
  const [accessReady, setReady] = useState(false);
  useEffect(() => {
    let mounted = true;
    void queryAccess().then((value) => {
      if (mounted) {
        setCanWrite(value);
        setReady(true);
      }
    });
    return () => {
      mounted = false;
    };
  }, []);
  return { canWrite, accessReady };
}
export function PublicAccess() {
  const { canWrite, accessReady } = usePublicAccess();
  if (!accessReady) return null;
  return (
    <p className="public-access-notice" role="status">
      {canWrite ? (
        "Administração ativa. Suas alterações são salvas na biblioteca."
      ) : (
        <>
          Consulta pública. Para alterar o acompanhamento ou sincronizar seu
          progresso, <a href="/admin">entrar como administrador</a>.
        </>
      )}
    </p>
  );
}
