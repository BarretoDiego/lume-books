const SHELL='biblioteca-shell-__VERSION__';
const ASSETS=__PRECACHE__;
const BOOKS='biblioteca-books-v1',COVERS='biblioteca-book-covers-v1',IMAGES='biblioteca-images-v1';
self.addEventListener('install',event=>event.waitUntil(caches.open(SHELL).then(cache=>cache.addAll(ASSETS))));
self.addEventListener('activate',event=>event.waitUntil((async()=>{for(const key of await caches.keys())if(key.startsWith('biblioteca-shell-')&&key!==SHELL)await caches.delete(key);await self.clients.claim();})()));
self.addEventListener('message',event=>{if(event.data==='ACTIVATE')self.skipWaiting();});
async function offlineBook(request,url){
 const cache=await caches.open(BOOKS);const index=url.searchParams.get('index')||'0';let match;
 for(const key of await cache.keys()){const u=new URL(key.url);if(u.pathname===url.pathname&&(u.searchParams.get('index')||'0')===index&&(!url.searchParams.has('v')||u.searchParams.get('v')===url.searchParams.get('v'))){match=await cache.match(key);break;}}
 if(!match)return fetch(request);
 const headers=new Headers(match.headers);
 if(url.searchParams.get('inline')==='1')headers.set('Content-Disposition','inline');
 const range=request.headers.get('Range');
 if(range){const bytes=await match.arrayBuffer(),m=/^bytes=(\d*)-(\d*)$/.exec(range);if(!m||(!m[1]&&!m[2]))return new Response(null,{status:416,headers:{'Content-Range':'bytes */'+bytes.byteLength}});const start=m[1]?Number(m[1]):Math.max(0,bytes.byteLength-Number(m[2]));const end=m[1]&&m[2]?Math.min(Number(m[2]),bytes.byteLength-1):bytes.byteLength-1;if(start>end||start>=bytes.byteLength)return new Response(null,{status:416,headers:{'Content-Range':'bytes */'+bytes.byteLength}});headers.set('Content-Range',`bytes ${start}-${end}/${bytes.byteLength}`);headers.set('Content-Length',String(end-start+1));headers.set('Accept-Ranges','bytes');return new Response(bytes.slice(start,end+1),{status:206,headers});}
 return new Response(match.body,{status:200,headers});
}
self.addEventListener('fetch',event=>{
 const request=event.request,url=new URL(request.url);if(request.method!=='GET'||url.origin!==self.location.origin)return;
 if(url.pathname.startsWith('/simulator-assets/')){event.respondWith(caches.open('biblioteca-simulator-runtime-v1').then(async cache=>(await cache.match(request))||fetch(request)));return;}
 if(/^\/api\/files\//.test(url.pathname)){event.respondWith(offlineBook(request,url));return;}
 if(request.mode==='navigate'&&!url.pathname.startsWith('/api/')){event.respondWith(caches.open(SHELL).then(async cache=>{const r=(await cache.match('/index.html'))||await fetch(request);if(url.pathname==='/simulador'||url.pathname.startsWith('/simulador/')){const headers=new Headers(r.headers);headers.set('Cross-Origin-Opener-Policy','same-origin');headers.set('Cross-Origin-Embedder-Policy','require-corp');headers.set('Cross-Origin-Resource-Policy','same-origin');return new Response(r.body,{status:r.status,headers});}return r;}));return;}
 if(url.pathname.startsWith('/api/')&&!url.pathname.startsWith('/api/covers/'))return;
 if(ASSETS.includes(url.pathname)){event.respondWith(caches.open(SHELL).then(async cache=>(await cache.match(url.pathname))||fetch(request)));return;}
 if(url.pathname.startsWith('/covers/')||url.pathname.startsWith('/api/covers/'))event.respondWith((async()=>{
  const permanent=await(await caches.open(COVERS)).match(request);if(permanent)return permanent;
  const cache=await caches.open(IMAGES),cached=await cache.match(request);if(cached)return cached;
  try{const r=await fetch(request);if(r.ok){await cache.put(request,r.clone());const keys=await cache.keys();for(const key of keys.slice(0,Math.max(0,keys.length-200)))await cache.delete(key);}return r;}catch{return new Response('',{status:503});}
 })());
});
