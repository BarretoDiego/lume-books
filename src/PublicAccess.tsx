import { useEffect, useState } from "react";
import { access, type Access } from "./access";
export function usePublicAccess() {
  const [value, setValue] = useState<Access>({
      canWrite: false,
      canAuthenticate: false,
    }),
    [accessReady, setReady] = useState(false);
  useEffect(() => {
    let mounted = true;
    const refresh = () => {
      void access().then((value) => {
        if (mounted) {
          setValue(value);
          setReady(true);
        }
      });
    };
    refresh();
    window.addEventListener("biblioteca:access", refresh);
    window.addEventListener("online", refresh);
    window.addEventListener("offline", refresh);
    return () => {
      mounted = false;
      window.removeEventListener("biblioteca:access", refresh);
      window.removeEventListener("online", refresh);
      window.removeEventListener("offline", refresh);
    };
  }, []);
  return {
    ...value,
    canSave: value.canWrite || value.canAuthenticate,
    accessReady,
  };
}
export function PublicAccess() {
  const { canWrite, canAuthenticate, accessReady } = usePublicAccess();
  if (!accessReady) return null;
  return (
    <p className="public-access-notice" role="status">
      {canWrite ? (
        "Seu aparelho está autorizado. As alterações são salvas na sua biblioteca."
      ) : canAuthenticate ? (
        "Leitura aberta. A senha será pedida na primeira alteração que você salvar."
      ) : (
        <>
          Consulta pública. Para alterar o acompanhamento ou sincronizar seu
          progresso, <a href="/admin">entrar como administrador</a>.
        </>
      )}
    </p>
  );
}
