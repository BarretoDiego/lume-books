import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

type Device = { id: string; name: string };
type Claim = { requestId: string; device: string; code: string };
type Invite = { browserUrl: string; qr: string };

class PairRequestError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

async function pairRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  const deadline = AbortSignal.timeout(8000);
  const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
  const response = await fetch("/v1/" + path, { cache: "no-store", ...options, signal });
  const data = await response.json();
  if (!response.ok) {
    throw new PairRequestError(data.message || "Não foi possível concluir o pareamento.", response.status);
  }
  return data;
}

function parseInvite(value: string) {
  const link = new URL(value.trim());
  const fragment = new URLSearchParams(link.hash.slice(1)).get("suite-pair");
  const uri = fragment ? new URL(fragment) : link;
  const secret = uri.searchParams.get("pair") || "";
  if (!["lume-books:", "biblioteca:"].includes(uri.protocol) || uri.hostname !== "pair" ||
      uri.searchParams.get("v") !== "2" || !/^[a-f\d]{32}$/.test(secret)) {
    throw new Error("Abra um convite válido do Lume Books.");
  }
  const urls = uri.searchParams.getAll("url").map(value => new URL(value));
  if (!urls.some(url => url.protocol === "https:" && url.origin === location.origin)) {
    throw new Error("Abra o link HTTPS do mesmo servidor que gerou o convite.");
  }
  return secret;
}

async function verificationCode(secret: string, nonce: string) {
  const bytes = Uint8Array.from(secret.match(/../g)!, value => parseInt(value, 16));
  const key = await crypto.subtle.importKey("raw", bytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const digest = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(nonce));
  return String(new DataView(digest).getUint32(0) % 1_000_000).padStart(6, "0");
}

function codeLabel(code: string) {
  return code.slice(0, 3) + " " + code.slice(3);
}

export function SuitePairing({ canWrite }: { canWrite: boolean }) {
  const [available, setAvailable] = useState(false);
  const [connected, setConnected] = useState(false);
  const [invite, setInvite] = useState<Invite | null>(null);
  const [devices, setDevices] = useState<Device[]>([]);
  const [pending, setPending] = useState<Claim[]>([]);
  const [adminOpen, setAdminOpen] = useState(false);
  const [adminError, setAdminError] = useState("");
  const [recipientOpen, setRecipientOpen] = useState(false);
  const [link, setLink] = useState("");
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const enrollment = useRef<AbortController | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const fragment = new URLSearchParams(location.hash.slice(1)).get("suite-pair");
    if (fragment) {
      setLink(fragment);
      setRecipientOpen(true);
      history.replaceState(history.state, "", location.pathname + location.search);
    }
    const abort = new AbortController();
    void fetch("/v1/pair", { cache: "no-store", signal: abort.signal }).then(async response => {
      const data = await response.json();
      if (!abort.signal.aborted && (data.deviceId || data.error === "unauthorized")) {
        setAvailable(true);
        setConnected(response.ok && Boolean(data.deviceId));
      }
    }).catch(() => undefined);
    return () => {
      abort.abort();
      enrollment.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (recipientOpen && dialog.current && !dialog.current.open) dialog.current.showModal();
  }, [recipientOpen]);

  async function loadDevices() {
    const { devices } = await pairRequest<{ devices: Device[] }>("admin/devices");
    setDevices(devices);
  }

  useEffect(() => {
    if (!adminOpen || !canWrite || !available) return;
    let active = true;
    let timer: number;
    const abort = new AbortController();
    async function refresh() {
      try {
        const { pending } = await pairRequest<{ pending: Claim[] }>("admin/pair/pending", {
          signal: AbortSignal.any([abort.signal, AbortSignal.timeout(7000)]),
        });
        if (active) setPending(pending);
      } catch (err) {
        if (active) setAdminError((err as Error).message);
      } finally {
        if (active) timer = window.setTimeout(refresh, 1500);
      }
    }
    void loadDevices().catch(err => { if (active) setAdminError(err.message); });
    void refresh();
    return () => {
      active = false;
      abort.abort();
      window.clearTimeout(timer);
    };
  }, [adminOpen, canWrite, available]);

  async function adminAction(action: () => Promise<void>) {
    setAdminError("");
    try { await action(); }
    catch (err) { setAdminError((err as Error).message); }
  }

  async function connect() {
    const controller = new AbortController();
    enrollment.current?.abort();
    enrollment.current = controller;
    const signal = controller.signal;
    setCode("");
    setError("");
    setBusy(true);
    setProgress("");
    try {
      const secret = parseInvite(link);
      const nonce = Array.from(crypto.getRandomValues(new Uint8Array(8)), value => value.toString(16).padStart(2, "0")).join("");
      const predictedCode = await verificationCode(secret, nonce);
      const claim = await pairRequest<{ requestId: string; code: string; expiresInSec: number }>("pair/claim", {
        method: "POST", signal, headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ secret, device: name.trim(), platform: "web", nonce }),
      });
      if (claim.code !== predictedCode) throw new Error("O código divergiu do convite. Peça outro código.");
      setCode(claim.code);
      setProgress("Compare este código com o da administração e aguarde a aprovação.");
      const claimPath = "pair/claim/" + encodeURIComponent(claim.requestId);
      const expires = Date.now() + claim.expiresInSec * 1000;
      const headers = { "X-Pair-Secret": secret };
      while (!signal.aborted && Date.now() < expires) {
        const status = await pairRequest<{ status: string; token?: string }>(claimPath, { signal, headers }).catch(err => {
          if (signal.aborted || (err instanceof PairRequestError && err.status < 500)) throw err;
          // A dropped response can be retried while the server still holds the token.
          return { status: "pending", token: undefined };
        });
        if (status.status === "denied") throw new Error("O pedido foi recusado.");
        if (status.status === "expired") break;
        if (status.status === "approved" && status.token) {
          await pairRequest("pair/session", { method: "POST", signal, headers: { Authorization: "Bearer " + status.token } });
          await pairRequest("pair", { signal });
          await pairRequest(claimPath + "/ack", { method: "POST", signal, headers }).catch(() => undefined);
          setConnected(true);
          setAvailable(true);
          setLink("");
          setCode("");
          setProgress("Aparelho pareado para leitura.");
          return;
        }
        await new Promise(resolve => window.setTimeout(resolve, 1500));
      }
      if (!signal.aborted) throw new Error("O pedido expirou. Gere outro convite.");
    } catch (err) {
      if (!signal.aborted) {
        setCode("");
        setProgress("");
        setError((err as Error).message);
      }
    } finally {
      if (enrollment.current === controller) setBusy(false);
    }
  }

  function closeRecipient() {
    enrollment.current?.abort();
    setRecipientOpen(false);
    setBusy(false);
    setCode("");
    setProgress("");
    setError("");
    setLink("");
  }

  return <>
    {available && <details className="sync-setup" onToggle={event => setAdminOpen(event.currentTarget.open)}>
      <summary>Pareamento da suíte</summary>
      <div className="suite-pair-actions">
        {connected ? (
          <button type="button" onClick={() => void pairRequest("pair/session", { method: "DELETE" }).then(() => setConnected(false)).catch(err => setAdminError(err.message))}>
            Desconectar este aparelho
          </button>
        ) : (
          <button type="button" onClick={() => setRecipientOpen(true)}>Conectar via convite</button>
        )}
        {canWrite && <button type="button" onClick={() => void adminAction(async () => {
          setInvite(await pairRequest<Invite>("admin/pair/secret", { method: "POST" }));
        })}>Gerar QR de pareamento</button>}
      </div>
      {adminError && <p role="alert">{adminError}</p>}
      {canWrite && invite && <div className="suite-pair-invite">
        <img src={invite.qr} alt="QR de pareamento do Lume Books" width="192" height="192" />
        <p>Convite de uso único válido por dez minutos.</p>
        <button type="button" onClick={() => void adminAction(() => navigator.clipboard.writeText(invite.browserUrl))}>
          Copiar link para outro aparelho
        </button>
      </div>}
      {canWrite && pending.map(item => <div key={item.requestId} className="suite-pair-invite">
        <p><strong>{item.device}</strong> quer conectar. Compare o código <strong>{codeLabel(item.code)}</strong>.</p>
        <div className="suite-pair-actions">
          {(["deny", "approve"] as const).map(action => <button key={action} type="button" onClick={() => void adminAction(async () => {
            await pairRequest("admin/pair/" + action + "/" + encodeURIComponent(item.requestId), { method: "POST" });
            setPending(current => current.filter(claim => claim.requestId !== item.requestId));
            if (action === "approve") { setInvite(null); await loadDevices(); }
          })}>{action === "deny" ? "Recusar" : "Aprovar leitura"}</button>)}
        </div>
      </div>)}
      {canWrite && devices.length > 0 && <ul>
        {devices.map(device => <li key={device.id}>{device.name} <button type="button" onClick={() => void adminAction(async () => {
          await pairRequest("admin/devices/" + encodeURIComponent(device.id), { method: "DELETE" });
          await loadDevices();
        })}>Revogar</button></li>)}
      </ul>}
    </details>}
    {recipientOpen && createPortal(<dialog ref={dialog} onClose={closeRecipient} className="password-dialog">
      <h2>Conectar aparelho</h2>
      <form onSubmit={event => { event.preventDefault(); void connect(); }}>
        <label>Link de convite
          <input value={link} onChange={event => setLink(event.target.value)} required readOnly={busy} />
        </label>
        <label>Nome do aparelho
          <input value={name} onChange={event => setName(event.target.value)} maxLength={64} readOnly={busy} required />
        </label>
        {code && <p aria-live="polite"><strong>{codeLabel(code)}</strong></p>}
        {progress && <p role="status">{progress}</p>}
        {error && <p role="alert">{error}</p>}
        <div className="suite-pair-actions">
          <button type="button" onClick={() => dialog.current?.close()}>{connected ? "Fechar" : "Cancelar"}</button>
          {!connected && <button type="submit" disabled={busy}>Conectar</button>}
        </div>
      </form>
    </dialog>, document.body)}
  </>;
}
