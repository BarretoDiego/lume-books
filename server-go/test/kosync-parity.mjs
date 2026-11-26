import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { documentDigests, startSyncServer, SyncStore } from "../../server/sync.mjs";
import { passwordConfiguration, PasswordSessions } from "../../server/web-auth.mjs";

const md5 = (value) => createHash("md5").update(value).digest("hex");

test("Go KOSync reproduces native sync, state projection and the authenticated web gateway", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "lume-go-kosync-"));
  t.after(() => rmSync(dir, {recursive:true,force:true}));
  const bin = join(dir,"kosync");
  execFileSync("go",["build","-o",bin,"./cmd/kosync"],{
    cwd:fileURLToPath(new URL("../",import.meta.url)),stdio:"inherit",
  });
  const state = join(dir,"estado.json");
  const syncPath = state + ".sync.json";
  const cfg = {
    version:1,username:"fixture-reader",password:"synthetic-native-password",
    webAccess:await passwordConfiguration("synthetic-web-password"),
  };
  writeFileSync(state+".sync-config.json",JSON.stringify(cfg),{mode:0o600});
  mkdirSync(join(dir,"livros"));
  mkdirSync(join(dir,"_catalogo"));
  const bookPath = join(dir,"livros","Livro de teste.epub");
  const book = Buffer.alloc(32768);
  for (let i=0;i<book.length;i++) book[i]=i%241;
  writeFileSync(bookPath,book);
  const sums = await documentDigests(bookPath);
  writeFileSync(join(dir,"_catalogo","downloads.json"),JSON.stringify({
    items:[{id:"v1-1",path:"livros/Livro de teste.epub",sourceCoverage:"partial",quality:{conversionKind:"pdf-to-epub"}}],
  }));
  writeFileSync(join(dir,"_catalogo","biblioteca-unificada.json"),JSON.stringify({
    version:1,books:[{id:"v1-1",initialNotes:"Notas iniciais"}],
  }));
  const position = {
    document:sums.filename,progress:"/body/DocFragment[2]/body",percentage:0,
    device:"KOReader",device_id:"fixture",
  };
  const headers={"x-auth-user":cfg.username,"x-auth-key":md5(cfg.password),"content-type":"application/json"};
  const put=(base,value)=>fetch(base+"/syncs/progress",{method:"PUT",headers,body:JSON.stringify(value)});
  const parse=async (base,path,options={})=>{
    const res=await fetch(base+path,{redirect:"manual",...options});
    return [res,await res.json()];
  };

  const legacy=await startSyncServer({store:new SyncStore(syncPath),config:cfg,
    resolveDocument:async(id)=>id===sums.filename?sums.content:id,port:0,host:"127.0.0.1"});
  let saved;
  try {
    saved=await (await put(`http://127.0.0.1:${legacy.port}`,position)).json();
    assert.equal(saved.document,sums.content);
  } finally { await legacy.close(); }
  const before=JSON.parse(readFileSync(syncPath,"utf8"));
  before.extraMetadata={future:"preserved"};
  writeFileSync(syncPath,JSON.stringify(before));
  const upstream=http.createServer((req,res)=>{
    res.setHeader("Content-Type","application/json");
    if (req.url==="/api/catalog"){
      res.end(JSON.stringify({savedAt:"private saved timestamp",books:[{
        id:"v1-1",notes:"private notes",ownedPhysical:true,acquisitionStatus:"owned",
        status:"reading",filePresent:true,
      }],upstream:req.headers["x-biblioteca-upstream"]===cfg.webAccess.sessionKey,
      sawAuthorization:!!req.headers.authorization,sawRange:!!req.headers.range}));
      return;
    }
    if(req.url==="/api/audio/books/v1-1"){
      res.end(JSON.stringify({progress:{status:"private"},job:{id:"private"},book:"public"}));
      return;
    }
    res.end(JSON.stringify({upstream:req.headers["x-biblioteca-upstream"]===cfg.webAccess.sessionKey}));
  });
  upstream.listen(0,"127.0.0.1");
  await once(upstream,"listening");
  t.after(()=>new Promise((resolve)=>upstream.close(resolve)));

  const run=async (validate)=>{
    const proc=spawn(bin,[],{env:{...process.env,BIBLIOTECA_SYNC_PORT:"0",BIBLIOTECA_KOSYNC_HOST:"127.0.0.1",
      BIBLIOTECA_STATE_FILE:state,BIBLIOTECA_LIBRARY_ROOT:dir,
      BIBLIOTECA_KOSYNC_PROXY:`http://127.0.0.1:${upstream.address().port}`}});
    const exited=once(proc,"exit");
    try{
      const [line]=await Promise.race([once(proc.stderr,"data"),exited.then(([code])=>{throw new Error(`Go KOSync exited ${code}`);})]);
      const base=String(line).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
      assert.ok(base,String(line));
      await validate(base);
    }finally{proc.kill("SIGTERM");await exited;}
  };
  await run(async(base)=>{
    const [health,healthBody]=await parse(base,"/api/healthcheck");
    assert.equal(health.headers.get("content-type"),"application/vnd.koreader.v1+json");
    assert.equal(health.headers.get("cache-control"),"no-store");
    assert.deepEqual(healthBody,{state:"OK"});
    assert.equal((await parse(base,"/users/create",{method:"POST"}))[1].code,2005);
    const [, positionBefore]=await parse(base,`/api/syncs/progress/${sums.filename}`,{headers});
    assert.equal(positionBefore.document,sums.filename);
    assert.equal(positionBefore.timestamp,saved.timestamp);
    for (const patch of [
      {document:123},{locator:{spineIndex:1.5,charOffset:0}},{locator:{spineIndex:null,charOffset:0}},
      {device_id:"x".repeat(129)},{progress:"😀".repeat(2049)},{percentage:-0.1},
    ]){
      const reply=await put(base,{...position,...patch});
      assert.equal(reply.status,400);
      assert.equal((await reply.json()).code,2003);
    }
    assert.equal((await put(base,{...position,unused:"x".repeat(16_384)})).status,413);
    assert.equal((await fetch(base+"/syncs/progress/unknown",{headers}).then((r)=>r.json())).document,undefined);
    const ack=await (await put(base,{...position,percentage:1,locator:{spineIndex:3,charOffset:17}})).json();
    assert.equal(ack.document,sums.content);
    assert.ok(ack.timestamp>saved.timestamp);
    const books=JSON.parse(readFileSync(state,"utf8")).books;
    assert.equal(books["v1-1"].status,"reading");
    assert.equal(books["v1-1"].notes,"Notas iniciais");
    const persisted=JSON.parse(readFileSync(syncPath,"utf8"));
    assert.equal(persisted.books[sums.content].locator.charOffset,17);
    assert.deepEqual(persisted.extraMetadata,before.extraMetadata);

    const [publicRes,data]=await parse(base,"/api/catalog",{headers:{
      "X-Biblioteca-Upstream":cfg.webAccess.sessionKey, "Range":"bytes=0-30",
    }});
    assert.equal(publicRes.status,200);
    assert.match(publicRes.headers.get("vary"),/Authorization, Cookie/);
    assert.equal(data.upstream,false);
    assert.equal(data.sawRange,false);
    assert.equal(data.savedAt,null);
    assert.equal(data.books[0].status,"downloaded");
    assert.equal(data.books[0].notes,"");
    assert.equal(data.books[0].ownedPhysical,undefined);
    assert.equal((await parse(base,"/api/audio/books/v1-1"))[1].job,null);
    assert.equal((await fetch(base+"/api/sync/config")).status,403);
    assert.equal((await fetch(base+"/api/catalog",{headers:{Origin:"https://outside.example"}})).status,403);

    const legacySession=new PasswordSessions(cfg.webAccess);
    const nodeCookie=await legacySession.login("synthetic-web-password");
    const authData=(await parse(base,"/api/catalog",{headers:{Cookie:`biblioteca_session=${nodeCookie}`}}))[1];
    assert.equal(authData.books[0].notes,"private notes");
    assert.equal(authData.upstream,true);
    assert.equal(authData.sawAuthorization,false);
    const [login,loginBody]=await parse(base,"/api/session",{method:"POST",headers:{"content-type":"application/json"},
      body:JSON.stringify({password:"synthetic-web-password"})});
    assert.equal(login.status,200);
    assert.equal(loginBody.canWrite,true);
    const cookie=login.headers.get("set-cookie");
    assert.match(cookie,/HttpOnly; SameSite=Strict/);
    const goToken=cookie.split(";")[0].split("=")[1];
    assert.ok(legacySession.valid(goToken));
    assert.equal((await parse(base,"/api/access",{headers:{Cookie:cookie.split(";")[0]}}))[1].canWrite,true);
    assert.equal((await fetch(base+"/admin",{redirect:"manual",headers:{Authorization:"Basic "+Buffer.from(cfg.username+":"+cfg.password).toString("base64")}})).status,303);

    for(let i=0;i<20;i++){
      assert.equal((await fetch(base+"/users/auth",{headers:{...headers,"x-auth-key":"invalid"}})).status,401);
    }
    assert.equal((await fetch(base+"/users/auth",{headers})).status,429);
  });
  await run(async(base)=>{
    const oldState=new SyncStore(syncPath);
    assert.equal((await oldState.get(sums.content)).locator.charOffset,17);
    const [auth]=await parse(base,"/users/auth",{headers});
    assert.equal(auth.status,200);
    const [progress]=await parse(base,`/syncs/progress/${sums.filename}`,{headers});
    assert.equal(progress.status,200);
  });
});
