import { useState } from "react";
import { RefreshCw, Copy, Check } from "lucide-react";
import { usePublicAccess } from "./PublicAccess";
import { SuitePairing } from "./SuitePairing";
type Config={username:string;password:string;enabled:boolean;remote:boolean;addresses:string[];documents:{device:string;device_id:string;timestamp:number}[];instructions:string};
export function SyncSetup(){
 const {canWrite}=usePublicAccess();
 const [config,setConfig]=useState<Config|null>(null);const [error,setError]=useState("");const [copied,setCopied]=useState("");
 const load=()=>{if(!canWrite)return;void fetch("/api/sync/config").then(async r=>{if(!r.ok)throw Error("Não foi possível consultar a sincronização.");setConfig(await r.json());setError("");}).catch(e=>setError(e.message));};
 const copy=(value:string)=>{void navigator.clipboard.writeText(value).then(()=>setCopied(value));};
 return <><SuitePairing canWrite={canWrite} /><details className="sync-setup" onToggle={event=>{if(event.currentTarget.open)load();}}><summary><RefreshCw size={16}/> Dispositivos e progresso compartilhado</summary>
  {!canWrite&&<p>As credenciais e o progresso sincronizado pertencem à administração da biblioteca. <a href="/admin">Entrar na administração</a>.</p>}
  {error&&<p role="alert">{error}<button onClick={load}>Tentar novamente</button></p>}
  {config&&<div className="sync-setup-content"><div><h2>{config.enabled?"Sincronização disponível.":"Servidor de teste; conexão de aparelhos desativada."}</h2><p>{config.instructions}</p>
  <ol><li>{config.remote?"Conecte os aparelhos à internet e use o endereço HTTPS deste portal.":"Conecte os aparelhos à mesma rede do servidor."}</li><li>No KOReader, abra Sincronizar progresso, escolha servidor personalizado e use os dados ao lado.</li><li>No X4 Pro, use a área Meu Xteink para escolher a versão compatível, preparar EPUBs e configurar o mesmo servidor de progresso.</li><li>Escolha comparação por conteúdo e copie exatamente o mesmo EPUB. Envie o progresso ao terminar e consulte-o no próximo aparelho.</li></ol><a href="/api/sync/backup">Baixar backup do progresso</a></div>
  <dl><dt>Servidor</dt><dd>{config.addresses.length?config.addresses.map(address=><button key={address} onClick={()=>copy(address)}><code>{address}</code>{copied===address?<Check size={14}/>:<Copy size={14}/>}</button>):"Conecte o servidor a uma rede local."}</dd><dt>Portal no celular</dt><dd>{config.addresses.map(address=><a key={address} href={address} target="_blank" rel="noopener noreferrer">{config.remote?"Abrir portal":"Abrir portal na rede local"}</a>)}<p>O navegador solicita o mesmo usuário e senha.</p></dd><dt>Usuário</dt><dd><code>{config.username}</code></dd><dt>Senha</dt><dd><details><summary>Mostrar senha deste servidor</summary><button onClick={()=>copy(config.password)}><code>{config.password}</code><Copy size={14}/></button></details></dd><dt>Precisão</dt><dd>KOReader ↔ KOReader: posição nativa. Web ↔ leitores: aproximação por capítulo e porcentagem. Confirmar no aparelho real.</dd></dl></div>}
 </details></>;
}
