import { workStatusPercentage } from "./edition-progress.mjs";
import http from "node:http";
import {createReadStream} from "node:fs";
import {AudioLibrary} from "./audio.mjs";
import { startGoSyncServer } from "./kosync-go.mjs";
import {SyncStore, ensureSyncConfig, documentDigests, startSyncServer, syncAddresses, publicApi, publicPayload, needsPublicPayload} from "./sync.mjs";
import {PasswordSessions} from './web-auth.mjs';
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readFile, realpath, stat } from "node:fs/promises";
import {
  readCatalogData,
  enrichCatalog,
  safeFile,
  readDownloads,
} from "./catalog.mjs";
import { StateStore, updateBookProgress, validateBackup } from "./state.mjs";
import { ReaderStore, readerFileKey } from "./reader.mjs";
import {XteinkLibrary, opdsFeed, applyNativeStatus, configureDeviceCatalog} from './xteink.mjs';
import {handleSuiteDiscovery, readAppVersion} from './suite-discovery.mjs';

import {simulatorAsset, simulatorInfo, isolatedHeaders} from "./simulator.mjs";

const defaultAppRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const mime = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".ico": "image/x-icon",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".epub": "application/epub+zip",
  ".pdf": "application/pdf",
  ".zip": "application/zip",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".wav": "audio/wav",
  ".xtc": "application/octet-stream",
  ".bin": "application/octet-stream",
  ".wasm": "application/wasm",
  ".txt": "text/plain; charset=utf-8",
  ".keys": "text/plain; charset=utf-8",
  ".md": "text/plain; charset=utf-8",
};
const json = (res, status, data) => {
  if(res.publicRead&&status===200){const pathname=new URL(res.req.url,'http://localhost').pathname;if(needsPublicPayload(pathname))data=publicPayload(pathname,data);}
  res.writeHead(status, {
    "Content-Type": mime[".json"],
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(data));
};

async function body(req, limit = 1024 * 1024) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit)
      throw Object.assign(
        new Error(
          `O arquivo é grande demais. Limite: ${Math.round(limit / 1024 / 1024)} MB.`,
        ),
        { status: 413 },
      );
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw Object.assign(new Error("Envie um JSON válido."), { status: 400 });
  }
}

async function sendFile(res, absolute, options = {}) {
  const info = await stat(absolute);
  const range = res.req?.headers.range;
  let start=0, end=info.size-1;
  if(range){const match=/^bytes=(\d*)-(\d*)$/.exec(range);if(!match || (!match[1]&&!match[2])){res.writeHead(416,{"Content-Range":"bytes */"+info.size});res.end();return;}
    if(!match[1])start=Math.max(0,info.size-Number(match[2]));else{start=Number(match[1]);if(match[2])end=Math.min(end,Number(match[2]));}
    if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start>end||start>=info.size){res.writeHead(416,{"Content-Range":"bytes */"+info.size});res.end();return;}}
  res.writeHead(range?206:200, {
    "Accept-Ranges":"bytes",
    ...(range?{"Content-Range":"bytes "+start+"-"+end+"/"+info.size}:{}),
    "Content-Type":
      mime[path.extname(absolute).toLowerCase()] || "application/octet-stream",
    "Content-Length": end-start+1,
    "Cache-Control":
      options.attachment || path.extname(absolute).toLowerCase() === ".html" || path.basename(absolute)==='sw.js' || path.extname(absolute)==='.webmanifest'
        ? "no-store, max-age=0"
        : "private, max-age=3600",
    ...(options.attachment
      ? {
          "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(options.name||path.basename(absolute))}`,
        }
      : {}),
  });
  const stream = createReadStream(absolute,{start,end});
  res.once("close", () => stream.destroy());
  await new Promise((resolve, reject) => {stream.once("error", reject); res.once("finish", resolve); res.once("close", resolve); stream.pipe(res);});
}

/**
 * Raiz do acervo (pasta com livros/, quadrinhos/, idiomas/, _catalogo/ …).
 * `BIBLIOTECA_LIBRARY_ROOT` permite apontar para um disco de dados dedicado
 * (ex.: `<SUITE_DATA_ROOT>/biblioteca`); sem ela, mantém o padrão histórico:
 * a pasta acima do app. `safeFile` continua confinando o acesso a essa raiz.
 */
export function resolveLibraryRoot(env = process.env, appRoot = defaultAppRoot) {
  const configured = env.BIBLIOTECA_LIBRARY_ROOT?.trim();
  return configured ? path.resolve(configured) : path.resolve(appRoot, "..");
}

export async function createApp({
  libraryRoot = resolveLibraryRoot(),
  appRoot = defaultAppRoot,
  stateFile,
  readerStateFile,
  port = Number(process.env.PORT || 4317),
  dev = false,
  quiet = false,
  enableSync = false,
  syncPort = Number(process.env.BIBLIOTECA_SYNC_PORT || 4318),
  syncImplementation = process.env.BIBLIOTECA_KOSYNC_IMPLEMENTATION || "node",
  syncBinary = process.env.BIBLIOTECA_KOSYNC_BINARY || path.join(appRoot, "server-go/dist/kosync"),
  publicUrl = process.env.BIBLIOTECA_PUBLIC_URL,
  catalogFile = process.env.BIBLIOTECA_CATALOG_FILE,
  buildDir = process.env.BIBLIOTECA_BUILD_DIR || "dist",
} = {}) {
  const getCatalog = () =>
    readCatalogData(
      libraryRoot,
      catalogFile ? { canonicalPath: catalogFile } : {},
    );
  const publicAddress = publicUrl ? new URL(publicUrl).origin : null;
  const getBooks = async () => (await getCatalog()).books;
  const trackingFile = stateFile || path.join(appRoot, "data/estado.json");
  let store = new StateStore(trackingFile);
  const readerFile = readerStateFile ||
    (stateFile ? stateFile + ".leitura.json" : path.join(appRoot, "data/leitura.json"));
  const readerStore = new ReaderStore(readerFile);
  const audioLibrary = new AudioLibrary(appRoot, stateFile ? {dataRoot:path.join(path.dirname(stateFile),"audio"),qualityFile:stateFile+".audio-quality.json"} : {});
  const syncFile = (stateFile || path.join(appRoot, "data/estado.json")) + ".sync.json";
  let syncStore = new SyncStore(syncFile);
  const syncConfigFile = (stateFile || path.join(appRoot, "data/estado.json")) + ".sync-config.json";
  const syncConfig=enableSync?await ensureSyncConfig(syncConfigFile):null;
  const webSessions=syncConfig?.webAccess?new PasswordSessions(syncConfig.webAccess):null;
  let syncServer = null;
  let digestCache = { at:0, aliases:new Map(), bookIds:new Map(), files:new Map() };
  const resolveDocument = async id => {
    if(Date.now()-digestCache.at > 30000) {
      const aliases=new Map(),bookIds=new Map(),files=new Map();
      const downloads=await readDownloads(libraryRoot);
      for(const item of downloads) {
        const safe=await safeFile(libraryRoot,item.path,["livros","quadrinhos","idiomas"]);
        if(!safe)continue;
        const digests=await documentDigests(safe.absolutePath);
        aliases.set(digests.filename,digests.content);aliases.set(digests.content,digests.content);
        bookIds.set(digests.content,[...new Set([...(bookIds.get(digests.content)||[]),item.id])]);
        files.set(digests.content,[...(files.get(digests.content)||[]),item]);
      }
      digestCache={at:Date.now(),aliases,bookIds,files};
    }
    return digestCache.aliases.get(id) || id;
  };
  const xteink=new XteinkLibrary({libraryRoot,appRoot,stateFile:stateFile?stateFile+'.xteink.json':undefined,getBooks:async()=>enrichCatalog(libraryRoot,appRoot,await getBooks(),await store.read()),getSyncConfig:()=>ensureSyncConfig(syncConfigFile),publicUrl:publicAddress||'http://127.0.0.1:'+port});
  const resolveAsset = async ({ pathname, query = "" }) => {
    const search = new URLSearchParams(query);
    if (pathname.startsWith("/api/files/")) {
      const id = decodeURIComponent(pathname.slice("/api/files/".length));
      const books = await enrichCatalog(libraryRoot, appRoot, await getBooks(), await store.read());
      const book = books.find((item) => item.id === id);
      const index = Number(search.get("index") || 0);
      const file = Number.isInteger(index) && index >= 0 ? book?.files[index] : null;
      const safe = file && await safeFile(libraryRoot, file.path, ["livros", "quadrinhos", "idiomas"]);
      if (!safe) return { missing: "Arquivo local não encontrado." };
      return { relative: safe.relativePath, absolute: safe.absolutePath, attachment: !(file.format === "PDF" && search.get("inline") === "1") };
    }
    if (pathname.startsWith("/api/covers/")) {
      const id = decodeURIComponent(pathname.slice("/api/covers/".length));
      if (!(await getBooks()).some((book) => book.id === id)) return { missing: "Obra não encontrada." };
      const download = (await readDownloads(libraryRoot)).find((item) => item.id === id && item.coverPath);
      const cover = download && await safeFile(libraryRoot, download.coverPath, ["_catalogo/capas"]);
      return cover ? { relative: cover.relativePath, absolute: cover.absolutePath } : { missing: "Capa local não encontrada." };
    }
    if (/^\/api\/offline\/technical\/(?:all|epub|pdf)\.zip$/.test(pathname)) {
      const name = pathname.split("/").at(-1);
      const file = await safeFile(libraryRoot, "_catalogo/pacotes/biblioteca-zero-" + name, ["_catalogo/pacotes"]);
      return file ? { relative: file.relativePath, absolute: file.absolutePath, attachment: true } : { missing: "Pacote ainda não preparado." };
    }
    if (/^\/covers\/[a-z0-9-]+\.(?:jpg|png|webp)$/.test(pathname)) {
      const cover = await safeFile(appRoot, "public" + pathname, ["public/covers"]);
      return cover ? { relative: cover.relativePath, absolute: cover.absolutePath } : { missing: "Capa não encontrada." };
    }
    return { missing: "Página não encontrada." };
  };
  const sendResolvedAsset = async (res, pathname, query) => {
    const file = await resolveAsset({ pathname, query });
    if (file.missing) return json(res, 404, { error: file.missing });
    return sendFile(res, file.absolute, { attachment: file.attachment });
  };
  if (enableSync) {
    const onNativeProgress = async (value) => {
      const books = await getBooks();
      for (const id of digestCache.bookIds.get(value.document) || []) {
        const book = books.find((item) => item.id === id);
        const file = digestCache.files.get(value.document)?.find((item) => item.id === id);
        await applyNativeStatus(store, id, workStatusPercentage(file, value.percentage), book?.initialNotes || "");
      }
    };
    const options = {
      resolveDocument, onNativeProgress, port: syncPort,
      proxyTarget: port ? "http://127.0.0.1:" + port : undefined,
    };
    if (syncImplementation === "go") {
      syncServer = await startGoSyncServer({
        ...options, binary: syncBinary, stateFile: syncFile, configFile: syncConfigFile, trackingFile, readerFile,
        resolveAsset: async (request) => {
          const { relative, attachment, missing } = await resolveAsset(request);
          return { relative, attachment, missing };
        },
        catalogSummary: async () => {
          const catalog = await getCatalog();
          return { ...catalog, technicalGuide: catalog.technicalGuide || [] };
        },
        opdsCatalog: async ({ search }) => {
          if (search) return { publicURL: publicAddress };
          const books = await enrichCatalog(libraryRoot, appRoot, await getBooks(), { books: {} });
          return {
            publicURL: publicAddress,
            books: books.flatMap(({ id, title, author, language, description, cover, volume, files }) => {
              const index = files.findIndex((file) => file.format.toUpperCase() === "EPUB");
              return index < 0 ? [] : [{ id, title, author, language, description, cover: cover?.url, volume, index }];
            }),
          };
        },
        libraryRoot, appRoot, catalogFile, publicAddress, quiet,
      });
      syncStore = syncServer.syncStore;
      store = syncServer.trackingStore;
      readerStore.store = syncServer.readerStateStore;
    } else {
      if (syncImplementation !== "node") throw new Error("BIBLIOTECA_KOSYNC_IMPLEMENTATION deve ser node ou go.");
      syncServer = await startSyncServer({ ...options, store: syncStore, config: syncConfig });
    }
  }
  let vite;
  try {
    vite = dev
      ? await (
          await import("vite")
        ).createServer({
          root: appRoot,
          server: { middlewareMode: true },
          appType: "spa",
        })
      : null;
  } catch (error) {
    await syncServer?.close();
    throw error;
  }

  const server = http.createServer(async (req, res) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "same-origin");
    res.setHeader("X-Frame-Options", "DENY");
    try {
      const host = req.headers.host || "";
      if (!/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(host))
        return json(res, 403, {
          error: "Acesso permitido somente pelo endereço local.",
        });
      const origin = req.headers.origin;
      if (origin && ![`http://${host}`, `https://${host}`].includes(origin))
        return json(res, 403, { error: "Origem não autorizada." });
      const url = new URL(req.url, `http://${host}`);
      const route = url.pathname;
      if(route==="/simulador"||route.startsWith("/simulador/")||route.startsWith("/simulator-assets/"))for(const [key,value]of Object.entries(isolatedHeaders))res.setHeader(key,value);
      if(webSessions){
        const authenticated=webSessions.request(req)||req.headers['x-biblioteca-upstream']===syncConfig.webAccess.sessionKey;
        if(await webSessions.handle(req,res,route,authenticated))return;
        const publicRead=['GET','HEAD'].includes(req.method)&&(!route.startsWith('/api/')||publicApi(route));
        if(!authenticated&&!publicRead)return json(res,401,{error:'Confirme a senha para salvar ou acessar seus dados pessoais.'});
        res.publicRead=!authenticated;
      }
      if(handleSuiteDiscovery(req,res,route,{appRoot,version:readAppVersion(appRoot),publicUrl:publicAddress||undefined}))return;
      if(route==='/opds/search.xml'&&req.method==='GET'){res.writeHead(200,{'Content-Type':'application/opensearchdescription+xml; charset=utf-8','Cache-Control':'no-store'});return res.end(`<?xml version="1.0"?><OpenSearchDescription xmlns="http://a9.com/-/spec/opensearch/1.1/"><ShortName>Minha biblioteca</ShortName><Description>Buscar EPUBs por título e autoria</Description><Url type="application/atom+xml" template="${publicAddress||'http://'+host}/opds/epub?q={searchTerms}"/></OpenSearchDescription>`)}
      if(['/opds','/opds/epub'].includes(route)&&req.method==='GET'){const books=await enrichCatalog(libraryRoot,appRoot,await getBooks(),{books:{}});res.writeHead(200,{'Content-Type':'application/atom+xml;profile=opds-catalog;kind=acquisition; charset=utf-8','Cache-Control':'no-store'});return res.end(opdsFeed(books,new URL(req.url,publicAddress||'http://'+host)))}
      if(route==='/api/simulator'&&req.method==='GET')return json(res,200,await simulatorInfo(appRoot));
      if(route.startsWith('/simulator-assets/')&&['GET','HEAD'].includes(req.method)){const file=await simulatorAsset(appRoot,route.slice('/simulator-assets/'.length));if(!file)return json(res,404,{error:'Arquivo do simulador indisponível ou não conferido.'});return sendFile(res,file);}
      if(route==='/api/xteink/info'&&req.method==='GET')return json(res,200,await xteink.info());
      const fw=route.match(/^\/api\/xteink\/firmware\/(crossink|crosspoint)$/);
      if(fw&&req.method==='GET'){const item=(await xteink.info()).releases.find(f=>f.id===fw[1]);if(!item?.ready)return json(res,404,{error:'Firmware ainda não preparado ou checksum divergente.'});return sendFile(res,path.join(xteink.folder,'firmware',item.file),{attachment:true})}
      if(route==='/api/xteink'&&req.method==='GET'){const books=await getBooks(),progress=[];for(const value of Object.values((await syncStore.store.read()).books).sort((a,b)=>b.timestamp-a.timestamp).slice(0,100)){await resolveDocument(value.document);const ids=digestCache.bookIds.get(value.document)||[];progress.push({document:value.document,device:value.device,percentage:value.percentage,timestamp:value.timestamp,bookIds:ids,title:books.find(b=>ids.includes(b.id))?.title||null})}return json(res,200,{...await xteink.state(),progress})}
      if(route==='/api/xteink/profile'&&req.method==='PATCH')return json(res,200,await xteink.saveProfile(await body(req,8192)));
      if(route==='/api/xteink/probe'&&req.method==='POST'){const value=await body(req,4096);return json(res,200,await xteink.probe(value.address))}
      if(route==='/api/xteink/catalog'&&req.method==='POST'){const value=await body(req,4096);await xteink.probe(value.address);return json(res,200,await configureDeviceCatalog(value.address,(publicAddress||'http://'+host)+'/opds/epub'))}
      if(route==='/api/xteink/jobs'&&req.method==='POST')return json(res,202,{job:await xteink.start(await body(req,65536))});
      const removeJob=route.match(/^\/api\/xteink\/jobs\/([a-f0-9-]{36})$/);if(removeJob&&req.method==='DELETE')return json(res,200,await xteink.remove(removeJob[1]));
      const job=route.match(/^\/api\/xteink\/jobs\/([a-f0-9-]{36})\/(file|preview|cancel)$/);
      if(job&&req.method==='GET'&&job[2]!=='cancel')return sendFile(res,await xteink.output(job[1],job[2]),{attachment:job[2]==='file',name:(await xteink.state()).jobs.find(j=>j.id===job[1])?.filename});
      if(job&&req.method==='POST'&&job[2]==='cancel')return json(res,200,await xteink.cancel(job[1]));
      if(route === "/api/audio/samples" && req.method === "GET")return json(res,200,{samples:await audioLibrary.samples()});
      if(/^\/api\/audio\/samples\/(?:kokoro-dora|qwen-narrativa)\.wav$/.test(route)&&req.method==="GET"){
        const file=await safeFile(appRoot,"data/audio/samples/"+route.split("/").at(-1),["data/audio/samples"]);if(!file)return json(res,404,{error:"Amostra ainda não preparada."});return sendFile(res,file.absolutePath);
      }
      if(/^\/api\/audio\/voices\/(?:kokoro-dora|qwen-narrativa)$/.test(route)&&req.method==="POST"){
        const value=await body(req,1024);await audioLibrary.approve(route.split("/").at(-1),value.approved);return json(res,200,{samples:await audioLibrary.samples()});
      }
      if(/^\/api\/audio\/stream\/[a-f0-9]{64}\/(?:kokoro-dora|qwen-narrativa)\/\d+\.m4a$/.test(route)&&req.method==="GET"){
        const relative=route.slice("/api/audio/stream/".length);const file=await safeFile(audioLibrary.root,"books/"+relative,["books"]);if(!file)return json(res,404,{error:"Trecho ainda não gerado."});return sendFile(res,file.absolutePath);
      }
      if(route.startsWith("/api/audio/books/") && ["GET","POST"].includes(req.method)) {
        const id=decodeURIComponent(route.slice("/api/audio/books/".length));const index=Number(url.searchParams.get("index")||0);
        const books=await enrichCatalog(libraryRoot,appRoot,await getBooks(),await store.read());const book=books.find(b=>b.id===id);const file=Number.isInteger(index)&&index>=0?book?.files[index]:null;
        const safe=file?.format==="EPUB" && await safeFile(libraryRoot,file.path,["livros","quadrinhos","idiomas"]);if(!safe)return json(res,404,{error:"EPUB local necessário para preparar áudio."});
        const item=(await readDownloads(libraryRoot)).find(i=>i.id===id&&i.path===file.path);const fileKey=readerFileKey(file,item);const digests=await documentDigests(safe.absolutePath);
        const voice=url.searchParams.get("voice")||"kokoro-dora";
        if(req.method==="POST"){const value=await body(req,1024);return json(res,202,value.action === "align" ? await audioLibrary.align(file,safe.absolutePath,fileKey,voice,value.start) : await audioLibrary.prepare(file,safe.absolutePath,fileKey,voice,value.start));}
        return json(res,200,{...await audioLibrary.get(file,safe.absolutePath,fileKey,voice),progress:await syncStore.get(digests.content)});
      }
      if(route === "/api/sync/config" && req.method === "GET") {
        const config=await ensureSyncConfig(syncConfigFile);
        const state=await syncStore.store.read();
        return json(res,200,{username:config.username,password:config.password,enabled:Boolean(syncServer),remote:Boolean(publicAddress),addresses:publicAddress ? [publicAddress] : syncAddresses(syncServer?.port || syncPort),documents:Object.values(state.books).map(({device,device_id,timestamp})=>({device,device_id,timestamp})),instructions:"Use o mesmo arquivo nos aparelhos e comparação por conteúdo. Entre o leitor web e leitores nativos, a retomada é aproximada ao capítulo. O servidor precisa estar ligado e acessível."});
      }
      if(route === "/api/sync/backup" && req.method === "GET") {
        res.setHeader("Content-Disposition",'attachment; filename="progresso-dispositivos.json"');return json(res,200,await syncStore.store.read());
      }
      if(route.startsWith("/api/sync/books/") && ["GET","POST"].includes(req.method)) {
        const id=decodeURIComponent(route.slice("/api/sync/books/".length));const index=Number(url.searchParams.get("index")||0);
        const books=await enrichCatalog(libraryRoot,appRoot,await getBooks(),await store.read());const book=books.find(b=>b.id===id);const file=Number.isInteger(index)&&index>=0?book?.files[index]:null;
        const safe=file && await safeFile(libraryRoot,file.path,["livros","quadrinhos","idiomas"]);
        if(!safe)return json(res,404,{error:"Arquivo local não encontrado."});
        const digests=await documentDigests(safe.absolutePath);
        if(req.method==="GET")return json(res,200,{document:digests.content,progress:await syncStore.get(digests.content)});
        const value=await body(req,16384);
        if(!Number.isInteger(value.spineIndex)||value.spineIndex<0||value.spineIndex>20000||typeof value.percentage!=="number"||!Number.isFinite(value.percentage)||value.percentage<0||value.percentage>1)return json(res,400,{error:"Posição de leitura inválida."});
        const packet=await syncStore.put({...(value.charOffset != null ? {locator:{spineIndex:value.spineIndex,charOffset:value.charOffset}} : {}),document:digests.content,progress:"/body/DocFragment["+(value.spineIndex+1)+"]/body",percentage:value.percentage,device:value.medium==="audio"?"Audiobook":"Leitor web",device_id:value.medium==="audio"?"biblioteca-audio":"biblioteca-web"});
        return json(res,200,{progress:packet});
      }
      if (/^\/api\/offline\/technical\/(?:all|epub|pdf)\.zip$/.test(route) && req.method === "GET")
        return sendResolvedAsset(res, route, url.search);
      if (route === "/api/reader/settings" && req.method === "PATCH") {
        const {expectedUpdatedAt,clientMutationId,...patch}=await body(req);
        const state = await readerStore.settings(patch,{...(expectedUpdatedAt!==undefined?{expectedUpdatedAt}:{}),clientMutationId});
        return json(res, 200, { savedAt: state.settingsUpdatedAt });
      }
      if (route === "/api/reader/backup" && req.method === "GET") {
        res.setHeader(
          "Content-Disposition",
          'attachment; filename="minhas-leituras-backup.json"',
        );
        return json(res, 200, await readerStore.backup());
      }
      if (route === "/api/reader/backup" && req.method === "PUT") {
        const state = await readerStore.restore(
          await body(req, 20 * 1024 * 1024),
          new Set((await getBooks()).map((book) => book.id)),
        );
        return json(res, 200, { savedAt: state.updatedAt });
      }
      if (
        route.startsWith("/api/reader/books/") &&
        ["GET", "PATCH"].includes(req.method)
      ) {
        const id = decodeURIComponent(route.slice("/api/reader/books/".length));
        const index = Number(url.searchParams.get("index") || 0);
        const books = await enrichCatalog(
          libraryRoot,
          appRoot,
          await getBooks(),
          await store.read(),
        );
        const book = books.find((record) => record.id === id);
        const file =
          Number.isInteger(index) && index >= 0 ? book?.files[index] : null;
        if (!file || file.format !== "EPUB")
          return json(res, 404, {
            error: "EPUB local não encontrado para leitura.",
          });
        const manifestItem = (await readDownloads(libraryRoot)).find(
          (item) => item.id === id && item.path === file.path,
        );
        const fileKey = readerFileKey(file, manifestItem);
        if (req.method === "GET") {
          const safe=await safeFile(libraryRoot,file.path,["livros","quadrinhos","idiomas"]);const digests=await documentDigests(safe.absolutePath);
          return json(res,200,{...await readerStore.get(id,fileKey),shared:await syncStore.get(digests.content)});
        }
        if (url.searchParams.get("fileKey") !== fileKey)
          return json(res, 409, {
            error: "O arquivo mudou. Feche e abra o leitor novamente.",
          });
        const action=await body(req);
        let shared;
        if(action.type==='position'&&action.share===true&&Object.hasOwn(action,'expectedSharedTimestamp')){
          const safe=await safeFile(libraryRoot,file.path,['livros','quadrinhos','idiomas']);const digests=await documentDigests(safe.absolutePath);const current=await syncStore.get(digests.content);
          if(!(action.clientMutationId&&current?.lastMutationId===action.clientMutationId)&&action.expectedSharedTimestamp!==(current?.timestamp??null))throw Object.assign(new Error('O progresso mudou em outro aparelho. Revise antes de sincronizar.'),{status:409,current:{...(await readerStore.get(id,fileKey)).reading,sharedTimestamp:current?.timestamp??null}});
        }
        const state = await readerStore.change(id, fileKey, action);
        if(action.type==="position" && action.share===true && Number.isInteger(action.value.spineIndex)) {
          const safe=await safeFile(libraryRoot,file.path,["livros","quadrinhos","idiomas"]);const digests=await documentDigests(safe.absolutePath);const value=action.value;
          shared=await syncStore.put({document:digests.content,progress:"/body/DocFragment["+(value.spineIndex+1)+"]/body",percentage:value.percentage,device:"Leitor web",device_id:"biblioteca-web",...(Number.isInteger(value.charOffset)?{locator:{spineIndex:value.spineIndex,charOffset:value.charOffset}}:{})},{...(Object.hasOwn(action,'expectedSharedTimestamp')?{expectedTimestamp:action.expectedSharedTimestamp}:{}),clientMutationId:action.clientMutationId});
        }
        return json(res, 200, { savedAt: state.books[id+':'+fileKey].updatedAt,reading:state.books[id+':'+fileKey],...(shared?{shared}:{}) });
      }
      if (route === "/api/catalog" && req.method === "GET") {
        const [catalog, state] = await Promise.all([
          getCatalog(),
          store.read(),
        ]);
        return json(res, 200, {
          books: await enrichCatalog(
            libraryRoot,
            appRoot,
            catalog.books,
            state,
          ),
          routes: catalog.routes,
          volumeGroups: catalog.volumeGroups,
          technicalGuide: catalog.technicalGuide || [],
          offline: await readFile(path.join(appRoot,"data/zero-offline-packages.json"),"utf8").then(JSON.parse).catch(()=>null),
          syncedAt: new Date().toISOString(),
          savedAt: state.updatedAt,
        });
      }
      if (route.startsWith("/api/books/") && req.method === "PATCH") {
        const id = decodeURIComponent(route.slice("/api/books/".length));
        const book=(await getBooks()).find((book)=>book.id===id);
        if (!book)
          return json(res, 404, { error: "Obra não encontrada." });
        return json(res,200,await updateBookProgress(store,id,await body(req),book.initialNotes||''));
      }
      if (route === "/api/backup" && req.method === "GET") {
        res.setHeader(
          "Content-Disposition",
          'attachment; filename="minha-biblioteca-backup.json"',
        );
        return json(res, 200, await store.read());
      }
      if (route === "/api/backup" && req.method === "PUT") {
        const ids = new Set((await getBooks()).map((book) => book.id));
        const imported = validateBackup(await body(req), ids);
        const next = await store.update(() => imported);
        return json(res, 200, {
          savedAt: next.updatedAt,
          count: Object.keys(next.books).length,
        });
      }
      if (
        req.method === "GET" &&
        (route.startsWith("/api/files/") || route.startsWith("/api/covers/") || /^\/covers\/[a-z0-9-]+\.(?:jpg|png|webp)$/.test(route))
      ) return sendResolvedAsset(res, route, url.search);
      if (route.startsWith("/api/"))
        return json(res, 404, { error: "Página não encontrada." });
      if (!["GET", "HEAD"].includes(req.method))
        return json(res, 405, { error: "Método não permitido." });
      if (vite)
        return vite.middlewares(req, res, () =>
          json(res, 404, { error: "Página não encontrada." }),
        );
      const dist = await realpath(path.resolve(appRoot, buildDir));
      let requested = path.resolve(dist, "." + decodeURIComponent(route));
      if (!requested.startsWith(dist + path.sep) && requested !== dist)
        return json(res, 403, { error: "Caminho não autorizado." });
      if (!path.extname(requested)) requested = path.join(dist, "index.html");
      const resolved = await realpath(requested).catch(() => null);
      if (!resolved || !resolved.startsWith(dist + path.sep))
        return json(res, 404, { error: "Arquivo não encontrado." });
      return sendFile(res, resolved);
    } catch (error) {
      if (!res.headersSent)
        json(
          res,
          error.status ||
            (/status|notas|backup|acompanhamento|JSON/i.test(error.message)
              ? 400
              : 500),
          { error: error.message || "Não foi possível concluir a operação.",...(error.status===409?{current:error.current??null}:{}) },
        );
      else res.destroy();
    }
  });
  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", resolve);
    });
  } catch (error) {
    await syncServer?.close();
    await vite?.close();
    throw error;
  }
  const url = `http://127.0.0.1:${server.address().port}`;
  if (!quiet) console.log(`Minha biblioteca disponível em ${url}`);
  return {
    server,
    store,
    readerStore,
    syncPort: syncServer?.port,
    url,
    close: async () => {
      await xteink.close();
      await vite?.close();
      await syncServer?.close();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  createApp({ dev: process.argv.includes("--dev"), enableSync: true }).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
