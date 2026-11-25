import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { open, readFile, writeFile, mkdir } from 'node:fs/promises';
import { StateStore } from './state.mjs';
import readerDefaults from '../src/reader/defaults.json' with { type: 'json' };
import {PasswordSessions} from './web-auth.mjs';

const md5 = value => createHash('md5').update(value).digest('hex');
export async function documentDigests(absolute, name = path.basename(absolute)) {
  const file = await open(absolute, 'r');
  const hash = createHash('md5');
  try {
    for (const offset of [0, ...Array.from({length:11}, (_,i) => 1024 * 4 ** i)]) {
      const buffer = Buffer.alloc(1024);
      const { bytesRead } = await file.read(buffer, 0, 1024, offset);
      if (!bytesRead) break;
      hash.update(buffer.subarray(0,bytesRead));
    }
  } finally { await file.close(); }
  return { content:hash.digest('hex'), filename:md5(name) };
}
export function validateSyncProgress(value) {
  if (!value || typeof value !== 'object' || typeof value.document !== 'string' || !/^[A-Za-z0-9_]{1,128}$/.test(value.document) || typeof value.progress !== 'string' || !value.progress || value.progress.length > 4096 || typeof value.percentage !== 'number' || !Number.isFinite(value.percentage) || value.percentage < 0 || value.percentage > 1 || typeof value.device !== 'string' || !value.device || value.device.length > 128 || (value.device_id != null && (typeof value.device_id !== 'string' || value.device_id.length > 128))) throw Object.assign(new Error('Progresso de sincronização inválido.'),{status:400});
  if(value.locator != null && (!Number.isInteger(value.locator.spineIndex) || value.locator.spineIndex<0 || value.locator.spineIndex>20000 || !Number.isInteger(value.locator.charOffset) || value.locator.charOffset<0 || value.locator.charOffset>5000000))throw Object.assign(new Error('Localizador de leitura inválido.'),{status:400});
  return { ...(value.locator ? {locator:{spineIndex:value.locator.spineIndex,charOffset:value.locator.charOffset}} : {}), document:value.document, progress:value.progress, percentage:value.percentage, device:value.device, device_id:value.device_id || '', timestamp:Date.now()/1000 };
}
export class SyncStore {
  constructor(file) { this.store=new StateStore(file); }
  async get(document) { return (await this.store.read()).books[document] || null; }
  async put(value,metadata={}) { const valid=validateSyncProgress(value);const state=await this.store.update(state=>{const current=state.books[valid.document];if(metadata.clientMutationId&&current?.lastMutationId===metadata.clientMutationId)return state;if(Object.hasOwn(metadata,'expectedTimestamp')&&metadata.expectedTimestamp!==(current?.timestamp??null))throw Object.assign(new Error('O progresso mudou em outro aparelho. Revise antes de sincronizar.'),{status:409,current:{sharedTimestamp:current?.timestamp??null}});valid.timestamp=Math.max(valid.timestamp,(current?.timestamp||0)+0.001);return {...state,books:{...state.books,[valid.document]:{...valid,...metadata.clientMutationId?{lastMutationId:metadata.clientMutationId}:{}}}};});return state.books[valid.document]; }
}
export async function ensureSyncConfig(file) {
  try { return JSON.parse(await readFile(file,'utf8')); }
  catch(error) { if(error.code!=='ENOENT') throw error; }
  await mkdir(path.dirname(file),{recursive:true});
  const config={version:1,username:'biblioteca',password:randomBytes(18).toString('base64url'),createdAt:new Date().toISOString()};
  try { await writeFile(file,JSON.stringify(config,null,2)+'\n',{mode:0o600,flag:'wx'});return config; }
  catch(error){if(error.code==='EEXIST')return JSON.parse(await readFile(file,'utf8'));throw error;}
}
export function syncAddresses(port) {
  const ips=Object.values(os.networkInterfaces()).flat().filter(x=>x && x.family==='IPv4' && !x.internal && /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(x.address)).map(x=>x.address);
  return [...new Set(ips)].map(ip=>'http://'+ip+':'+port);
}
const same=(a,b)=>{const x=Buffer.from(a || ''),y=Buffer.from(b || '');return x.length===y.length&&timingSafeEqual(x,y);};
export const publicApi = pathname => pathname === '/api/catalog' || pathname === '/api/simulator' || pathname === '/api/audio/samples'
  || pathname === '/api/xteink/info' || /^\/api\/xteink\/firmware\/(?:crossink|crosspoint)$/.test(pathname)
  || /^\/api\/(?:files|covers|reader\/books|sync\/books|audio\/books)\/(?:v[1-9]\d*|hq|zero)-[1-9]\d*$/.test(pathname)
  || /^\/api\/audio\/samples\/(?:kokoro-dora|qwen-narrativa)\.wav$/.test(pathname)
  || /^\/api\/audio\/stream\/[a-f0-9]{64}\/(?:kokoro-dora|qwen-narrativa)\/\d+\.m4a$/.test(pathname)
  || /^\/api\/offline\/technical\/(?:all|epub|pdf)\.zip$/.test(pathname);
export const needsPublicPayload = pathname => pathname === '/api/catalog' || pathname === '/api/audio/samples' || /^\/api\/(?:reader|sync|audio)\/books\//.test(pathname);
export function publicPayload(pathname, value) {
  if(pathname === '/api/catalog')return {...value,savedAt:null,books:value.books.map(book=>{
    const result={...book,notes:'',initialNotes:'',manualStatus:null,updatedAt:null,initialStatus:'pending',status:book.filePresent?'downloaded':'pending'};
    delete result.ownedPhysical;delete result.acquisitionStatus;return result;
  })};
  if(pathname.startsWith('/api/reader/books/'))return {...value,settings:readerDefaults,settingsUpdatedAt:null,reading:{position:null,annotations:[]},shared:null,canWrite:false};
  if(pathname.startsWith('/api/sync/books/'))return {document:value.document,progress:null};
  if(pathname.startsWith('/api/audio/books/'))return {...value,progress:null,job:null};
  if(pathname === '/api/audio/samples')return {...value,samples:(value.samples || []).map(sample=>({...sample,review:null}))};
  return value;
}
export async function startSyncServer({store,config,resolveDocument=async id=>id,onNativeProgress=async()=>{},port=4318,host='0.0.0.0',proxyTarget}) {
  const failures=new Map();
  const sessions=new PasswordSessions(config.webAccess);
  const server=http.createServer(async(req,res)=>{
    res.setHeader('Content-Type','application/vnd.koreader.v1+json');res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');
    const send=(status,data)=>{res.writeHead(status);res.end(JSON.stringify(data));};
    try {
      const url=new URL(req.url,'http://localhost');const route=url.pathname.replace(/^\/api(?=\/)/,'');
      const native = route==='/healthcheck' || route==='/users/auth' || route==='/users/create' || /^\/syncs\/progress(?:\/|$)/.test(route);
      if(!native && proxyTarget) {
        let auth='';try{auth=Buffer.from((req.headers.authorization||'').replace(/^Basic /i,''),'base64').toString();}catch{}
        const split=auth.indexOf(':');
        const authenticated=(split>=0 && same(auth.slice(0,split),config.username) && same(auth.slice(split+1),config.password)) || sessions.request(req);
        if(req.headers.origin && !['http://'+req.headers.host,'https://'+req.headers.host].includes(req.headers.origin))return send(403,{message:'Origem não autorizada.'});
        if(await sessions.handle(req,res,url.pathname,authenticated))return;
        if(url.pathname === '/admin' && ['GET','HEAD'].includes(req.method)) {
          if(!authenticated){res.setHeader('WWW-Authenticate','Basic realm="Biblioteca pessoal", charset="UTF-8"');return send(401,{error:'Entre com os dados de administração da biblioteca.'});}
          res.writeHead(303,{Location:'/'});res.end();return;
        }
        const publicRead=['GET','HEAD'].includes(req.method) && (!url.pathname.startsWith('/api/') || publicApi(url.pathname));
        if(!authenticated && !publicRead)return send(403,{error:'Entre na administração para acessar estes dados ou alterar a biblioteca.'});
        const target=new URL(proxyTarget);const headers={...req.headers,host:target.host};delete headers.authorization;delete headers.origin;
        delete headers['x-biblioteca-upstream'];
        if(authenticated&&config.webAccess)headers['x-biblioteca-upstream']=config.webAccess.sessionKey;
        const redact=!authenticated && needsPublicPayload(url.pathname) && req.method==='GET';
        if(redact){headers['accept-encoding']='identity';delete headers.range;}
        const upstream=http.request({hostname:target.hostname,port:target.port,path:req.url,method:req.method,headers},remote=>{
          const responseHeaders={...remote.headers,vary:[remote.headers.vary,'Authorization','Cookie'].filter(Boolean).join(', ')};
          if(!redact || remote.statusCode!==200){res.writeHead(remote.statusCode,responseHeaders);remote.pipe(res);return;}
          const chunks=[];let size=0;
          remote.on('data',chunk=>{size+=chunk.length;if(size>32*1024*1024){remote.destroy();if(!res.headersSent)send(502,{error:'Resposta de leitura pública grande demais.'});return;}chunks.push(chunk);});
          remote.on('end',()=>{
            if(res.writableEnded)return;
            try{const payload=Buffer.from(JSON.stringify(publicPayload(url.pathname,JSON.parse(Buffer.concat(chunks).toString('utf8')))));delete responseHeaders['content-encoding'];delete responseHeaders['transfer-encoding'];responseHeaders['content-length']=String(payload.length);responseHeaders['cache-control']='no-store';res.writeHead(200,responseHeaders);res.end(payload);}
            catch{send(502,{error:'Não foi possível preparar a leitura pública.'});}
          });
          remote.on('error',()=>{if(!res.headersSent)send(502,{error:'O portal está indisponível.'});else res.destroy();});
        });
        upstream.on('error',()=>{if(!res.headersSent)send(502,{message:'O portal está indisponível.'});else res.destroy();});req.pipe(upstream);res.on('close',()=>upstream.destroy());return;
      }
      if(req.method==='GET' && route==='/healthcheck')return send(200,{state:'OK'});
      if(req.method==='POST' && route==='/users/create')return send(403,{code:2005,message:'Registration disabled. Use the configured library account.'});
      const ip=req.socket.remoteAddress;const now=Date.now();let failed=failures.get(ip);
      if(failed && now-failed.at>60000){failures.delete(ip);failed=null;}
      if(failed?.count>=20)return send(429,{message:'Try again in one minute.'});
      if(!same(req.headers['x-auth-user'],config.username)||!same(req.headers['x-auth-key'],md5(config.password))){if(failures.size>1000)failures.clear();failures.set(ip,{count:(failed?.count||0)+1,at:failed?.at||now});return send(401,{code:2001,message:'Unauthorized user.'});}
      failures.delete(ip);
      if(req.method==='GET'&&route==='/users/auth')return send(200,{authorized:'OK'});
      if(req.method==='GET'&&/^\/syncs\/progress\/[A-Za-z0-9_]{1,128}$/.test(route)){
        const id=route.split('/').at(-1);const value=await store.get(await resolveDocument(id));return send(200,value?{...value,document:id}:{});
      }
      if(req.method==='PUT'&&route==='/syncs/progress'){
        const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>16384)return send(413,{message:'Payload too large.'});chunks.push(chunk);}
        let value;try{value=validateSyncProgress(JSON.parse(Buffer.concat(chunks).toString()));}catch{return send(400,{code:2003,message:'Invalid fields.'});}
        value.document=await resolveDocument(value.document);const saved=await store.put(value);await onNativeProgress(saved);return send(200,{document:saved.document,timestamp:saved.timestamp});
      }
      return send(404,{message:'Not found.'});
    }catch(error){return send(error.status||500,{message:'Unable to synchronize progress.'});}
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,host,resolve);});
  return {server,port:server.address().port,close:()=>new Promise(resolve=>server.close(resolve))};
}
