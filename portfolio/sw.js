const CACHE='mff-portfolio-v36-desk';
const SHELL=['./index.html','./dashboard.html','../icon-system.js','../apple-ui.css','./auth-open.js','../admin-login.js','../config.js','./manifest.json','./icon-192.png','./icon-512.png'];
self.addEventListener('install',e=>e.waitUntil((async()=>{const c=await caches.open(CACHE);for(const u of SHELL){try{await c.add(u);}catch(_){}}await self.skipWaiting();})()));
self.addEventListener('activate',e=>e.waitUntil((async()=>{const keep=new Set([CACHE]);const keys=await caches.keys();await Promise.all(keys.filter(k=>!keep.has(k)).map(k=>caches.delete(k)));await self.clients.claim();})()));
self.addEventListener('fetch',e=>{const u=new URL(e.request.url);if(u.origin!==location.origin||e.request.method!=='GET')return;e.respondWith((async()=>{try{const r=await fetch(e.request);if(r.ok){const c=await caches.open(CACHE);c.put(e.request,r.clone()).catch(()=>{});}return r;}catch(_){const hit=await caches.match(e.request);if(hit)return hit;throw _;}})());});
