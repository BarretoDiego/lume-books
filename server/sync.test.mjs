import test from 'node:test';import assert from 'node:assert/strict';import {mkdtemp,writeFile,rm} from 'node:fs/promises';import os from 'node:os';import path from 'node:path';import {createHash} from 'node:crypto';import {documentDigests,SyncStore,startSyncServer,validateSyncProgress,ensureSyncConfig} from './sync.mjs';
import { createApp } from "./test-fixtures/server.mjs";
test('hosted sync setup advertises the HTTPS domain instead of private network addresses', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'hosted-sync-'));
  let app;
  try {
    app = await createApp({ stateFile: path.join(root, 'estado.json'), port: 0, quiet: true, publicUrl: 'https://books.example.test' });
    const response = await fetch(app.url + '/api/sync/config');
    assert.equal(response.status, 200);
    const config = await response.json();
    assert.equal(config.remote, true);
    assert.deepEqual(config.addresses, ['https://books.example.test']);
    assert.doesNotMatch(config.instructions, /Mac/);
  } finally {
    await app?.close();
    await rm(root, { recursive: true });
  }
});
test('KOReader partial checksum samples match reference offsets, including a short final sample',async()=>{const root=await mkdtemp(path.join(os.tmpdir(),'sync-hash-'));try{const p=path.join(root,'book.epub');const data=Buffer.alloc(17001);for(let i=0;i<data.length;i++)data[i]=i%251;await writeFile(p,data);const expected=createHash('md5');for(const at of [0,1024,4096,16384])expected.update(data.subarray(at,Math.min(at+1024,data.length)));const digest=await documentDigests(p);assert.equal(digest.content,expected.digest('hex'));assert.equal(digest.filename,createHash('md5').update('book.epub').digest('hex'));}finally{await rm(root,{recursive:true});}});
test('KOSync persists native positions, aliases checksums and refuses unauthorized changes',async()=>{const root=await mkdtemp(path.join(os.tmpdir(),'kosync-'));let app;try{const config=await ensureSyncConfig(path.join(root,'config.json'));assert.deepEqual(await ensureSyncConfig(path.join(root,'config.json')),config);const store=new SyncStore(path.join(root,'sync.json'));app=await startSyncServer({store,config,resolveDocument:async id=>id==='filename'?'content':id,port:0,host:'127.0.0.1'});const base='http://127.0.0.1:'+app.port;const headers={'x-auth-user':config.username,'x-auth-key':createHash('md5').update(config.password).digest('hex'),'content-type':'application/json'};assert.equal((await fetch(base+'/users/auth')).status,401);assert.equal((await fetch(base+'/users/auth',{headers})).status,200);const progress={document:'filename',progress:'/body/DocFragment[3]/body/p[2].0',percentage:.37,device:'Xteink',device_id:'x4'};assert.equal((await fetch(base+'/syncs/progress',{method:'PUT',headers,body:JSON.stringify(progress)})).status,200);const saved=await fetch(base+'/syncs/progress/content',{headers}).then(r=>r.json());assert.equal(saved.percentage,.37);assert.equal(saved.progress,progress.progress);assert.equal((await fetch(base+'/syncs/progress',{method:'PUT',headers,body:JSON.stringify({...progress,percentage:7})})).status,400);assert.equal((await new SyncStore(path.join(root,'sync.json')).get('content')).device_id,'x4');assert.equal((await fetch(base+'/syncs/progress/content')).status,401);}finally{await app?.close();await rm(root,{recursive:true});}});
test('positions reject unsafe IDs and non-finite values',()=>{for(const patch of [{document:'../x'},{percentage:Infinity},{progress:''},{device:2}])assert.throws(()=>validateSyncProgress({document:'abc',progress:'/body',percentage:.1,device:'KOReader',...patch}));});
test('public portal preserves byte ranges and rejects foreign-origin administrative writes',async()=>{const http=await import('node:http');const upstream=http.createServer((req,res)=>{assert.equal(req.headers.authorization,undefined);assert.equal(req.headers.origin,undefined);if(req.headers.range){res.writeHead(206,{'Content-Type':'audio/mp4','Content-Range':'bytes 2-4/6'});res.end('cde');}else{res.writeHead(200,{'Content-Type':'text/html'});res.end('<h1>Biblioteca</h1>');}});await new Promise(r=>upstream.listen(0,'127.0.0.1',r));const root=await mkdtemp(path.join(os.tmpdir(),'sync-proxy-'));let app;try{const config={username:'biblioteca',password:'private-test'};app=await startSyncServer({store:new SyncStore(path.join(root,'sync.json')),config,port:0,host:'127.0.0.1',proxyTarget:'http://127.0.0.1:'+upstream.address().port});const base='http://127.0.0.1:'+app.port;assert.equal((await fetch(base)).status,200);const headers={authorization:'Basic '+Buffer.from('biblioteca:private-test').toString('base64')};assert.match(await fetch(base,{headers}).then(r=>r.text()),/Biblioteca/);const response=await fetch(base+'/audio.m4a',{headers:{range:'bytes=2-4'}});assert.equal(response.status,206);assert.equal(await response.text(),'cde');assert.equal((await fetch(base+'/api/books/a',{method:'POST',headers:{...headers,origin:'https://attacker.example'}})).status,403);}finally{await app?.close();await new Promise(r=>upstream.close(r));await rm(root,{recursive:true});}});

test('public API hides administration and personal data while authenticated changes still work',async()=>{
 const http=await import('node:http');
 let writes=0;
 const upstream=http.createServer((req,res)=>{
  const route=new URL(req.url,'http://localhost').pathname;
  if(req.method==='PATCH'){writes++;res.writeHead(200,{'Content-Type':'application/json'});res.end('{"saved":true}');return;}
  res.writeHead(200,{'Content-Type':'application/json'});
  if(route==='/api/catalog')res.end(JSON.stringify({books:[{id:'v1-1',filePresent:true,status:'reading',manualStatus:'reading',notes:'Private note',initialNotes:'Private initial note',initialStatus:'read',ownedPhysical:true}],savedAt:'private-date'}));
  else if(route.startsWith('/api/reader/books/'))res.end(JSON.stringify({fileKey:'test-key',settings:{fontSize:36},reading:{position:{cfi:'private-position'},annotations:[{note:'Private annotation'}]},shared:{device:'Private device'}}));
  else if(route.startsWith('/api/audio/books/'))res.end(JSON.stringify({segments:[],progress:{device:'Private device'},job:{error:'private worker error'}}));
  else if(route.startsWith('/api/sync/books/'))res.end(JSON.stringify({document:'checksum',progress:{device:'Private device'}}));
  else res.end(JSON.stringify({password:'private-password'}));
 });
 await new Promise(r=>upstream.listen(0,'127.0.0.1',r));
 const root=await mkdtemp(path.join(os.tmpdir(),'public-proxy-'));let app;
 try{
  app=await startSyncServer({store:new SyncStore(path.join(root,'sync.json')),config:{username:'owner',password:'private-test'},port:0,host:'127.0.0.1',proxyTarget:'http://127.0.0.1:'+upstream.address().port});
  const base='http://127.0.0.1:'+app.port;const headers={authorization:'Basic '+Buffer.from('owner:private-test').toString('base64')};
  assert.deepEqual(await fetch(base+'/api/access').then(r=>r.json()),{canWrite:false});
  assert.deepEqual(await fetch(base+'/api/access',{headers}).then(r=>r.json()),{canWrite:true});
  for(const route of ['/api/backup','/api/reader/backup','/api/sync/backup','/api/sync/config','/api/future-private-endpoint']){
   const r=await fetch(base+route);assert.equal(r.status,403,route);assert.equal(r.headers.get('www-authenticate'),null);assert.doesNotMatch(await r.text(),/private-password/);
  }
  const admin=await fetch(base+'/admin',{redirect:'manual'});assert.equal(admin.status,401);assert.match(admin.headers.get('www-authenticate'),/Basic/);
  const login=await fetch(base+'/admin',{headers,redirect:'manual'});assert.equal(login.status,303);assert.equal(login.headers.get('location'),'/');
  const catalog=await fetch(base+'/api/catalog').then(r=>r.json());assert.equal(catalog.books[0].status,'downloaded');assert.equal(catalog.books[0].notes,'');assert.equal(catalog.books[0].manualStatus,null);assert.equal(catalog.books[0].ownedPhysical,undefined);assert.equal(catalog.savedAt,null);
  assert.doesNotMatch(JSON.stringify(catalog),/Private|private-date/);
  const own=await fetch(base+'/api/catalog',{headers}).then(r=>r.json());assert.equal(own.books[0].notes,'Private note');assert.equal(own.books[0].status,'reading');
  const reader=await fetch(base+'/api/reader/books/v1-1').then(r=>r.json());assert.equal(reader.fileKey,'test-key');assert.equal(reader.reading.position,null);assert.deepEqual(reader.reading.annotations,[]);assert.equal(reader.shared,null);assert.equal(reader.canWrite,false);
  const sync=await fetch(base+'/api/sync/books/v1-1').then(r=>r.json());assert.equal(sync.progress,null);
  const audio=await fetch(base+'/api/audio/books/v1-1').then(r=>r.json());assert.equal(audio.progress,null);assert.equal(audio.job,null);
  assert.equal((await fetch(base+'/api/books/v1-1',{method:'PATCH',body:'{}'})).status,403);assert.equal(writes,0);
  assert.equal((await fetch(base+'/api/books/v1-1',{method:'PATCH',headers:{...headers,origin:'https://evil.test'},body:'{}'})).status,403);assert.equal(writes,0);
  assert.equal((await fetch(base+'/api/books/v1-1',{method:'PATCH',headers:{...headers,origin:base},body:'{}'})).status,200);assert.equal(writes,1);
  assert.equal((await fetch(base+'/api/sync/config',{headers})).status,200);
 }finally{await app?.close();await new Promise(r=>upstream.close(r));await rm(root,{recursive:true});}
});
