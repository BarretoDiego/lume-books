import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createApp } from "../../server/index.mjs";
import { ReaderStore } from "../../server/reader.mjs";
import { StateStore, updateBookProgress } from "../../server/state.mjs";
import { documentDigests } from "../../server/sync.mjs";
import { writeLegacyLibrary } from "../../server/test-fixtures/legacy-library.mjs";
import { passwordConfiguration, PasswordSessions } from "../../server/web-auth.mjs";

test("web hub and native readers share the Go KOSync writer through the opt-in runtime", async (t) => {
  const dir = mkdtempSync(join(tmpdir(),"lume-kosync-hub-"));
  const bin = join(dir,"kosync");
  let app;
  t.after(async()=>{
    await app?.close();
    rmSync(dir,{recursive:true,force:true});
  });
  execFileSync("go",["build","-o",bin,"./cmd/kosync"],{
    cwd:fileURLToPath(new URL("../",import.meta.url)),stdio:"inherit",
  });
  await writeLegacyLibrary(dir);
  mkdirSync(join(dir,"livros"));
  const file=join(dir,"livros","Contos de teste.epub");
  writeFileSync(file,Buffer.alloc(1600,65));
  const fingerprints=await documentDigests(file);
  writeFileSync(join(dir,"_catalogo","downloads.json"),JSON.stringify({
    items:[{id:"v1-1",path:"livros/Contos de teste.epub"}],
  }));
  const state=join(dir,"estado.json");
  const config={
    version:1,username:"fixture-books",password:"synthetic-kosync-hub",
    webAccess:await passwordConfiguration("fixture-web-password"),
  };
  writeFileSync(state+".sync-config.json",JSON.stringify(config),{mode:0o600});
  const holder=http.createServer();
  holder.listen(0,"127.0.0.1");
  await once(holder,"listening");
  const port=holder.address().port;
  await new Promise((resolve)=>holder.close(resolve));
  app=await createApp({
    libraryRoot:dir,stateFile:state,port,syncPort:0,syncImplementation:"go",syncBinary:bin,enableSync:true,quiet:true,
  });
  const basic="Basic "+Buffer.from(config.username+":"+config.password).toString("base64");
  const Cookie=`biblioteca_session=${await new PasswordSessions(config.webAccess).login("fixture-web-password")}`;
  const syncConfig=await fetch(app.url+"/api/sync/config",{headers:{Cookie}}).then((res)=>res.json());
  assert.equal(syncConfig.enabled,true);
  const syncPort=app.syncPort ?? syncConfig.addresses[0]?.split(":").at(-1);
  assert.ok(syncPort);
  const base=`http://127.0.0.1:${syncPort}`;
  const native={
    "x-auth-user":config.username,
    "x-auth-key":createHash("md5").update(config.password).digest("hex"),
    "content-type":"application/json",
  };
  const online=(path,options={})=>fetch(base+path,{...options,headers:{Authorization:basic,...options.headers}});
  const unauthenticated=await fetch(base+"/api/sync/books/v1-1",{method:"POST",body:JSON.stringify({spineIndex:0,percentage:0.1})});
  assert.equal(unauthenticated.status,403);
  const web=await online("/api/sync/books/v1-1",{
    method:"POST",headers:{"content-type":"application/json"},
    body:JSON.stringify({spineIndex:2,charOffset:42,percentage:0.2}),
  });
  assert.equal(web.status,200);
  const savedWeb=(await web.json()).progress;
  const readFromReader=await fetch(base+"/syncs/progress/"+fingerprints.filename,{headers:native}).then((res)=>res.json());
  assert.equal(readFromReader.document,fingerprints.filename);
  assert.equal(readFromReader.timestamp,savedWeb.timestamp);
  assert.deepEqual(readFromReader.locator,{spineIndex:2,charOffset:42});
  const invalidWeb=await online("/api/sync/books/v1-1",{
    method:"POST",headers:{"content-type":"application/json"},
    body:JSON.stringify({spineIndex:20001,percentage:0.2}),
  });
  assert.equal(invalidWeb.status,400);
  assert.equal((await invalidWeb.json()).error,"Posição de leitura inválida.");
  const audioWeb=await online("/api/sync/books/v1-1",{
    method:"POST",headers:{"content-type":"application/json"},
    body:JSON.stringify({spineIndex:0,percentage:0.1,medium:"audio"}),
  });
  assert.equal(audioWeb.status,200);
  assert.equal((await audioWeb.json()).progress.device_id,"biblioteca-audio");
  const reading=await fetch(base+"/api/syncs/progress",{
    method:"PUT",headers:native,body:JSON.stringify({document:fingerprints.filename,progress:"/body/DocFragment[4]/body",
      percentage:0.6,device:"KOReader",device_id:"fixture-native"}),
  });
  assert.equal(reading.status,200);
  assert.equal((await reading.json()).document,fingerprints.content);
  const webRead=await online("/api/sync/books/v1-1").then((res)=>res.json());
  assert.equal(webRead.progress.device,"KOReader");
  assert.equal(webRead.progress.percentage,0.6);
  const backup=await online("/api/sync/backup").then((res)=>res.json());
  assert.equal(backup.books[fingerprints.content].device_id,"fixture-native");
  assert.equal(JSON.parse(readFileSync(state,"utf8")).books["v1-1"].status,"reading");
  const [goCatalog, nodeCatalog] = await Promise.all([
    online("/api/catalog").then((res)=>res.json()),
    fetch(app.url+"/api/catalog",{headers:{Cookie}}).then((res)=>res.json()),
  ]);
  delete goCatalog.syncedAt;
  delete nodeCatalog.syncedAt;
  assert.deepEqual(goCatalog,nodeCatalog);
  const publicCatalog = await fetch(base+"/api/catalog").then((res)=>res.json());
  assert.equal(publicCatalog.savedAt,null);
  assert.equal(publicCatalog.books.find((book)=>book.id==="v1-1").status,"downloaded");
  assert.equal(publicCatalog.books.find((book)=>book.id==="v1-1").notes,"");
  const trackingPath="/api/backup";
  const [goBackup, nodeBackup] = await Promise.all([online(trackingPath), fetch(app.url+trackingPath,{headers:{Cookie}})]);
  assert.equal(goBackup.status,200);
  assert.equal(goBackup.headers.get("content-disposition"),nodeBackup.headers.get("content-disposition"));
  assert.deepEqual(await goBackup.json(),await nodeBackup.json());
  assert.equal(await fetch(base+trackingPath).then((res)=>res.status),403);
  const publicRead=await fetch(base+"/api/sync/books/v1-1").then((res)=>res.json());
  assert.equal(publicRead.progress,null);
  assert.equal(publicRead.document,fingerprints.content);
  const readPath="/api/sync/books/v1-1";
  const candidate=await online(readPath).then((res)=>res.json());
  const legacy=await fetch(app.url+readPath,{headers:{Cookie}}).then((res)=>res.json());
  assert.deepEqual(candidate,legacy);
  assert.equal(candidate.progress.device_id,"fixture-native");
  assert.equal(await online(readPath+"?index=1").then((res)=>res.status),404);
  assert.equal(await fetch(base+"/api/sync/backup").then((res)=>res.status),403);
  for (const path of ["/opds/epub", "/opds?lang=pt-BR&q=papéis", "/opds/epub?section=hq", "/opds/search.xml"]) {
    const [candidate, legacy] = await Promise.all([fetch(base+path), fetch(app.url+path)]);
    assert.equal(candidate.status, 200);
    assert.equal(candidate.headers.get("content-type"), legacy.headers.get("content-type"));
    assert.equal(candidate.headers.get("cache-control"), "no-store");
    const [xml, reference] = await Promise.all([candidate.text(), legacy.text()]);
    assert.equal(xml.replaceAll(base, app.url), reference);
    if (path === "/opds/epub") assert.match(xml, /application\/epub\+zip/);
  }
  const fileResponse=await fetch(base+"/api/files/v1-1",{headers:{Range:"bytes=0-2"}});
  assert.equal(fileResponse.status,206);
  assert.equal(await fileResponse.text(),"AAA");
  assert.equal(fileResponse.headers.get("content-range"),"bytes 0-2/1600");
  assert.equal(fileResponse.headers.get("cache-control"),"no-store, max-age=0");
  assert.equal(fileResponse.headers.get("content-disposition"),"attachment; filename*=UTF-8''Contos%20de%20teste.epub");
  const suffix=await fetch(base+"/api/files/v1-1",{headers:{Range:"bytes=-2"}});
  assert.equal(suffix.status,206);
  assert.equal(suffix.headers.get("content-range"),"bytes 1598-1599/1600");
  assert.equal(await suffix.text(),"AA");
  const invalid=await fetch(base+"/api/files/v1-1",{headers:{Range:"bytes=1600-"}});
  assert.equal(invalid.status,416);
  assert.equal(invalid.headers.get("content-range"),"bytes */1600");
  const canonical = {
    version: 1,
    books: [
      { id: "v1-1", volume: 1, title: "Contos de teste", author: "Autora de Teste", initialNotes: "nota inicial" },
      { id: "v2-5", volume: 2, title: "Livro em língua estrangeira", author: "Autor de Teste", language: "en", sourceVolume: 3 },
      { id: "hq-1", volume: "hq", title: "Quadrinho", author: "Artista", aliases: ["Hq"] },
    ],
    sourceMappings: [{id:"hq-1", sourceId:"hq-antigo", title:"Título alternativo"}],
    volumeMemberships: {"hq-1":[3]},
    volumeDefinitions: [{volume:3,label:"Terceiro volume",subtitle:"Livros e quadrinhos"}],
    routes: [
      {id:"nordeste",title:" Percurso Nordeste ",bookIds:["v1-1","v2-5"],stages:[
        {order:2,title:" Etapa posterior ",bookIds:["v2-5"],rationale:" Ensaio "},
        {order:1,title:" Etapa inicial ",bookIds:["v1-1"]},
      ]},
      {id:"outro",title:"Não aparece"},
    ],
    technicalGuide: [{title:"Referências"}],
  };
  writeFileSync(join(dir,"_catalogo","biblioteca-unificada.json"),JSON.stringify(canonical));
  writeFileSync(join(dir,"livros","Autor de Teste - Livro em língua estrangeira.pdf"),"PDF fixture");
  writeFileSync(join(dir,"_catalogo","importados-web.json"),JSON.stringify({
    books:[{id:"v4-8",volume:4,title:"Importado",author:"Autor"}],
    items:[{id:"v1-1",path:"livros/Contos de teste.epub",language:"pt-BR",edition:{publisher:"Editora",year:2026},sourceUrl:"https://example.test/epub"}],
  }));
  writeFileSync(join(dir,"_catalogo","downloads.json"),JSON.stringify({items:[]}));
  const [canonicalGo, canonicalNode] = await Promise.all([
    online("/api/catalog").then((res)=>res.json()),
    fetch(app.url+"/api/catalog",{headers:{Cookie}}).then((res)=>res.json()),
  ]);
  delete canonicalGo.syncedAt;
  delete canonicalNode.syncedAt;
  assert.deepEqual(canonicalGo,canonicalNode);
  assert.equal(canonicalGo.books.find((book)=>book.id==="v1-1").files[0].edition,"Editora · 2026");
  assert.equal(canonicalGo.books.find((book)=>book.id==="v2-5").files[0].format,"PDF");
  assert.ok(canonicalGo.books.some((book)=>book.id==="v4-8"));
  assert.deepEqual(canonicalGo.books.find((book)=>book.id==="hq-1").aliases,["Hq","hq-antigo","Título alternativo"]);
  assert.equal(canonicalGo.volumeGroups.find((group)=>group.volume===3).comicCount,1);
  assert.deepEqual(canonicalGo.routes[0].stages.map((stage)=>stage.title),["Etapa inicial","Etapa posterior"]);
  const readerPath="/api/reader/books/v1-1";
  const reader=await online(readerPath).then((res)=>res.json());
  assert.match(reader.fileKey,/^[a-f0-9]{64}$/);
  const digestPath=readerPath+"?fileKey="+reader.fileKey;
  const annotation={type:"highlight",id:"fixture-note",cfi:"epubcfi(/6/4!/4/2/1:0)",label:"Trecho",note:"Anotação"};
  const readerChange=(path,method,value)=>online(path,{method,headers:{"Content-Type":"application/json"},body:JSON.stringify(value)});
  const [settings, added]=await Promise.all([
    readerChange("/api/reader/settings","PATCH",{fontSize:24,theme:"night"}),
    readerChange(digestPath,"PATCH",{type:"upsert",value:annotation,clientMutationId:"fixture-reader-0001"}),
  ]);
  assert.equal(settings.status,200);
  assert.equal(added.status,200);
  const readerStore=new ReaderStore(state+".leitura.json");
  const stored=await readerStore.get("v1-1",reader.fileKey);
  assert.equal(stored.settings.fontSize,24);
  assert.equal(stored.settings.theme,"night");
  assert.equal(stored.reading.annotations[0].note,"Anotação");
  const backupReader=await online("/api/reader/backup").then((res)=>res.json());
  assert.deepEqual(backupReader,await readerStore.backup());
  const erased=await readerChange(digestPath,"PATCH",{type:"remove",id:annotation.id});
  assert.equal(erased.status,200);
  assert.equal((await readerStore.get("v1-1",reader.fileKey)).reading.annotations.length,0);
  assert.equal((await readerChange("/api/reader/backup","PUT",backupReader)).status,200);
  assert.equal((await readerStore.get("v1-1",reader.fileKey)).reading.annotations.length,1);
  const mutation = {status:"reading",notes:"Nota preservada",clientMutationId:"fixture-tracking-0001",expectedUpdatedAt:null};
  const patchBook=(id, value)=>online("/api/books/"+id,{
    method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify(value),
  });
  const legacyTracking=new StateStore(join(dir,"legacy-tracking.json"));
  const [edited, other]=await Promise.all([
    patchBook("v2-5",mutation),
    patchBook("v4-8",{status:"owned",notes:"Acervo importado"}),
  ]);
  assert.equal(edited.status,200);
  assert.equal(other.status,200);
  const result=await edited.json();
  const expected=await updateBookProgress(legacyTracking,"v2-5",mutation);
  assert.deepEqual({...result.progress,updatedAt:null},{...expected.progress,updatedAt:null});
  const retried=await patchBook("v2-5",mutation).then((res)=>res.json());
  assert.deepEqual(retried,result);
  const stale=await patchBook("v2-5",{notes:"Sobrescrita proibida",expectedUpdatedAt:null});
  assert.equal(stale.status,409);
  assert.equal((await stale.json()).current.notes,"Nota preservada");
  const rejectedRestore=await online("/api/backup",{
    method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify({version:1,books:{"v1-999":{status:"read",notes:"inválido"}}}),
  });
  assert.equal(rejectedRestore.status,400);
  const stateBeforeRestore=JSON.parse(readFileSync(state,"utf8"));
  assert.equal(stateBeforeRestore.books["v2-5"].notes,"Nota preservada");
  assert.equal(stateBeforeRestore.books["v4-8"].notes,"Acervo importado");
  const restore=await online("/api/backup",{
    method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify({version:1,books:{"v2-5":{status:"read",notes:"Restauração"}}}),
  });
  assert.equal(restore.status,200);
  assert.equal((await restore.json()).count,1);
  const reopened=await new StateStore(state).read();
  assert.deepEqual(Object.keys(reopened.books),["v2-5"]);
  assert.equal(reopened.books["v2-5"].notes,"Restauração");
  await app.close();
  app=undefined;
  await assert.rejects(fetch(base+"/healthcheck"));
});
