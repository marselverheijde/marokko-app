/* =====================================================================
   sw.js — service worker
   - Eigen app-bestanden: eerst via het netwerk (zo zie je updates meteen),
     en zonder verbinding uit de cache ("network-first").
   - Bibliotheken en lettertypes van andere sites: eerst uit de cache.
   - Weer- en vlucht-API's: altijd via het netwerk; de app bewaart zelf
     de laatste antwoorden in localStorage.
   - Kaarttegels: bewaard in een aparte, begrensde cache zodat de kaart
     offline toont wat je eerder hebt bekeken.
   Verhoog VERSIE als je bestanden wijzigt, dan wordt de oude cache gewist.
   ===================================================================== */

const VERSIE = "marokko-v27";
const APP_CACHE = `${VERSIE}-app`;
const TEGEL_CACHE = `${VERSIE}-tegels`;
const MAX_TEGELS = 400;

const APP_BESTANDEN = [
  "./",
  "./index.html",
  "./styles.css",
  "./app.js",
  "./gedeeld.js",
  "./config.js",
  "./manifest.json",
  "./gegevens.enc.json",
  "./icons/icon-180.png",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css",
  "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(APP_CACHE)
      // cache: "reload" slaat de HTTP-cache van de browser over, zodat we echt de nieuwste versie bewaren.
      .then((cache) => Promise.allSettled(APP_BESTANDEN.map((url) => cache.add(new Request(url, { cache: "reload" })))))
      .then(() => self.skipWaiting())
  );
});

// Tik op een melding: open (of focus) de app.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(self.clients.matchAll({ type: "window" }).then((lijst) =>
    lijst.length ? lijst[0].focus() : self.clients.openWindow("./index.html#overzicht")));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((sleutels) => Promise.all(sleutels.filter((k) => !k.startsWith(VERSIE)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

/** Houdt de tegelcache onder MAX_TEGELS items. */
async function snoeiTegels() {
  const cache = await caches.open(TEGEL_CACHE);
  const sleutels = await cache.keys();
  for (let i = 0; i < sleutels.length - MAX_TEGELS; i++) await cache.delete(sleutels[i]);
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);

  // API's: niet cachen in de service worker.
  if (/open-meteo\.com|rapidapi\.com|nominatim\.openstreetmap\.org|project-osrm\.org|er-api\.com|jsdelivr\.net|supabase\.co/.test(url.hostname)) return;

  // Kaarttegels: cache-first.
  if (url.hostname.endsWith("basemaps.cartocdn.com") || url.hostname.endsWith("tile.openstreetmap.org")) {
    event.respondWith(
      caches.open(TEGEL_CACHE).then(async (cache) => {
        const bewaard = await cache.match(req);
        if (bewaard) return bewaard;
        try {
          const antwoord = await fetch(req);
          // Alleen geslaagde tegels bewaren (geen foutmeldingen of geblokkeerde tegels).
          if (antwoord.ok) { cache.put(req, antwoord.clone()); snoeiTegels(); }
          return antwoord;
        } catch (e) {
          return new Response("", { status: 504 });
        }
      })
    );
    return;
  }

  // Eigen bestanden: network-first, zodat een nieuwe versie meteen zichtbaar is.
  if (url.origin === self.location.origin) {
    event.respondWith(
      caches.open(APP_CACHE).then(async (cache) => {
        try {
          const antwoord = await fetch(req, { cache: "no-cache" });
          if (antwoord && antwoord.ok) cache.put(req, antwoord.clone());
          return antwoord;
        } catch (e) {
          const bewaard = await cache.match(req, { ignoreSearch: true });
          if (bewaard) return bewaard;
          if (req.mode === "navigate") return (await cache.match("./index.html")) || new Response("Offline", { status: 503 });
          return new Response("", { status: 504 });
        }
      })
    );
    return;
  }

  // Bibliotheken en lettertypes van andere sites: cache-first, op de achtergrond bijwerken.
  event.respondWith(
    caches.open(APP_CACHE).then(async (cache) => {
      const bewaard = await cache.match(req);
      const netwerk = fetch(req).then((antwoord) => {
        if (antwoord && (antwoord.ok || antwoord.type === "opaque")) cache.put(req, antwoord.clone());
        return antwoord;
      }).catch(() => null);
      if (bewaard) { event.waitUntil(netwerk); return bewaard; }
      const vers = await netwerk;
      return vers || new Response("", { status: 504 });
    })
  );
});
