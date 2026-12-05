'use strict';

const CACHE = 'remkontekst-shell-v6';
const ASSETS = ['/', '/vendor/leaflet/leaflet.js', '/vendor/leaflet/leaflet.css', '/dashboard.js', '/dashboard.css', '/offline.js', '/settings.js', '/timeline.js', '/project-work.js', '/foreman.js', '/field-notes.js', '/vendor/zxing/zxing-browser.min.js', '/manifest.webmanifest', '/icons/proplus-192.png', '/icons/proplus-512.png'];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(async cache => {
    await cache.addAll(ASSETS.map(url => new Request(url, { cache: 'reload' })));
    await self.skipWaiting();
  }));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith('remkontekst-shell-') && key !== CACHE).map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  const shell = request.mode === 'navigate' && (url.pathname === '/' || url.pathname === '/index.html');
  if (!shell && !ASSETS.includes(url.pathname)) return;
  const key = shell ? '/' : url.pathname;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const response = await fetch(request);
      if (response.ok) await cache.put(key, response.clone()).catch(() => {});
      else if (response.status >= 500) return (await cache.match(key)) || response;
      return response;
    } catch (error) {
      const saved = await cache.match(key);
      if (saved) return saved;
      throw error;
    }
  })());
});

self.addEventListener('push',event=>{
  let message;
  try {message=event.data?.json()}catch{return}
  if(!message?.title)return;
  event.waitUntil(self.registration.showNotification(message.title,{body:message.body,icon:'/icons/proplus-192.png',data:{path:'/?sos=1'}}));
});

self.addEventListener('notificationclick',event=>{
  event.notification.close();
  event.waitUntil((async()=>{
    const url=new URL('/?sos=1',self.location.origin).href;
    const windows=await self.clients.matchAll({type:'window',includeUncontrolled:true});
    const active=windows.find(client=>new URL(client.url).origin===self.location.origin);
    if(active){
      await active.navigate(url);
      await active.focus();
    }else await self.clients.openWindow(url);
  })());
});
