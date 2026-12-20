/* =====================================================================
   sw.js — service worker
   - App-bestanden: eerst uit de cache (snel en offline), daarna op de
     achtergrond bijwerken ("stale-while-revalidate").
   - Weer- en vlucht-API's: altijd via het netwerk; de app bewaart zelf
     de laatste antwoorden in localStorage.
   - Kaarttegels: bewaard in een aparte, begrensde cache zodat de kaart
     offline toont wat je eerder hebt bekeken.
   Verhoog VERSIE als je bestanden wijzigt, dan wordt de oude cache gewist.
   ===================================================================== */

const VERSIE = "marokko-v8";
const APP_CACHE = `${VERSIE}-app`;
const TEGEL_CACHE = `${VERSIE}-tegels`;
const MAX_TEGELS = 400;

const APP_BESTANDEN = [
  "./",
  "./index.html",
  "./styles.css",
  "./app.js",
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
      .then((cache) => Promise.allSettled(APP_BESTANDEN.map((url) => cache.add(url))))
      .then(() => self.skipWaiting())
  );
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
  if (/open-meteo\.com|rapidapi\.com|nominatim\.openstreetmap\.org|project-osrm\.org/.test(url.hostname)) return;

  // Kaarttegels: cache-first.
  if (url.hostname.endsWith("basemaps.cartocdn.com") || url.hostname.endsWith("tile.openstreetmap.org")) {
    event.respondWith(
      caches.open(TEGEL_CACHE).then(async (cache) => {
        const bewaard = await cache.match(req);
        if (bewaard) return bewaard;
        try {
          const antwoord = await fetch(req);
          if (antwoord.ok || antwoord.type === "opaque") { cache.put(req, antwoord.clone()); snoeiTegels(); }
          return antwoord;
        } catch (e) {
          return new Response("", { status: 504 });
        }
      })
    );
    return;
  }

  // Al het andere (app-bestanden, lettertypes, Leaflet): stale-while-revalidate.
  event.respondWith(
    caches.open(APP_CACHE).then(async (cache) => {
      const bewaard = await cache.match(req, { ignoreSearch: req.mode === "navigate" });
      const netwerk = fetch(req).then((antwoord) => {
        if (antwoord && (antwoord.ok || antwoord.type === "opaque")) cache.put(req, antwoord.clone());
        return antwoord;
      }).catch(() => null);
      if (bewaard) { event.waitUntil(netwerk); return bewaard; }
      const vers = await netwerk;
      if (vers) return vers;
      // Offline en niet in de cache: bij navigatie de app-pagina tonen.
      if (req.mode === "navigate") return (await cache.match("./index.html")) || new Response("Offline", { status: 503 });
      return new Response("", { status: 504 });
    })
  );
});
