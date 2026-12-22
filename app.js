/* =====================================================================
   app.js — Marokko-reisapp (vanilla JavaScript, geen framework)
   ---------------------------------------------------------------------
   Opbouw van dit bestand:
     1. Hulpfuncties (datums, opmaak, kleuren, veilige opslag)
     2. Datamodel: één centraal object `data`, bewaard in localStorage
     3. Afgeleide gegevens (reisdagen, trajecten, "waar ben ik")
     4. Externe gegevens: weer (Open-Meteo) en vluchten (AeroDataBox)
     5. Schermen: Overzicht, Route, Budget, Lijsten
     6. Dialogen: instellingen, plek bewerken, back-up
     7. Navigatie, service worker en opstarten
   ===================================================================== */

"use strict";

/* ---------------------------------------------------------------------
   1. HULPFUNCTIES
   --------------------------------------------------------------------- */

const CONFIG = window.APP_CONFIG || {};
const OPSLAG_SLEUTEL = "marokko-reis-v1";      // alle reisgegevens
const CACHE_SLEUTEL = "marokko-cache-v1";      // weer- en vluchtcache

const MAANDEN = ["jan", "feb", "mrt", "apr", "mei", "jun", "jul", "aug", "sep", "okt", "nov", "dec"];
const MAANDEN_LANG = ["januari", "februari", "maart", "april", "mei", "juni", "juli",
  "augustus", "september", "oktober", "november", "december"];
const DAGEN_KORT = ["zo", "ma", "di", "wo", "do", "vr", "za"];

const $ = (sel, root = document) => root.querySelector(sel);

/** Maakt tekst veilig om in HTML te plaatsen. */
function esc(waarde) {
  return String(waarde ?? "").replace(/[&<>"']/g, (t) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[t]));
}

/** Uniek id voor nieuwe items. */
function nieuwId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

/** "2027-04-15" → Date (lokale tijd, 12:00 om zomertijd-problemen te vermijden). */
function naarDatum(iso) {
  const [j, m, d] = String(iso).split("-").map(Number);
  return new Date(j, (m || 1) - 1, d || 1, 12);
}

/** Date → "2027-04-15" */
function naarIso(datum) {
  const j = datum.getFullYear();
  const m = String(datum.getMonth() + 1).padStart(2, "0");
  const d = String(datum.getDate()).padStart(2, "0");
  return `${j}-${m}-${d}`;
}

function plusDagen(iso, n) {
  const d = naarDatum(iso);
  d.setDate(d.getDate() + n);
  return naarIso(d);
}

/** Aantal dagen van iso a naar iso b (b - a). */
function dagenTussen(a, b) {
  return Math.round((naarDatum(b) - naarDatum(a)) / 86400000);
}

/** Vandaag als ISO-datum, of de testdatum uit config.js. */
function vandaag() {
  return CONFIG.testDatum || naarIso(new Date());
}

/** "15 apr" */
function kortDatum(iso) {
  const d = naarDatum(iso);
  return `${d.getDate()} ${MAANDEN[d.getMonth()]}`;
}

/** "vr 15 apr" */
function dagDatum(iso) {
  const d = naarDatum(iso);
  return `${DAGEN_KORT[d.getDay()]} ${d.getDate()} ${MAANDEN[d.getMonth()]}`;
}

const euroFormat = new Intl.NumberFormat("nl-NL", { style: "currency", currency: "EUR", maximumFractionDigits: 0 });
const euroPrecies = new Intl.NumberFormat("nl-NL", { style: "currency", currency: "EUR" });
const getalFormat = new Intl.NumberFormat("nl-NL", { maximumFractionDigits: 2 });

function euro(bedrag, precies = false) {
  return (precies ? euroPrecies : euroFormat).format(bedrag || 0);
}

/** Leest een getal uit een invoerveld; accepteert ook een komma ("12,50"). */
function leesGetal(waarde) {
  const n = parseFloat(String(waarde).replace(/\s/g, "").replace(",", "."));
  return Number.isFinite(n) ? n : NaN;
}

/** Controleert of een kleur een geldige #RRGGBB-code is. */
function geldigeKleur(k) {
  return /^#[0-9a-f]{6}$/i.test(k) ? k : "#8F8A80";
}

/** Geeft de link terug als het een http(s)-adres is, anders "". */
function veiligeLink(url) {
  return /^https?:\/\//i.test(String(url || "").trim()) ? String(url).trim() : "";
}

/** Relatieve luminantie volgens WCAG. */
function luminantie(hex) {
  const c = geldigeKleur(hex).slice(1).match(/../g).map((x) => parseInt(x, 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}

/** Kiest zwart of wit als tekstkleur, wat het meeste contrast geeft op `achtergrond`. */
function tekstKleur(achtergrond) {
  const L = luminantie(achtergrond);
  const contrastZwart = (L + 0.05) / (luminantie("#161616") + 0.05);
  const contrastWit = 1.05 / (L + 0.05);
  return contrastZwart >= contrastWit ? "#161616" : "#FFFFFF";
}

/** Inline SVG-icoon uit de sprite in index.html. */
function icoon(naam, extraKlasse = "") {
  return `<svg aria-hidden="true" class="${extraKlasse}"><use href="#${naam}"/></svg>`;
}

/** localStorage, maar zonder te crashen als het geblokkeerd is (bv. privémodus). */
const opslag = (() => {
  const geheugen = {};
  let werkt = true;
  try {
    localStorage.setItem("__test", "1");
    localStorage.removeItem("__test");
  } catch (e) {
    werkt = false;
  }
  const ruwLees = (sleutel) => {
    try { return werkt ? localStorage.getItem(sleutel) : geheugen[sleutel] ?? null; } catch (e) { return null; }
  };
  const ruwSchrijf = (sleutel, waarde) => {
    try { if (werkt) localStorage.setItem(sleutel, waarde); else geheugen[sleutel] = waarde; } catch (e) {
      toon("Opslaan mislukt: het geheugen van de browser is vol.");
    }
  };

  // Met Face ID aan staan de reisgegevens versleuteld op dit toestel (AES-GCM).
  // De app werkt met een ontsleutelde kopie in het geheugen en schrijft versleuteld weg.
  const GEHEIM = new Set(["marokko-reis-v1", "marokko-start-v1"]);
  const VOORVOEGSEL = "enc1:";
  let apparaatSleutel = null;
  const open = {};      // sleutel → ontsleutelde tekst
  const wachtrij = {};  // sleutel → lopende schrijfactie (volgorde bewaren)

  return {
    lees(sleutel) {
      if (GEHEIM.has(sleutel) && sleutel in open) return open[sleutel];
      const w = ruwLees(sleutel);
      return w && w.startsWith(VOORVOEGSEL) ? null : w;
    },
    schrijf(sleutel, waarde) {
      if (GEHEIM.has(sleutel) && apparaatSleutel) {
        open[sleutel] = waarde;
        const k = apparaatSleutel;
        wachtrij[sleutel] = (wachtrij[sleutel] || Promise.resolve()).then(async () => {
          const pakket = await versleutelBytes(k, new TextEncoder().encode(waarde));
          ruwSchrijf(sleutel, `${VOORVOEGSEL}${pakket.iv}:${pakket.ct}`);
        }).catch((e) => console.warn("Versleuteld opslaan mislukt:", e));
        return;
      }
      delete open[sleutel];
      ruwSchrijf(sleutel, waarde);
    },
    verwijder(sleutel) {
      delete open[sleutel];
      try { if (werkt) localStorage.removeItem(sleutel); else delete geheugen[sleutel]; } catch (e) { /* niets */ }
    },
    /** Zet de sleutel voor versleutelde opslag (null = weer onversleuteld). */
    zetApparaatSleutel(k) { apparaatSleutel = k; },
    /** Ontsleutelt de versleutelde gegevens naar het geheugen. */
    async laadGeheim() {
      for (const sleutel of GEHEIM) {
        const w = ruwLees(sleutel);
        if (!w || !w.startsWith(VOORVOEGSEL) || !apparaatSleutel) continue;
        const [iv, ct] = w.slice(VOORVOEGSEL.length).split(":");
        open[sleutel] = new TextDecoder().decode(await ontsleutelBytes(apparaatSleutel, { iv, ct }));
      }
    },
    /** Wacht tot alle versleutelde schrijfacties klaar zijn. */
    async klaar() { await Promise.all(Object.values(wachtrij)); },
    GEHEIM
  };
})();

/**
 * Vraagt om bevestiging in een eigen venster (de standaard-bevestiging van de browser werkt niet overal).
 * @returns {Promise<boolean>}
 */
function vraag(tekst) {
  const dlg = $("#bevestig");
  $("#bevestig-tekst").textContent = tekst;
  dlg.returnValue = "";
  return new Promise((klaar) => {
    dlg.addEventListener("close", () => klaar(dlg.returnValue === "ja"), { once: true });
    if (typeof dlg.showModal === "function") dlg.showModal(); else klaar(true);
  });
}

/** Korte melding onderaan het scherm. */
let toastTimer;
function toon(tekst) {
  const el = $("#toast");
  el.textContent = tekst;
  el.classList.add("zichtbaar");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("zichtbaar"), 3200);
}

/* ---------------------------------------------------------------------
   2. DATAMODEL
   ---------------------------------------------------------------------
   Alles staat in één object. Voorbeeld van de vorm:
   {
     versie: 1,
     reis:      { titel, reizigers, vertrek, terug, budget, koers,
                  luchthavenTerug, reistijdNaarLuchthaven },
     plekken:   [{ id, naam, lat, lon, van, nachten, kleur, verblijf,
                   reistijdNaarVolgende, vervoerNaarVolgende, gemTemp, link, notitie }],
     trajecten: [{ id, vanId, naarId, van, naar, datum, vervoer, duur }],
     vluchten:  [{ id, soort, nummer, datum, van, naar, vertrekTijd, aankomstTijd }],
     uitgaven:  [{ id, bedrag, valuta, categorie, datum, notitie, betaald }],
     dagNotities: { "2027-03-06": "Dagtocht Atlas…" },
     todos:     [{ id, tekst, klaar }],
     paklijst:  [{ id, tekst, categorie, klaar }]
   }
   --------------------------------------------------------------------- */

const CATEGORIEEN_BUDGET = [
  { id: "vervoer", naam: "Vervoer", kleur: "#3047C4" },
  { id: "verblijf", naam: "Verblijf", kleur: "#D2603A" },
  { id: "eten", naam: "Eten", kleur: "#F4C430" },
  { id: "activiteiten", naam: "Activiteiten", kleur: "#2F7D4F" },
  { id: "souvenirs", naam: "Souvenirs", kleur: "#6D44B0" },
  { id: "overig", naam: "Overig", kleur: "#8F8A80" }
];

const CATEGORIEEN_PAK = [
  { id: "kleding", naam: "Kleding" },
  { id: "documenten", naam: "Documenten" },
  { id: "toilettas", naam: "Toilettas" },
  { id: "elektronica", naam: "Elektronica" },
  { id: "woestijn", naam: "Woestijn" }
];

const VERVOERMIDDELEN = ["auto", "bus", "trein", "taxi", "vlucht", "anders"];

/** Een nieuwe, gevulde reis op basis van config.js. */
function standaardData() {
  const start = CONFIG.startgegevens || {};
  const r = start.reis || {};
  const kopie = (x) => JSON.parse(JSON.stringify(x));
  const pak = (categorie, teksten) => teksten.map((t) => ({ id: nieuwId(), tekst: t, categorie, klaar: false }));

  return {
    versie: 1,
    startVersie: start.versie || 1,
    reis: {
      titel: r.titel || "Rondreis Marokko",
      reizigers: r.reizigers || 2,
      vertrek: r.vertrek || naarIso(new Date()),
      terug: r.terug || "",
      budget: r.budget ?? 3000,
      koers: r.koers || 10.8,
      luchthavenTerug: r.luchthavenTerug || "",
      reistijdNaarLuchthaven: r.reistijdNaarLuchthaven || ""
    },
    plekken: kopie(start.plekken || []),
    trajecten: [],
    vluchten: kopie(start.vluchten || []),
    dagNotities: kopie(start.dagNotities || {}),
    activiteiten: (start.activiteiten || []).map((a) => ({ id: nieuwId(), status: "geboekt", ...a })),
    uitgaven: (start.uitgaven || []).map((u) => ({ id: nieuwId(), betaald: true, ...u })),
    // To-do's staan in config.js als [tekst, klaar].
    todos: (start.todos || []).map((t) => Array.isArray(t) ?
      { id: nieuwId(), tekst: t[0], klaar: Boolean(t[1]) } : { id: nieuwId(), tekst: String(t), klaar: false }),
    paklijst: [
      ...pak("kleding", ["Lichte lange broeken", "Shirts met mouwen", "Warme trui en jas voor de avond", "Stevige wandelschoenen", "Slippers", "Zonnehoed of pet"]),
      ...pak("documenten", ["Paspoorten", "Rijbewijzen (huurauto)", "Boekingsbevestigingen", "Reisverzekeringspas", "Bankpassen en contant geld voor restbetalingen"]),
      ...pak("toilettas", ["Zonnebrand (factor 30+)", "Lippenbalsem", "Handgel", "Reisapotheek", "Tandenborstels"]),
      ...pak("elektronica", ["Telefoonopladers", "Powerbank", "Wereldstekker (type C/E)", "Autolader / USB-kabel voor de huurauto"]),
      ...pak("woestijn", ["Sjaal of tagelmust tegen zand", "Zonnebril", "Hoofdlampje", "Warme laag voor de woestijnnacht", "Waterfles"])
    ]
  };
}

let data = null; // wordt gevuld na het inloggen (zie 7. Inloggen)

function laadData() {
  const ruw = opslag.lees(OPSLAG_SLEUTEL);
  if (ruw) {
    try {
      const bewaard = JSON.parse(ruw);
      // Nieuwere startgegevens in config.js? Dan die gebruiken (zie uitleg in config.js).
      const nieuwste = (CONFIG.startgegevens && CONFIG.startgegevens.versie) || 1;
      if ((bewaard.startVersie || 1) < nieuwste) return normaliseer(standaardData());
      return normaliseer(bewaard);
    } catch (e) {
      console.warn("Opgeslagen gegevens onleesbaar; standaardgegevens gebruikt.", e);
    }
  }
  return normaliseer(standaardData());
}

/** Vult ontbrekende velden aan en rekent afgeleide waarden opnieuw uit. */
function normaliseer(d) {
  const basis = standaardData();
  d.reis = Object.assign({}, basis.reis, d.reis || {});
  for (const sleutel of ["plekken", "vluchten", "uitgaven", "todos", "paklijst"]) {
    if (!Array.isArray(d[sleutel])) d[sleutel] = [];
  }
  if (!d.dagNotities || typeof d.dagNotities !== "object") d.dagNotities = {};
  d.uitgaven.forEach((u) => { if (typeof u.betaald !== "boolean") u.betaald = true; });
  d.plekken.forEach((p) => { if (p.gemTemp == null && p.aprilGem != null) p.gemTemp = p.aprilGem; });
  d.startVersie = d.startVersie || basis.startVersie;
  // Vluchtgegevens uit de startgegevens aanvullen waar het toestel ze nog niet heeft.
  basis.vluchten.forEach((bron) => {
    const v = d.vluchten.find((x) => String(x.id) === String(bron.id));
    if (!v) { d.vluchten.push(bron); return; }
    for (const veld of ["nummer", "vertrekTijd", "aankomstTijd"]) {
      if (!v[veld] && bron[veld]) v[veld] = bron[veld];
    }
    // De notitie is niet in de app te bewerken, dus altijd de nieuwste uit de reisgegevens.
    if (bron.notitie !== undefined) v.notitie = bron.notitie;
  });
  // Nieuwe velden uit nieuwere startgegevens overnemen zonder je eigen wijzigingen te overschrijven.
  if (!Array.isArray(d.activiteiten)) d.activiteiten = basis.activiteiten;
  d.plekken.forEach((p) => {
    const bron = basis.plekken.find((q) => String(q.id) === String(p.id));
    if (!bron) return;
    for (const veld of ["bevestiging", "checkin", "reisUren", "vertrekTijd", "link", "notitie"]) {
      if (p[veld] === undefined && bron[veld] !== undefined) p[veld] = bron[veld];
    }
  });
  d.versie = 1;
  herbereken(d);
  return d;
}

/**
 * Rekent de aankomstdatum van elke plek door vanaf de vertrekdatum,
 * zet de terugreisdatum en bouwt de lijst met reistrajecten opnieuw op.
 */
function herbereken(d = data) {
  let datum = d.reis.vertrek;
  d.plekken.forEach((p) => {
    p.nachten = Math.max(1, parseInt(p.nachten, 10) || 1);
    p.van = datum;
    datum = plusDagen(datum, p.nachten);
  });
  d.reis.terug = datum;

  d.trajecten = [];
  d.plekken.forEach((p, i) => {
    const volgende = d.plekken[i + 1];
    if (volgende) {
      d.trajecten.push({
        id: `t${p.id}-${volgende.id}`, vanId: p.id, naarId: volgende.id,
        van: p.naam, naar: volgende.naam, datum: volgende.van,
        vervoer: p.vervoerNaarVolgende || "auto", duur: p.reistijdNaarVolgende || ""
      });
    }
  });
  const laatste = d.plekken[d.plekken.length - 1];
  if (laatste) {
    d.trajecten.push({
      id: `t${laatste.id}-luchthaven`, vanId: laatste.id, naarId: null,
      van: laatste.naam, naar: d.reis.luchthavenTerug, datum: d.reis.terug,
      vervoer: "auto", duur: d.reis.reistijdNaarLuchthaven || ""
    });
  }
}

/** Slaat alles op en tekent het actieve scherm opnieuw. */
function bewaar({ teken = true } = {}) {
  herbereken();
  opslag.schrijf(OPSLAG_SLEUTEL, JSON.stringify(data));
  if (teken) tekenActiefScherm();
  if (typeof Gedeeld !== "undefined") Gedeeld.gewijzigd(); // delen met reisgenoten (als dat aan staat)
}

/* Cache voor weer en vluchten (los van de reisgegevens, niet in de back-up). */
let cache = (() => {
  try { return JSON.parse(opslag.lees(CACHE_SLEUTEL)) || { weer: {}, vlucht: {} }; } catch (e) { return { weer: {}, vlucht: {} }; }
})();
if (!cache.route) cache.route = {};
function bewaarCache() { opslag.schrijf(CACHE_SLEUTEL, JSON.stringify(cache)); }

/* ---------------------------------------------------------------------
   3. AFGELEIDE GEGEVENS
   --------------------------------------------------------------------- */

/** De plek waar je op datum `iso` overnacht, of null. */
function plekOpDatum(iso) {
  return data.plekken.find((p) => iso >= p.van && iso < plusDagen(p.van, p.nachten)) || null;
}

/** Fase van de reis: "voor", "tijdens" of "na". */
function reisFase(iso = vandaag()) {
  if (iso < data.reis.vertrek) return "voor";
  if (iso > data.reis.terug) return "na";
  return "tijdens";
}

/** Totaal uitgegeven in euro. */
function naarEuro(uitgave) {
  const bedrag = Number(uitgave.bedrag) || 0;
  return uitgave.valuta === "MAD" ? bedrag / (Number(data.reis.koers) || 1) : bedrag;
}
function totaalBesteed() {
  return data.uitgaven.reduce((som, u) => som + naarEuro(u), 0);
}
/** Deel van de uitgaven dat nog betaald moet worden, in euro. */
function totaalOpen() {
  return data.uitgaven.filter((u) => !u.betaald).reduce((som, u) => som + naarEuro(u), 0);
}

function voortgang(lijst) {
  const klaar = lijst.filter((x) => x.klaar).length;
  return { klaar, totaal: lijst.length, procent: lijst.length ? Math.round((klaar / lijst.length) * 100) : 0 };
}

/* ---------------------------------------------------------------------
   4. EXTERNE GEGEVENS
   --------------------------------------------------------------------- */

/* ----- 4a. Weer via Open-Meteo (gratis, geen sleutel) ----- */

const WEER_CODES = [
  { codes: [0], label: "Zonnig", icoon: "w-sun" },
  { codes: [1, 2], label: "Licht bewolkt", icoon: "w-partly" },
  { codes: [3], label: "Bewolkt", icoon: "w-cloud" },
  { codes: [45, 48], label: "Mist", icoon: "w-fog" },
  { codes: [51, 53, 55, 56, 57], label: "Motregen", icoon: "w-rain" },
  { codes: [61, 63, 65, 66, 67, 80, 81, 82], label: "Regen", icoon: "w-rain" },
  { codes: [71, 73, 75, 77, 85, 86], label: "Sneeuw", icoon: "w-snow" },
  { codes: [95, 96, 99], label: "Onweer", icoon: "w-storm" }
];
function weerInfo(code) {
  return WEER_CODES.find((w) => w.codes.includes(code)) || { label: "Onbekend", icoon: "w-cloud" };
}

const WEER_CACHE_MS = 3 * 60 * 60 * 1000; // 3 uur
let weerStatus = "rust"; // rust | laden | klaar | fout

async function haalWeerOp(forceer = false) {
  weerStatus = "laden";
  const taken = data.plekken.map(async (p) => {
    const sleutel = `${Number(p.lat).toFixed(2)},${Number(p.lon).toFixed(2)}`;
    const bewaard = cache.weer[sleutel];
    if (!forceer && bewaard && Date.now() - bewaard.tijd < WEER_CACHE_MS) return;
    const url = "https://api.open-meteo.com/v1/forecast" +
      `?latitude=${encodeURIComponent(p.lat)}&longitude=${encodeURIComponent(p.lon)}` +
      "&current=temperature_2m,weather_code" +
      "&daily=weather_code,temperature_2m_max,temperature_2m_min" +
      "&timezone=auto&forecast_days=16";
    const antwoord = await fetch(url);
    if (!antwoord.ok) throw new Error(`Open-Meteo ${antwoord.status}`);
    const json = await antwoord.json();
    cache.weer[sleutel] = { tijd: Date.now(), json };
  });
  // Ligt het verblijf verder weg dan de verwachting (16 dagen)? Haal dan het weer
  // van dezelfde dagen vorig jaar op (archief van Open-Meteo), als indicatie.
  const archief = data.plekken.map(async (p) => {
    if (!Number.isFinite(+p.lat) || !Number.isFinite(+p.lon) || !p.van) return;
    if (dagenTussen(vandaag(), p.van) < 15) return;
    const sleutel = archiefSleutel(p);
    const bewaard = cache.weer[sleutel];
    if (!forceer && bewaard && Date.now() - bewaard.tijd < WEER_ARCHIEF_CACHE_MS) return;
    const van = vorigJaar(p.van), tot = vorigJaar(plusDagen(p.van, Math.max(0, (+p.nachten || 1) - 1)));
    const url = "https://archive-api.open-meteo.com/v1/archive" +
      `?latitude=${encodeURIComponent(p.lat)}&longitude=${encodeURIComponent(p.lon)}` +
      `&start_date=${van}&end_date=${tot}` +
      "&daily=weather_code,temperature_2m_max,temperature_2m_min&timezone=auto";
    const antwoord = await fetch(url);
    if (!antwoord.ok) throw new Error(`Open-Meteo archief ${antwoord.status}`);
    cache.weer[sleutel] = { tijd: Date.now(), json: await antwoord.json() };
  });
  taken.push(...archief);
  const resultaten = await Promise.allSettled(taken);
  weerStatus = resultaten.some((r) => r.status === "rejected") ? "fout" : "klaar";
  bewaarCache();
  if (actiefScherm === "overzicht") tekenOverzicht();
}

const WEER_ARCHIEF_CACHE_MS = 7 * 24 * 60 * 60 * 1000; // vorig jaar verandert niet
function vorigJaar(iso) { return `${+iso.slice(0, 4) - 1}${iso.slice(4)}`; }
function archiefSleutel(p) { return `archief:${Number(p.lat).toFixed(2)},${Number(p.lon).toFixed(2)}:${p.van}:${p.nachten}`; }

/** Meest voorkomende waarde in een lijst. */
function meestVoorkomend(lijst) {
  const tel = {};
  lijst.forEach((x) => { tel[x] = (tel[x] || 0) + 1; });
  return Object.keys(tel).reduce((a, b) => (tel[b] > tel[a] ? b : a), lijst[0]);
}

/**
 * Weer voor de kaart: de verwachting voor (de eerste dag van) het verblijf,
 * of anders het gemiddelde van dezelfde dagen vorig jaar.
 * Geeft { min, max, code, bron: "verwachting" | "vorig jaar", datum } of null.
 */
function weerOpKaart(p) {
  const w = weerVoorPlek(p);
  if (w.dag) return { ...w.dag, bron: "verwachting" };
  const a = cache.weer[archiefSleutel(p)];
  const d = a && a.json && a.json.daily;
  if (!d || !d.time || !d.time.length) return null;
  const gem = (l) => Math.round(l.reduce((x, y) => x + y, 0) / l.length);
  const max = d.temperature_2m_max.filter(Number.isFinite), min = d.temperature_2m_min.filter(Number.isFinite);
  if (!max.length || !min.length) return null;
  return { min: gem(min), max: gem(max), code: +meestVoorkomend(d.weather_code), bron: "vorig jaar", datum: p.van };
}

/** Weergegevens voor één plek: verwachting voor de verblijfsdagen, of de april-gemiddelde. */
function weerVoorPlek(p) {
  const sleutel = `${Number(p.lat).toFixed(2)},${Number(p.lon).toFixed(2)}`;
  const json = cache.weer[sleutel] && cache.weer[sleutel].json;
  const resultaat = { nu: null, dag: null };
  if (!json) return resultaat;
  if (json.current) resultaat.nu = { temp: Math.round(json.current.temperature_2m), code: json.current.weather_code };
  const daily = json.daily;
  if (daily && daily.time) {
    const vanaf = p.van > vandaag() ? p.van : vandaag();
    const eind = plusDagen(p.van, p.nachten);
    const index = daily.time.findIndex((t) => t >= vanaf && t < eind);
    if (index >= 0) {
      resultaat.dag = {
        datum: daily.time[index],
        max: Math.round(daily.temperature_2m_max[index]),
        min: Math.round(daily.temperature_2m_min[index]),
        code: daily.weather_code[index]
      };
    }
  }
  return resultaat;
}

/* ----- 4a2. Actuele wisselkoers euro → dirham (gratis, geen sleutel) ----- */

const KOERS_CACHE_MS = 6 * 60 * 60 * 1000; // hooguit 4 keer per dag
const KOERS_BRONNEN = [
  { naam: "ExchangeRate-API", url: "https://open.er-api.com/v6/latest/EUR",
    lees: (j) => j && j.result === "success" && j.rates && j.rates.MAD },
  { naam: "currency-api", url: "https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/eur.min.json",
    lees: (j) => j && j.eur && j.eur.mad }
];

async function haalKoersOp(forceer = false) {
  const vorige = cache.koers;
  if (!forceer && vorige && Date.now() - vorige.tijd < KOERS_CACHE_MS) return;
  for (const bron of KOERS_BRONNEN) {
    try {
      const antwoord = await fetch(bron.url, { cache: "no-store" });
      if (!antwoord.ok) continue;
      const koers = Number(bron.lees(await antwoord.json()));
      if (!Number.isFinite(koers) || koers < 5 || koers > 20) continue; // onzinwaarde negeren
      cache.koers = { tijd: Date.now(), waarde: Math.round(koers * 1000) / 1000, bron: bron.naam };
      bewaarCache();
      if (Math.abs((Number(data.reis.koers) || 0) - cache.koers.waarde) >= 0.0005) {
        data.reis.koers = cache.koers.waarde;
        bewaar(); // tekent ook opnieuw
      }
      return;
    } catch (e) { /* volgende bron */ }
  }
}

/** Waar de koers vandaan komt, voor onder het bedrag. */
function koersUitleg() {
  const k = cache.koers;
  if (!k) return "Wordt automatisch opgehaald zodra er internet is.";
  const d = new Date(k.tijd);
  return `Automatisch bijgewerkt ${dagDatum(naarIso(d))} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")} (${esc(k.bron)}). Uitgaven in dirham worden met deze koers omgerekend.`;
}

/* ----- 4b. Vluchtstatus via AeroDataBox (RapidAPI) ----- */

const STATUS_NL = {
  Unknown: "Onbekend", Expected: "Gepland", EnRoute: "Onderweg", CheckIn: "Inchecken",
  Boarding: "Instappen", GateClosed: "Gate dicht", Departed: "Vertrokken", Delayed: "Vertraagd",
  Approaching: "Landt bijna", Arrived: "Geland", Canceled: "Geannuleerd", Diverted: "Uitgeweken",
  CanceledUncertain: "Mogelijk geannuleerd"
};

let vluchtMelding = {}; // per vlucht-id: tekst bij niet-ophalen

function vluchtApiActief() {
  return Boolean(CONFIG.vluchtApi && CONFIG.vluchtApi.sleutel);
}

async function haalVluchtenOp(forceer = false) {
  const api = CONFIG.vluchtApi || {};
  const vandaagIso = vandaag();
  for (const v of data.vluchten) {
    vluchtMelding[v.id] = "";
    if (!v.nummer) { vluchtMelding[v.id] = "Vluchtnummer nog invullen bij Instellingen."; continue; }
    if (!vluchtApiActief()) continue; // zonder sleutel: alleen geplande tijden en de "Live volgen"-link
    const dagenTot = dagenTussen(vandaagIso, v.datum);
    if (dagenTot > (api.dagenVooraf ?? 2)) {
      vluchtMelding[v.id] = `Live status vanaf ${kortDatum(plusDagen(v.datum, -(api.dagenVooraf ?? 2)))}.`;
      continue;
    }
    if (dagenTot < -1) continue; // vlucht is voorbij

    const sleutel = `${v.nummer}_${v.datum}`;
    const bewaard = cache.vlucht[sleutel];
    if (!forceer && bewaard && Date.now() - bewaard.tijd < (api.cacheMinuten ?? 15) * 60000) continue;

    try {
      const nummer = encodeURIComponent(v.nummer.replace(/\s+/g, ""));
      const antwoord = await fetch(`https://${api.host}/flights/number/${nummer}/${v.datum}?withAircraftImage=false&withLocation=false`, {
        headers: { "X-RapidAPI-Key": api.sleutel, "X-RapidAPI-Host": api.host }
      });
      if (antwoord.status === 204) { vluchtMelding[v.id] = "Vlucht niet gevonden voor deze datum."; continue; }
      if (!antwoord.ok) throw new Error(`HTTP ${antwoord.status}`);
      const lijst = await antwoord.json();
      const vlucht = (Array.isArray(lijst) ? lijst : [])
        .find((f) => f.departure && f.departure.airport && f.departure.airport.iata === v.van) || (lijst && lijst[0]);
      if (!vlucht) { vluchtMelding[v.id] = "Vlucht niet gevonden voor deze datum."; continue; }
      const vorige = bewaard ? samenvattingVlucht(bewaard.vlucht) : null;
      cache.vlucht[sleutel] = { tijd: Date.now(), vlucht };
      const nu = samenvattingVlucht(vlucht);
      if (vorige && nu.tekst !== vorige.tekst) meldVlucht(v, nu, vorige);
    } catch (e) {
      console.warn("Vluchtstatus niet opgehaald", e);
      vluchtMelding[v.id] = "Vluchtstatus is nu niet bereikbaar. Geplande tijden worden getoond.";
    }
  }
  bewaarCache();
  if (actiefScherm === "overzicht") tekenOverzicht();
}

/* ----- Online inchecken -----
   Transavia: online inchecken kan vanaf 30 uur voor vertrek (bron: transavia.com,
   "Inchecken", dec 2026). Tijden zijn lokale vertrektijden; Marokko en Nederland
   hebben in maart dezelfde tijd aangenomen. */
const INCHECKEN_UREN_VOORAF = 30;
const INCHECKEN_URL = "https://www.transavia.com/nl-NL/mijn-transavia/inchecken/inloggen";

/** Moment waarop inchecken opent (Date), of null als de vertrektijd onbekend is. */
function incheckenOpent(v) {
  if (!v.datum || !v.vertrekTijd) return null;
  const [u, m] = v.vertrekTijd.split(":").map(Number);
  const d = naarDatum(v.datum);
  d.setHours(u, m, 0, 0);
  return new Date(d.getTime() - INCHECKEN_UREN_VOORAF * 3600000);
}

/** Nu (of de testdatum om 12:00). */
function nuMoment() {
  if (!CONFIG.testDatum) return new Date();
  const d = naarDatum(CONFIG.testDatum);
  d.setHours(12, 0, 0, 0);
  return d;
}

/** Eén keer per vlucht melden dat inchecken open is. */
function controleerInchecken() {
  data.vluchten.forEach((v) => {
    const open = incheckenOpent(v);
    if (!open) return;
    const vertrek = new Date(open.getTime() + INCHECKEN_UREN_VOORAF * 3600000);
    const nu = nuMoment();
    const sleutel = `marokko-ingecheckt-gemeld-${v.nummer}-${v.datum}`;
    if (nu < open || nu > vertrek || opslag.lees(sleutel)) return;
    opslag.schrijf(sleutel, "ja");
    const titel = `Inchecken open: ${v.nummer}`;
    const tekst = `Je kunt nu online inchecken voor ${v.van} → ${v.naar} van ${dagDatum(v.datum)} ${v.vertrekTijd}.`;
    toon(tekst);
    if ("Notification" in window && Notification.permission === "granted" && navigator.serviceWorker) {
      navigator.serviceWorker.ready.then((reg) => reg.showNotification(titel, { body: tekst, tag: `inchecken-${v.id}`, icon: "icons/icon-192.png" })).catch(() => {});
    }
  });
}

/** Korte samenvatting om veranderingen te herkennen (status, vertraging per kwartier, gate). */
function samenvattingVlucht(f) {
  const dep = f.departure || {};
  const gepland = dep.scheduledTime && dep.scheduledTime.utc;
  const verwacht = (dep.revisedTime || dep.runwayTime || {}).utc;
  let vertraging = 0;
  if (gepland && verwacht) vertraging = Math.round((new Date(verwacht.replace(" ", "T")) - new Date(gepland.replace(" ", "T"))) / 60000);
  const kwartier = Math.max(0, Math.floor(vertraging / 15) * 15);
  const status = STATUS_NL[f.status] || f.status || "Onbekend";
  return { status, vertraging, gate: dep.gate || "", tekst: `${f.status}|${kwartier}|${dep.gate || ""}` };
}

/** Meldt een verandering: als melding op het toestel (indien toegestaan) en onderin het scherm. */
function meldVlucht(v, nu, vorige) {
  const delen = [];
  if (nu.status !== vorige.status) delen.push(`status: ${nu.status}`);
  if (Math.abs(nu.vertraging - vorige.vertraging) >= 15) delen.push(nu.vertraging >= 15 ? `vertraging ${nu.vertraging} min` : "weer op tijd");
  if (nu.gate && nu.gate !== vorige.gate) delen.push(`gate ${nu.gate}`);
  if (!delen.length) return;
  const titel = `Vlucht ${v.nummer} (${v.van} → ${v.naar})`;
  const tekst = delen.join(", ");
  toon(`${titel}: ${tekst}`);
  if ("Notification" in window && Notification.permission === "granted" && navigator.serviceWorker) {
    navigator.serviceWorker.ready
      .then((reg) => reg.showNotification(titel, { body: tekst, tag: `vlucht-${v.id}`, icon: "icons/icon-192.png" }))
      .catch(() => { try { new Notification(titel, { body: tekst }); } catch (e) { /* niet ondersteund */ } });
  }
}

/** "2027-04-10 08:35+02:00" → "08:35" */
function tijdUit(lokaal) {
  const m = String(lokaal || "").match(/(\d{2}:\d{2})/);
  return m ? m[1] : "";
}

/** Live gegevens voor één vlucht, of null. */
function liveVlucht(v) {
  const b = cache.vlucht[`${v.nummer}_${v.datum}`];
  if (!b) return null;
  const f = b.vlucht;
  const dep = f.departure || {}, arr = f.arrival || {};
  const gepland = dep.scheduledTime && dep.scheduledTime.utc;
  const verwacht = (dep.revisedTime || dep.runwayTime || {}).utc;
  let vertragingMin = 0;
  if (gepland && verwacht) vertragingMin = Math.round((new Date(verwacht.replace(" ", "T")) - new Date(gepland.replace(" ", "T"))) / 60000);
  return {
    status: STATUS_NL[f.status] || f.status || "Onbekend",
    ruweStatus: f.status,
    vertrek: tijdUit((dep.revisedTime || dep.scheduledTime || {}).local),
    aankomst: tijdUit((arr.revisedTime || arr.predictedTime || arr.scheduledTime || {}).local),
    gate: dep.gate || "", terminal: dep.terminal || "",
    vertragingMin, bijgewerkt: b.tijd
  };
}

/* ----- 4c. Route over de weg via OSRM (gratis, geen sleutel) -----
   Per rit wordt één keer de route opgehaald en bewaard, zodat de kaart
   daarna ook offline de wegen toont. Lukt het niet, dan blijft het een
   rechte stippellijn. */

const OSRM_URL = "https://router.project-osrm.org/route/v1/driving/";
let routesBezig = false;
const routesMislukt = new Set(); // niet steeds opnieuw proberen in dezelfde sessie

function routeSleutel(a, b) {
  return `${(+a.lat).toFixed(3)},${(+a.lon).toFixed(3)}>${(+b.lat).toFixed(3)},${(+b.lon).toFixed(3)}`;
}

/** Bewaarde route tussen twee plekken, of null. */
function routeTussen(a, b) {
  return cache.route[routeSleutel(a, b)] || null;
}

async function haalRoutesOp() {
  if (routesBezig) return;
  routesBezig = true;
  let nieuw = false;
  try {
    for (let i = 0; i < data.plekken.length - 1; i++) {
      const a = data.plekken[i], b = data.plekken[i + 1];
      if (![a.lat, a.lon, b.lat, b.lon].every((x) => Number.isFinite(+x))) continue;
      const sleutel = routeSleutel(a, b);
      if (cache.route[sleutel] || routesMislukt.has(sleutel)) continue;
      try {
        const url = `${OSRM_URL}${+a.lon},${+a.lat};${+b.lon},${+b.lat}?overview=full&geometries=geojson`;
        const antwoord = await fetch(url);
        if (!antwoord.ok) throw new Error(`OSRM ${antwoord.status}`);
        const json = await antwoord.json();
        const r = json.routes && json.routes[0];
        if (!r) continue;
        // Punten uitdunnen tot ±300 per rit; ruim genoeg voor de kaart.
        const ruw = r.geometry.coordinates;
        const stap = Math.max(1, Math.ceil(ruw.length / 300));
        const punten = ruw.filter((_, k) => k % stap === 0 || k === ruw.length - 1)
          .map(([lon, lat]) => [Math.round(lat * 1e5) / 1e5, Math.round(lon * 1e5) / 1e5]);
        cache.route[sleutel] = { punten, km: Math.round(r.distance / 1000), uren: r.duration / 3600 };
        nieuw = true;
      } catch (e) {
        routesMislukt.add(sleutel);
        console.info("Route niet opgehaald:", e.message);
      }
    }
  } finally {
    routesBezig = false;
  }
  if (nieuw) {
    bewaarCache();
    if (["overzicht", "tijdbalk", "programma"].includes(actiefScherm) && !$("#dialoog[open]")) tekenActiefScherm();
  }
}

/** Rijtijd volgens de routeplanner (OSRM, zonder stops of verkeer) van plek p naar de volgende, of null. */
function routeplannerRit(p) {
  const volgende = data.plekken[data.plekken.indexOf(p) + 1];
  if (!volgende || !["auto", "taxi", "bus"].includes(p.vervoerNaarVolgende || "auto")) return null;
  const r = routeTussen(p, volgende);
  return r && Number.isFinite(r.uren) ? r : null;
}

/* ---------------------------------------------------------------------
   5. SCHERMEN
   --------------------------------------------------------------------- */

let actiefScherm = "overzicht";

function tekenActiefScherm() {
  if (!data) return;
  $("#topbar-title").textContent = data.reis.titel || "Marokko";
  if (actiefScherm === "budget" && breed()) { lijstWeergave = "paklijst"; tekenLijsten(); } // paklijst naast het budget
  ({ overzicht: tekenOverzicht, tijdbalk: tekenTijdbalkScherm, programma: tekenProgrammaScherm, budget: tekenBudget, lijsten: tekenLijsten })[actiefScherm]();
}

/* ===== Tijdbalk en Programma: elk een eigen scherm ===== */
/** Brede schermen (browser): Tijdbalk + Programma en Budget + Paklijst staan samen op één pagina. */
const BREED = window.matchMedia("(min-width: 1000px)");
const breed = () => BREED.matches;

function tekenTijdbalkScherm() {
  const el = $("#scherm-tijdbalk");
  $("#topbar-kicker").textContent = "Tijdbalk · tik op een dag voor het programma";
  if (breed()) {
    haalRoutesOp();
    // Tijdbalk met daaronder het programma van twee dagen naast elkaar.
    const dag1 = huidigeProgrammaDag();
    const dag2 = dag1 < data.reis.terug ? plusDagen(dag1, 1) : null;
    el.innerHTML = `<h2 class="sr-only">Tijdbalk en programma</h2>
      <div class="bento">${tegelTijdbalk()}</div>
      <div class="prog-paar" id="prog-paar">${tegelProgramma(dag1, "tegel-programma")}${dag2 ? tegelProgramma(dag2, "tegel-programma-2") : ""}</div>`;
    const opnieuw = () => { const y = window.scrollY; tekenTijdbalkScherm(); window.scrollTo({ top: y }); };
    el.querySelectorAll(".tegel--programma").forEach((t) => koppelProgTegel(t, opnieuw));
    el.querySelectorAll("[data-tb-dag]").forEach((rij) => {
      const open = () => { programmaDag = rij.dataset.tbDag; tekenTijdbalkScherm(); $("#prog-paar").scrollIntoView({ behavior: "smooth", block: "start" }); };
      rij.addEventListener("click", open);
      rij.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); } });
    });
    el.querySelectorAll(`[data-tb-dag="${dag1}"]${dag2 ? `, [data-tb-dag="${dag2}"]` : ""}`).forEach((r) => r.classList.add("tb-rij--gekozen"));
    return;
  }
  el.innerHTML = `<h2 class="sr-only">Tijdbalk</h2><div class="bento">${tegelTijdbalk()}</div>`;
  el.querySelectorAll("[data-tb-dag]").forEach((rij) => {
    const open = () => { programmaDag = rij.dataset.tbDag; gaNaar("programma"); };
    rij.addEventListener("click", open);
    rij.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); } });
  });
}

function tekenProgrammaScherm() {
  const el = $("#scherm-programma");
  $("#topbar-kicker").textContent = "Programma per dag";
  el.innerHTML = `<h2 class="sr-only">Programma</h2><div class="bento"><div id="tegel-programma"></div></div>`;
  hertekenProgramma(el, null, false, false);
  haalRoutesOp();
}

/* ===== 5a. OVERZICHT ===== */

function tekenOverzicht() {
  const el = $("#scherm-overzicht");
  const vandaagIso = vandaag();
  const fase = reisFase(vandaagIso);
  $("#topbar-kicker").textContent = `${kortDatum(data.reis.vertrek)} – ${kortDatum(data.reis.terug)} · ${data.reis.reizigers} reiziger${data.reis.reizigers == 1 ? "" : "s"}`;

  el.innerHTML = `
    <h2 class="sr-only">Overzicht</h2>
    <div class="bento">
      ${tegelVluchten()}
      ${tegelKaart(fase, vandaagIso)}
    </div>`;

  el.querySelectorAll("[data-ga-naar]").forEach((knop) =>
    knop.addEventListener("click", () => gaNaar(knop.dataset.gaNaar)));
  const nieuwePlek = $("#btn-plek-nieuw", el);
  if (nieuwePlek) nieuwePlek.addEventListener("click", () => bewerkPlek(null));
  const vernieuw = $("#btn-vernieuw-vlucht", el);
  if (vernieuw) vernieuw.addEventListener("click", () => { toon("Vluchtstatus wordt vernieuwd…"); haalVluchtenOp(true); });
  const meldingen = $("#btn-meldingen", el);
  if (meldingen) meldingen.addEventListener("click", vraagMeldingen);
  el.querySelectorAll("[data-vlucht]").forEach((rij) => {
    const open = (e) => { if (!e.target.closest("a, button")) toonVlucht(rij); };
    rij.addEventListener("click", open);
    rij.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toonVlucht(rij); } });
  });
  el.querySelectorAll("[data-plek-detail]").forEach((knop) =>
    knop.addEventListener("click", () => openPlekDetails(knop.dataset.plekDetail)));

  tekenKaart(fase === "tijdens" ? plekOpDatum(vandaagIso) : null, "kaart-overzicht", "kaart-overzicht-hint");
  haalRoutesOp();
}

/** Grote kaarttegel bovenaan het dashboard, met daaronder de plekken als knoppen. */
function tegelKaart() {
  const knoppen = data.plekken.map((p, i) => {
    const kleur = geldigeKleur(p.kleur);
    return `<button class="plek-chip" type="button" data-plek-detail="${esc(p.id)}">
      <span class="plek-chip__nr" style="background:${kleur};color:${tekstKleur(kleur)}">${i + 1}</span>
      <span>${esc(p.naam)}<small>${kortDatum(p.van)} · ${p.nachten}n</small></span></button>`;
  }).join("");
  return `
    <article class="tegel tegel--vol tegel--kaart" aria-label="Kaart van de reis">
      <div class="kaart kaart--groot" id="kaart-overzicht" role="region" aria-label="Kaart; tik op een pin voor details"></div>
      <p class="hint" id="kaart-overzicht-hint" aria-live="polite" style="margin:6px 4px 0"></p>
      <div class="plek-chips">${knoppen}
        <button class="plek-chip plek-chip--nieuw" type="button" id="btn-plek-nieuw">${icoon("i-plus")}<span>Plek toevoegen</span></button></div>
    </article>`;
}

/* ----- Tegel "Programma": het gedetailleerde programma van één dag ----- */

let programmaDag = null; // gekozen dag (iso); null = vandaag (of dag 1 vóór de reis)

function standaardProgrammaDag() {
  const v = vandaag();
  if (v < data.reis.vertrek) return data.reis.vertrek;
  if (v > data.reis.terug) return data.reis.terug;
  return v;
}

/** Alles wat er op een dag gebeurt, op volgorde van tijd. */
function programmaVanDag(iso) {
  const d = dagenTussen(data.reis.vertrek, iso);
  const begin = d * 24, eind = begin + 24;
  const items = [];
  const tijd = (u) => tijdUitUren(u);
  tijdlijnBlokken().forEach((b) => {
    if (b.soort === "vlucht" && b.begin >= begin && b.begin < eind) {
      const v = data.vluchten.find((x) => `${x.van || "?"} → ${x.naar || "?"}` === b.label);
      const aankomst = v && v.aankomstTijd ? `, landt ${v.aankomstTijd}` : "";
      items.push({ t: b.begin, icoon: "i-plane", soort: "vlucht", bewerk: v ? ["vlucht", v.id] : null, tekst: `Vlucht ${b.vervoer} ${b.label}${aankomst}` });
    }
    if (b.soort === "rit" && b.begin >= begin && b.begin < eind) {
      const i = data.plekken.indexOf(b.plek);
      const volgende = data.plekken[i + 1];
      const rp = volgende && routeplannerRit(b.plek);
      const tekst = volgende ? `Rijden naar ${volgende.naam}, ${b.label} (${b.vervoer}), aankomst ± ${tijd(b.eind)}${rp ? ` · routeplanner ${urenTekst(rp.uren)}` : ""}` : "Naar het vliegveld en inchecken";
      // Rit naar de volgende plek: tijden staan bij de vertrekplek. Naar het vliegveld: volgt uit de terugvlucht.
      const terugVlucht = data.vluchten.find((v) => v.soort === "terug");
      const bewerk = volgende ? ["rit", b.plek.id] : terugVlucht ? ["vlucht", terugVlucht.id] : null;
      items.push({ t: b.begin, icoon: "i-car", soort: "rit", bewerk, tekst });
    }
    if (b.soort === "plek" && b.begin >= begin && b.begin < eind) {
      const p = b.plek;
      items.push({ t: b.begin, icoon: "i-pin", soort: "aankomst", plek: p,
        tekst: `Aankomst ${p.naam}${p.verblijf ? ` · ${p.verblijf}` : ""}${p.checkin ? ` (inchecken ${p.checkin})` : ""}` });
    }
  });
  (data.activiteiten || []).filter((a) => a.datum === iso).forEach((a) => {
    items.push({ t: begin + tijdNaarUren(a.tijd, 23.9), icoon: "i-star", soort: "uitje", uitjeId: a.id, zonderTijd: !a.tijd, plek: data.plekken.find((p) => String(p.id) === String(a.plekId)),
      tekst: `${a.titel}${a.status === "idee" ? " (idee, nog niet geboekt)" : ""}` });
  });
  items.sort((x, y) => x.t - y.t);
  return items.map((it) => ({ ...it, tijd: it.zonderTijd ? "" : tijd(it.t) }));
}

function huidigeProgrammaDag() {
  return programmaDag && programmaDag >= data.reis.vertrek && programmaDag <= data.reis.terug ? programmaDag : standaardProgrammaDag();
}

function tegelProgramma(dag = null, id = "tegel-programma") {
  if (!data.plekken.length) return "";
  const iso = dag || huidigeProgrammaDag();
  const dagNr = dagenTussen(data.reis.vertrek, iso) + 1;
  const totaal = dagenTussen(data.reis.vertrek, data.reis.terug) + 1;
  const isVandaag = iso === vandaag();
  const items = programmaVanDag(iso);
  const nacht = iso < data.reis.terug ? plekOpDatum(iso) : null;
  const notitie = data.dagNotities[iso];
  const lijst = items.map((it) => `
      <li class="prog__item prog__item--${it.soort}">
        <span class="prog__tijd">${it.tijd || "—"}</span>
        <span class="prog__icoon">${icoon(it.icoon)}</span>
        ${it.uitjeId ? `<button class="prog__tekst prog__bewerk" type="button" data-uitje-bewerk="${esc(it.uitjeId)}" aria-label="${esc(it.tekst)} wijzigen">${esc(it.tekst)}${icoon("i-edit")}</button>` :
          it.bewerk ? `<button class="prog__tekst prog__bewerk" type="button" data-${it.bewerk[0]}-bewerk="${esc(it.bewerk[1])}" aria-label="${esc(it.tekst)} wijzigen">${esc(it.tekst)}${icoon("i-edit")}</button>` :
          `<span class="prog__tekst">${esc(it.tekst)}</span>`}
      </li>`).join("");
  return `
    <article class="tegel tegel--wit tegel--breed tegel--programma" id="${id}" aria-label="Programma van ${dagDatum(iso)}">
      <div class="prog__kop">
        <button class="icon-btn" type="button" data-prog="-1" aria-label="Vorige dag" ${dagNr <= 1 ? "disabled" : ""}>${icoon("i-left")}</button>
        <div class="prog__titel">
          <p class="tegel__label">${isVandaag ? "Vandaag" : "Programma"} · dag ${dagNr} van ${totaal}</p>
          <p class="tegel__middel">${dagDatum(iso)}</p>
        </div>
        <button class="icon-btn" type="button" data-prog="1" aria-label="Volgende dag" ${dagNr >= totaal ? "disabled" : ""}>${icoon("i-right")}</button>
      </div>
      ${lijst ? `<ol class="prog">${lijst}</ol>` : `<p class="hint">Geen ritten of uitjes gepland.</p>`}
      ${notitie ? `<p class="prog__notitie">${esc(notitie)}</p>` : ""}
      ${nacht ? `<p class="prog__nacht">${icoon("i-bed")}<span>Slapen in <strong>${esc(nacht.naam)}</strong>${nacht.verblijf ? ` · ${esc(nacht.verblijf)}` : ""}</span></p>` : ""}
      <div class="btn-rij">
        ${nacht ? `<button class="btn btn--klein" type="button" data-plek-detail="${esc(nacht.id)}">${icoon("i-list")} Details ${esc(nacht.naam)}</button>` : ""}
        <button class="btn btn--licht btn--klein" type="button" data-uitje-nieuw="${iso}">${icoon("i-plus")} Uitje</button>
        <button class="btn btn--licht btn--klein" type="button" data-prog-notitie="${iso}">${icoon("i-edit")} ${notitie ? "Notitie bewerken" : "Notitie"}</button>
        ${!isVandaag && vandaag() >= data.reis.vertrek && vandaag() <= data.reis.terug ? `<button class="btn btn--klein" type="button" data-prog="vandaag">Naar vandaag</button>` : ""}
      </div>
    </article>`;
}

/** Tekent alleen de programmategel opnieuw (de kaart blijft staan). */
function hertekenProgramma(el, focusOp, scroll = false, metFocus = true) {
  $("#tegel-programma", el).outerHTML = tegelProgramma();
  const nieuw = $("#tegel-programma", el);
  koppelProgramma(el);
  if (scroll) nieuw.scrollIntoView({ behavior: "smooth", block: "start" });
  const focus = (focusOp && nieuw.querySelector(focusOp)) || nieuw.querySelector("[data-prog]:not([disabled])");
  if (focus && metFocus) focus.focus({ preventScroll: scroll });
}

/** Alle knoppen van één programmategel. `opnieuw(focusOp)` tekent na een wijziging opnieuw. */
function koppelProgTegel(tegel, opnieuw) {
  tegel.querySelectorAll("[data-prog]").forEach((knop) => knop.addEventListener("click", () => {
    const huidig = huidigeProgrammaDag();
    programmaDag = knop.dataset.prog === "vandaag" ? null : plusDagen(huidig, +knop.dataset.prog);
    opnieuw(`[data-prog="${knop.dataset.prog}"]:not([disabled])`);
  }));
  tegel.querySelectorAll("[data-uitje-bewerk]").forEach((k) => k.addEventListener("click", () => {
    const a = data.activiteiten.find((x) => String(x.id) === k.dataset.uitjeBewerk);
    if (a) bewerkUitje(a, {}, () => { sluitDialoog(); opnieuw(); });
  }));
  tegel.querySelectorAll("[data-uitje-nieuw]").forEach((k) => k.addEventListener("click", () => {
    const iso = k.dataset.uitjeNieuw;
    const plek = plekOpDatum(iso) || data.plekken[data.plekken.length - 1];
    bewerkUitje(null, { datum: iso, plekId: plek && plek.id }, () => { sluitDialoog(); opnieuw(); });
  }));
  tegel.querySelectorAll("[data-rit-bewerk]").forEach((k) => k.addEventListener("click", () => {
    const p = data.plekken.find((x) => String(x.id) === k.dataset.ritBewerk);
    if (p) bewerkRit(p, () => { sluitDialoog(); opnieuw(); });
  }));
  tegel.querySelectorAll("[data-vlucht-bewerk]").forEach((k) => k.addEventListener("click", () => {
    const v = data.vluchten.find((x) => String(x.id) === k.dataset.vluchtBewerk);
    if (v) bewerkVlucht(v, () => { sluitDialoog(); opnieuw(); });
  }));
  tegel.querySelectorAll("[data-plek-detail]").forEach((k) => k.addEventListener("click", () => openPlekDetails(k.dataset.plekDetail)));
  tegel.querySelectorAll("[data-prog-notitie]").forEach((k) => k.addEventListener("click", () => bewerkDag(k.dataset.progNotitie)));
}

/** Knoppen van de programmategel: alleen de tegel opnieuw tekenen. */
function koppelProgramma(el) {
  const tegel = $("#tegel-programma", el);
  if (tegel) koppelProgTegel(tegel, (focusOp) => hertekenProgramma(el, focusOp));
}

/** Regel over online inchecken bij een vlucht. */
function incheckHtml(v) {
  const open = incheckenOpent(v);
  if (!open) return "";
  const nu = nuMoment();
  const vertrek = new Date(open.getTime() + INCHECKEN_UREN_VOORAF * 3600000);
  if (nu > vertrek) return "";
  const wanneer = `${dagDatum(naarIso(open))} ${String(open.getHours()).padStart(2, "0")}:${String(open.getMinutes()).padStart(2, "0")}`;
  return nu >= open ?
    `<a class="btn btn--licht btn--klein" href="${INCHECKEN_URL}" target="_blank" rel="noopener">Nu online inchecken</a>` :
    `<span class="vlucht__notitie">Online inchecken vanaf ${wanneer}</span>`;
}

async function vraagMeldingen() {
  try {
    const keuze = await Notification.requestPermission();
    toon(keuze === "granted" ? "Meldingen staan aan." : "Meldingen zijn niet toegestaan.");
  } catch (e) {
    toon("Meldingen werken hier niet. Zet de app eerst op je beginscherm.");
  }
  sluitDialoog();
  tekenOverzicht();
}

/** Venster met alle gegevens van één vlucht (op de telefoon staat in de tegel alleen de kern). */
function toonVlucht(rij) {
  const kopie = rij.cloneNode(true);
  ["role", "tabindex", "data-vlucht", "aria-label"].forEach((a) => kopie.removeAttribute(a));
  const meldKnop = $("#btn-meldingen");
  const v = data.vluchten.find((x) => String(x.id) === rij.dataset.vlucht);
  const html = `
    <div class="tegel tegel--blauw vlucht-detail">${kopie.outerHTML}</div>
    ${meldKnop ? `<div class="btn-rij" style="margin-top:12px"><button class="btn btn--klein" type="button" id="d-meldingen">${meldKnop.textContent}</button></div>` : ""}`;
  openDialoog(v && v.nummer ? `Vlucht ${v.nummer}` : "Vlucht", html, () => true, (f) => {
    const k = $("#d-meldingen", f);
    if (k) k.addEventListener("click", vraagMeldingen);
  });
}

function tegelVluchten() {
  const rijen = data.vluchten.map((v) => {
    const live = liveVlucht(v);
    const vertrek = (live && live.vertrek) || v.vertrekTijd || "--:--";
    const aankomst = (live && live.aankomst) || v.aankomstTijd || "--:--";
    let status = "";
    if (live) {
      const klasse = /Canceled|Diverted/.test(live.ruweStatus) ? "chip--slecht" :
        live.vertragingMin >= 15 || live.ruweStatus === "Delayed" ? "chip--let" : "chip--goed";
      const tekst = live.vertragingMin >= 15 ? `${live.status} · +${live.vertragingMin} min` :
        (live.ruweStatus === "Expected" || live.ruweStatus === "Unknown") ? "Op tijd" : live.status;
      status = `<span class="chip ${klasse}">${esc(tekst)}</span>
        ${live.gate ? `<span class="chip">Gate ${esc(live.gate)}</span>` : ""}
        ${live.terminal ? `<span class="chip">Terminal ${esc(live.terminal)}</span>` : ""}`;
    } else if (vluchtMelding[v.id]) {
      status = `<span>${esc(vluchtMelding[v.id])}</span>`;
    }
    return `
      <div class="vlucht" role="button" tabindex="0" data-vlucht="${esc(v.id)}" aria-label="Vlucht ${esc(v.nummer || "")} ${esc(v.van || "")} naar ${esc(v.naar || "")}: details">
        <div>
          <div class="vlucht__code">${esc(v.van || "???")}</div>
          <div class="vlucht__tijd">${esc(vertrek)}</div>
        </div>
        <div class="vlucht__mid">${icoon("i-plane")}${esc(v.nummer || (v.soort === "heen" ? "Heen" : "Terug"))}<br>${kortDatum(v.datum)}</div>
        <div class="vlucht__rechts">
          <div class="vlucht__code">${esc(v.naar || "???")}</div>
          <div class="vlucht__tijd">${esc(aankomst)}</div>
        </div>
        <div class="vlucht__status">${status}</div>
        <div class="vlucht__status">
          ${v.nummer ? `<a class="vlucht__link" href="https://www.flightradar24.com/data/flights/${encodeURIComponent(v.nummer.toLowerCase())}" target="_blank" rel="noopener">Live volgen</a>` : ""}
          ${v.notitie ? `<span class="vlucht__notitie">${esc(v.notitie)}</span>` : ""}
        </div>
        <div class="vlucht__status">${incheckHtml(v)}
        </div>
      </div>`;
  }).join("");

  return `
    <article class="tegel tegel--blauw tegel--vol tegel--vluchten" aria-label="Vluchten">
      <div class="tegel-kop">
        <p class="tegel__label">${icoon("i-plane")} Vluchten</p>
        ${vluchtApiActief() ? `<button class="icon-btn icon-btn--plat" style="color:#fff" type="button" id="btn-vernieuw-vlucht" aria-label="Vluchtstatus vernieuwen">${icoon("i-refresh")}</button>` : ""}
      </div>
      ${rijen ? `<div class="vluchten">${rijen}</div>` : `<p>Nog geen vluchten. Voeg ze toe bij Instellingen.</p>`}
      ${"Notification" in window && Notification.permission === "default" ?
        `<button class="btn btn--licht btn--klein" type="button" id="btn-meldingen" style="margin-top:10px">Meldingen aanzetten (inchecken${vluchtApiActief() ? ", vertraging" : ""})</button>` : ""}
    </article>`;
}

/* ===== 5b. ROUTE ===== */

// Leaflet-kaarten per scherm ("overzicht" en "route"); elke kaart wordt één keer gemaakt.
const kaarten = {};

/* ----- Tijdbalk op schaal -----
   Alles staat op één tijdas in uren: een verblijf loopt van aankomst tot
   vertrek, een rit duurt zo lang als de reistijd. Zo zie je in één
   oogopslag hoe lang je ergens bent en hoe lang je onderweg bent. */

const TL_STANDAARD_VERTREK = "09:00";

/** "13:00" → 13, "08:45" → 8,75 */
function tijdNaarUren(tijd, standaard = 12) {
  const m = String(tijd || "").match(/^(\d{1,2}):(\d{2})/);
  return m ? +m[1] + +m[2] / 60 : standaard;
}

/** Uren uit een tekst als "± 3,5 u" of "± 1u50 + 1,5 u". Tijdstippen als "12:00" tellen niet mee. */
function urenUitTekst(tekst) {
  let totaal = 0, gevonden = false;
  String(tekst || "").replace(/(\d+(?:[.,]\d+)?)\s*u(?:ur)?(?:\s*(\d{1,2})(?!\s*[:\d]))?/gi, (_, u, min) => {
    totaal += parseFloat(u.replace(",", ".")) + (min ? +min / 60 : 0);
    gevonden = true;
  });
  String(tekst || "").replace(/(\d+)\s*min/gi, (_, min) => { totaal += +min / 60; gevonden = true; });
  return gevonden ? totaal : NaN;
}

/** Reisduur in uren van plek p naar de volgende. */
function reisUren(p) {
  if (p.reisUren !== "" && p.reisUren != null && Number.isFinite(+p.reisUren)) return +p.reisUren;
  const uitTekst = urenUitTekst(p.reistijdNaarVolgende);
  return Number.isFinite(uitTekst) ? uitTekst : 3;
}

/** "3,5 u" / "45 min" */
function urenTekst(uren) {
  if (uren < 1) return `${Math.round(uren * 60)} min`;
  const h = Math.floor(uren), m = Math.round((uren - h) * 60);
  return m ? `${h}u${String(m).padStart(2, "0")}` : `${h} u`;
}

/** Bouwt de lijst met blokken (verblijf / rit / vlucht) met begin en eind in uren vanaf dag 1, 00:00. */
function tijdlijnBlokken() {
  const start = data.reis.vertrek;
  const uurOp = (iso, tijd, standaard) => dagenTussen(start, iso) * 24 + tijdNaarUren(tijd, standaard);
  const heen = data.vluchten.find((v) => v.soort === "heen");
  const terug = data.vluchten.find((v) => v.soort === "terug");
  const blokken = [];

  // Heenvlucht: bekende tijden, anders aankomst rond 15:00 aangenomen.
  // Heenvlucht: bekende tijden, anders aangenomen (vertrek 11:00, aankomst 15:00).
  const VLUCHTDUUR = 3.5;
  let tijdstip = uurOp(start, heen && heen.aankomstTijd, 15);
  if (heen) {
    const vertrek = heen.vertrekTijd ? uurOp(heen.datum || start, heen.vertrekTijd) : tijdstip - VLUCHTDUUR - 0.5;
    blokken.push({ soort: "vlucht", begin: vertrek, eind: tijdstip,
      label: `${heen.van || "?"} → ${heen.naar || "?"}`,
      vervoer: `${heen.nummer || "vlucht"}${heen.vertrekTijd ? "" : " · tijd?"}` });
  }

  data.plekken.forEach((p, i) => {
    const laatste = i === data.plekken.length - 1;
    let eind;
    if (!laatste) {
      eind = Math.max(tijdstip + 1, uurOp(plusDagen(p.van, p.nachten), p.vertrekTijd || TL_STANDAARD_VERTREK, 9));
    } else {
      // Laatste plek: weg naar het vliegveld, ruim 2 uur voor de vlucht.
      const vluchtUur = uurOp(data.reis.terug, terug && terug.vertrekTijd, 12);
      eind = Math.max(tijdstip + 1, vluchtUur - 2.5);
    }
    blokken.push({ soort: "plek", plek: p, nr: i + 1, begin: tijdstip, eind });
    if (!laatste) {
      const duur = reisUren(p);
      const route = routeTussen(p, data.plekken[i + 1]);
      blokken.push({ soort: "rit", plek: p, begin: eind, eind: eind + duur, label: urenTekst(duur),
        vervoer: (p.vervoerNaarVolgende || "auto") + (route ? ` · ${route.km} km` : "") });
      tijdstip = eind + duur;
    } else {
      const vluchtUur = eind + 2.5;
      blokken.push({ soort: "rit", plek: p, begin: eind, eind: vluchtUur, label: "vliegveld", vervoer: "inchecken" });
      if (terug) {
        const aankomst = terug.aankomstTijd ? uurOp(data.reis.terug, terug.aankomstTijd) + 1 : vluchtUur + VLUCHTDUUR; // +1: tijdverschil
        blokken.push({ soort: "vlucht", begin: vluchtUur, eind: Math.max(vluchtUur + 1, aankomst),
          label: `${terug.van || "?"} → ${terug.naar || "?"}`,
          vervoer: `${terug.nummer || "vlucht"}${terug.vertrekTijd ? "" : " · tijd?"}` });
      }
    }
  });
  return blokken;
}

/* Tijdbalk als agenda: één regel per dag (06:00–24:00), elk stuk een blok op echte lengte. */
const TB_VAN = 6, TB_TOT = 24;

/** Uren sinds dag 1, 00:00 voor een moment (Date). */
function urenSindsStart(moment) {
  const start = naarDatum(data.reis.vertrek);
  start.setHours(0, 0, 0, 0);
  return (moment.getTime() - start.getTime()) / 3600000;
}

/** Korte tijd "09:00" uit uren sinds dag 1. */
function tijdUitUren(uren) {
  const h = ((uren % 24) + 24) % 24;
  let uu = Math.floor(h), mm = Math.round((h - uu) * 60);
  if (mm === 60) { uu += 1; mm = 0; }
  return `${String(uu % 24).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
}

function tijdbalkHtml() {
  if (!data.plekken.length) return `<p class="leeg">Nog geen plekken.</p>`;
  const blokken = tijdlijnBlokken();
  const aantalDagen = dagenTussen(data.reis.vertrek, data.reis.terug) + 1;
  const nu = urenSindsStart(nuMoment());
  const procent = (t, d) => (Math.min(Math.max(t - d * 24, TB_VAN), TB_TOT) - TB_VAN) / (TB_TOT - TB_VAN) * 100;
  const uitjes = (data.activiteiten || []).filter((a) => a.datum && a.datum >= data.reis.vertrek && a.datum <= data.reis.terug);

  const rij = (d) => {
    const iso = plusDagen(data.reis.vertrek, d);
    const begin = d * 24 + TB_VAN, eind = d * 24 + TB_TOT;
    let html = "";
    blokken.filter((b) => b.eind > begin && b.begin < eind).forEach((b) => {
      const l = procent(b.begin, d), w = procent(b.eind, d) - l;
      if (w < 0.6) return;
      const pos = `left:${l.toFixed(2)}%;width:${w.toFixed(2)}%`;
      if (b.soort === "plek") {
        const kleur = geldigeKleur(b.plek.kleur);
        const begintHier = b.begin >= begin;
        html += `<div class="tb-blok ${b.begin <= nu && nu < b.eind && nu >= begin && nu < eind ? "tb-blok--nu" : ""}" style="${pos};background:${kleur};color:${tekstKleur(kleur)}" title="${esc(b.plek.naam)}">
          ${w > 13 ? `<b>${esc(b.plek.naam)}</b>${begintHier && w > 28 ? `<span>vanaf ${tijdUitUren(b.begin)}</span>` : ""}` : ""}</div>`;
      } else {
        const vlucht = b.soort === "vlucht";
        const titel = vlucht ? (b.vervoer || "").split(" · ")[0] : b.label;
        const tijd = tijdUitUren(b.begin);
        html += `<div class="tb-blok tb-blok--${vlucht ? "vlucht" : "rit"}" style="${pos}" title="${esc(`${b.label} · ${b.vervoer} · ${tijdUitUren(b.begin)}–${tijdUitUren(b.eind)}`)}">
          ${w > 9 ? `<b>${esc(titel)}</b><span>${tijd}</span>` : ""}</div>`;
      }
    });
    uitjes.filter((a) => a.datum === iso).forEach((a) => {
      const t = d * 24 + tijdNaarUren(a.tijd, 10);
      const l = Math.min(procent(t, d), 62);
      html += `<span class="tb-uitje ${a.status === "idee" ? "tb-uitje--idee" : ""} ${t < nu ? "tb-uitje--voorbij" : ""}" style="left:${l.toFixed(2)}%" title="${esc(a.titel)}">${icoon("i-star")}<b>${a.tijd ? esc(a.tijd) : "tijd?"}</b> ${esc(a.titel)}</span>`;
    });
    // Wat al geweest is wordt grijs (een laag die de kleur eruit haalt, tot 'nu').
    const voorbij = nu >= eind;
    if (voorbij || nu > begin) html += `<div class="tb-voorbij" style="width:${voorbij ? 100 : procent(nu, d).toFixed(2)}%"></div>`;
    if (nu >= begin && nu < eind) html += `<div class="tb-nu" style="left:${procent(nu, d).toFixed(2)}%"><span>nu</span></div>`;
    const datum = naarDatum(iso);
    return `<div class="tb-rij ${iso === vandaag() ? "vandaag" : ""} ${voorbij ? "voorbij" : ""}" role="button" tabindex="0" data-tb-dag="${iso}" aria-label="Programma van ${dagDatum(iso)} openen">
      <div class="tb-datum"><small>${DAGEN_KORT[datum.getDay()]}</small>${kortDatum(iso)}</div>
      <div class="tb-spoor">${html}</div></div>`;
  };

  const uren = (extra = "") => `<div class="tb-uren ${extra}" aria-hidden="true"><span>06</span><span>09</span><span>12</span><span>15</span><span>18</span><span>21</span><span>24</span></div>`;
  const helft = Math.ceil(aantalDagen / 2);
  const kolommen = [[], []];
  for (let d = 0; d < aantalDagen; d++) kolommen[d < helft ? 0 : 1].push(rij(d));
  return `<div class="tijdbalk">${kolommen.map((k, i) => `<div class="tb-kolom">${uren(i ? "tb-uren--2" : "")}${k.join("")}</div>`).join("")}</div>
    <p class="hint tb-legenda"><span><span class="tb-legenda__blok" style="background:#F4C430"></span> verblijf</span><span><span class="tb-legenda__blok tb-blok--rit"></span> rijden</span><span><span class="tb-legenda__blok tb-blok--vlucht"></span> vliegen</span><span class="tb-legenda__uit">${icoon("i-star")} uitje</span><span>lengte = echte tijd</span></p>`;
}

/** Tijdbalk als tegel (dashboard en Route-scherm). */
function tegelTijdbalk() {
  return `
    <article class="tegel tegel--wit tegel--vol tegel--tijdbalk" aria-label="Tijdbalk per dag, van 06:00 tot 24:00">
      <p class="tegel__label">${icoon("i-grid")} Tijdbalk</p>
      ${tijdbalkHtml()}
    </article>`;
}

/**
 * Tekent de kaart met route en pins in het element met id `houderId`.
 * Een tik op een pin opent de details van die plek (verblijf, bevestiging, uitjes, kosten).
 */
function tekenKaart(nuPlek, houderId = "kaart", hintId = "kaart-hint") {
  const houder = document.getElementById(houderId);
  if (!houder) return;
  if (typeof L === "undefined") {
    houder.innerHTML = `<p class="melding melding--licht" style="margin:16px">De kaart kan niet laden (geen internet?).</p>`;
    return;
  }
  let k = kaarten[houderId];
  // Leaflet bindt aan een element; omdat we het scherm opnieuw tekenen, verplaatsen we de kaart mee.
  if (!k) {
    // De kaart wordt gemaakt terwijl het element al in de pagina staat,
    // anders meet Leaflet een grootte van 0 en blijft de routelijn onzichtbaar.
    const el = document.createElement("div");
    el.style.height = "100%";
    houder.appendChild(el);
    const kaart = L.map(el, { scrollWheelZoom: false, tap: true }).setView([31.8, -6], 6);
    // Kaartondergrond van OpenStreetMap. Hun tegelservers vragen om een website-adres
    // (Referer): werkt via http(s), dus GitHub Pages of een lokale server, niet als los bestand.
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      // crossOrigin: tegels als gewone (CORS-)verzoeken, zodat de app kan zien of een tegel
      // echt gelukt is en alleen goede tegels voor offline bewaart.
      crossOrigin: true,
      referrerPolicy: "strict-origin-when-cross-origin",
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
    }).addTo(kaart)
      // Laadt de ondergrond niet (geen internet, of een omgeving die kaartplaatjes blokkeert)? Zeg het dan.
      .on("tileerror", () => {
        const hint = document.getElementById(hintId);
        if (hint) hint.textContent = location.protocol === "file:" ?
          "De kaartondergrond werkt niet als je index.html als los bestand opent. Open de app via GitHub Pages of een lokale server (zie README)." :
          "De kaartondergrond laadt nu niet (geen internet?). Pins en route kloppen wel.";
      });
    k = kaarten[houderId] = { kaart, el, laag: null };
  }
  houder.appendChild(k.el);
  const kaart = k.kaart;

  if (k.laag) k.laag.remove();
  const laag = k.laag = L.layerGroup().addTo(kaart);

  const punten = data.plekken.filter((p) => Number.isFinite(+p.lat) && Number.isFinite(+p.lon)).map((p) => [+p.lat, +p.lon]);
  // Per rit: de echte weg als die bekend is, anders een rechte stippellijn.
  for (let i = 0; i < data.plekken.length - 1; i++) {
    const a = data.plekken[i], b = data.plekken[i + 1];
    if (![a.lat, a.lon, b.lat, b.lon].every((x) => Number.isFinite(+x))) continue;
    const route = routeTussen(a, b);
    if (route) {
      L.polyline(route.punten, { color: "#FFFFFF", weight: 7, opacity: 0.9, interactive: false }).addTo(laag);
      L.polyline(route.punten, { color: geldigeKleur(a.kleur), weight: 4, opacity: 0.95 })
        .bindTooltip(`${a.naam} → ${b.naam}: ${route.km} km`, { sticky: true })
        .addTo(laag);
    } else {
      L.polyline([[+a.lat, +a.lon], [+b.lat, +b.lon]], { color: "#161616", weight: 3, dashArray: "4 10", lineCap: "round", opacity: 0.8 }).addTo(laag);
    }
  }

  const geplaatst = []; // al getekende pins, om overlap te voorkomen
  data.plekken.forEach((p, i) => {
    if (!Number.isFinite(+p.lat) || !Number.isFinite(+p.lon)) return;
    const kleur = geldigeKleur(p.kleur);
    // Ligt deze plek (bijna) op dezelfde plek als een eerdere? Schuif de pin dan opzij,
    // zodat bv. Marrakech aan het begin (1) en eind (7) van de reis allebei zichtbaar zijn.
    const overlap = geplaatst.filter((q) => Math.abs(q[0] - p.lat) < 0.05 && Math.abs(q[1] - p.lon) < 0.05).length;
    geplaatst.push([+p.lat, +p.lon]);
    L.marker([+p.lat, +p.lon], {
      title: `${i + 1}. ${p.naam}: details openen`,
      alt: `${i + 1}. ${p.naam}`,
      icon: L.divIcon({
        className: "",
        html: `<div class="kaart-pin" style="background:${kleur};color:${tekstKleur(kleur)}"><span>${i + 1}</span></div>`,
        iconSize: [34, 34], iconAnchor: [17 - overlap * 38, 34]
      })
    }).addTo(laag).on("click", () => openPlekDetails(p.id));

    // Label onder de pin: nummer, naam en (als bekend) het weer met min–max. Overlappende plekken stapelen hun labels.
    const w = weerOpKaart(p);
    const wi = w ? weerInfo(w.code) : null;
    // Ligt er een andere plek vlak onder deze (bv. Skoura boven Ouarzazate)? Dan het label boven de pin.
    const erboven = overlap === 0 && data.plekken.some((q) => q !== p && Number.isFinite(+q.lat) &&
      +p.lat - +q.lat > 0.05 && +p.lat - +q.lat < 0.6 && Math.abs(+q.lon - +p.lon) < 0.6);
    const uitleg = w ? `${p.naam}, ${kortDatum(p.van)}: ${wi.label}, ${w.min}–${w.max}° (${w.bron === "verwachting" ? "verwachting" : "zelfde dagen vorig jaar"})` : p.naam;
    L.marker([+p.lat, +p.lon], {
      title: uitleg, alt: uitleg, keyboard: false,
      icon: L.divIcon({
        className: "kaart-weer-icon",
        html: `<div class="kaart-weer ${w && w.bron === "verwachting" ? "" : "kaart-weer--indicatie"}"><b style="background:${kleur};color:${tekstKleur(kleur)}">${i + 1}</b><span class="kaart-weer__naam">${esc(p.naam)}</span>${w ? `${icoon(wi.icoon)}<span>${w.min}–${w.max}°</span>` : ""}</div>`,
        iconSize: [0, 0], iconAnchor: erboven ? [0, 64] : [-overlap * 38, -6 - overlap * 26]
      })
    }).addTo(laag).on("click", () => openPlekDetails(p.id));

    if (nuPlek && nuPlek.id === p.id) {
      L.marker([+p.lat, +p.lon], {
        interactive: false, keyboard: false,
        icon: L.divIcon({ className: "kaart-hier-icon", html: `<span class="kaart-hier">Jij bent hier</span>`, iconSize: [92, 24], iconAnchor: [46, 66] })
      }).addTo(laag);
    }
  });

  // Na het tonen van het scherm de afmetingen opnieuw meten.
  requestAnimationFrame(() => {
    kaart.invalidateSize({ pan: false });
    if (punten.length) kaart.fitBounds(punten, { padding: [36, 36], animate: false });
    else kaart.setView([31.8, -7.1], 5, { animate: false });
    // De lijn opnieuw tekenen nu de afmetingen kloppen.
    laag.eachLayer((l) => { if (l.redraw) l.redraw(); });
  });
}

/* ===== 5c. BUDGET ===== */

function tekenBudget() {
  const el = $("#scherm-budget");
  const besteed = totaalBesteed();
  const budget = Number(data.reis.budget) || 0;
  const over = budget - besteed;
  const procent = budget ? Math.min(100, Math.round((besteed / budget) * 100)) : 0;
  const personen = Math.max(1, Number(data.reis.reizigers) || 1);
  $("#topbar-kicker").textContent = `Budget ${euro(budget)} · koers ${getalFormat.format(data.reis.koers)} MAD`;

  const perCategorie = CATEGORIEEN_BUDGET.map((c) => ({
    ...c, bedrag: data.uitgaven.filter((u) => u.categorie === c.id).reduce((s, u) => s + naarEuro(u), 0)
  }));
  const max = Math.max(1, ...perCategorie.map((c) => c.bedrag));

  // Standaarddatum voor een nieuwe uitgave: vandaag, of de vertrekdatum als de reis nog moet beginnen.
  const standaardDatum = vandaag();

  const uitgaven = [...data.uitgaven].sort((a, b) => (b.datum || "").localeCompare(a.datum || ""));

  el.innerHTML = `
    <h2 class="sr-only">Budget</h2>
    <div class="bento">
      <article class="tegel tegel--breed">
        <h2>Uitgave toevoegen</h2>
        <form id="form-uitgave" novalidate>
          <div class="veld-rij">
            <div class="veld">
              <label for="u-bedrag">Bedrag</label>
              <input id="u-bedrag" name="bedrag" inputmode="decimal" autocomplete="off" required placeholder="0,00">
            </div>
            <fieldset class="veld" style="border:0;padding:0;margin:0 0 12px">
              <legend>Valuta</legend>
              <div class="segment">
                <label><input type="radio" name="valuta" value="EUR" checked><span>EUR</span></label>
                <label><input type="radio" name="valuta" value="MAD"><span>MAD</span></label>
              </div>
            </fieldset>
          </div>
          <p class="hint" id="u-omrekening" aria-live="polite"></p>
          <div class="veld-rij">
            <div class="veld">
              <label for="u-categorie">Categorie</label>
              <select id="u-categorie" name="categorie">${CATEGORIEEN_BUDGET.map((c) => `<option value="${c.id}">${c.naam}</option>`).join("")}</select>
            </div>
            <div class="veld">
              <label for="u-datum">Datum</label>
              <input id="u-datum" name="datum" type="date" value="${standaardDatum}">
            </div>
          </div>
          <div class="veld">
            <label for="u-notitie">Notitie</label>
            <input id="u-notitie" name="notitie" autocomplete="off" placeholder="bv. tajine in Fès">
          </div>
          <label class="vink-rij"><input type="checkbox" name="betaald" id="u-betaald" checked> Al betaald</label>
          <button class="btn" type="submit">${icoon("i-plus")} Toevoegen</button>
        </form>
      </article>
      <article class="tegel tegel--terracotta tegel--breed">
        <p class="tegel__label">Resterend</p>
        <p class="tegel__groot" style="font-size:2.6rem">${euro(over)}</p>
        <p class="tegel__sub">${euro(besteed)} uitgegeven of geboekt van ${euro(budget)} · ${procent}%</p>
        <div class="balk" aria-hidden="true"><span style="width:${procent}%"></span></div>
      </article>
      <article class="tegel tegel--saffraan">
        <p class="tegel__label">Nog te betalen</p>
        <p class="tegel__middel">${euro(totaalOpen(), true)}</p>
        <p class="tegel__sub">${data.uitgaven.filter((u) => !u.betaald).length} posten open</p>
      </article>
      <article class="tegel tegel--mint">
        <p class="tegel__label">Per persoon</p>
        <p class="tegel__middel">${euro(besteed / personen)}</p>
        <p class="tegel__sub">${personen} reiziger${personen === 1 ? "" : "s"} · al betaald ${euro(besteed - totaalOpen())}</p>
      </article>


      <article class="tegel tegel--breed">
        <h2>Per categorie</h2>
        ${perCategorie.map((c) => `
          <div class="cat-rij">
            <span class="cat-rij__naam">${c.naam}</span>
            <span class="cat-rij__bedrag">${euro(c.bedrag)}</span>
            <div class="balk" role="img" aria-label="${c.naam}: ${euro(c.bedrag)}"><span style="width:${Math.round((c.bedrag / max) * 100)}%;background:${c.kleur}"></span></div>
          </div>`).join("")}
        <p class="koers-regel"><strong>Koers: 1 € = ${getalFormat.format(data.reis.koers)} MAD</strong><br>
          <span class="hint">${koersUitleg()}</span></p>
      </article>

      <article class="tegel tegel--vol">
        <h2>Uitgavenlijst</h2>
        ${uitgaven.length ? `<ul class="uitgaven">${uitgaven.map((u) => {
          const cat = CATEGORIEEN_BUDGET.find((c) => c.id === u.categorie) || CATEGORIEEN_BUDGET[5];
          return `
            <li class="uitgave">
              <div>
                <div class="uitgave__titel">${esc(u.notitie || cat.naam)}</div>
                <div class="uitgave__meta"><span class="stip" style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${cat.kleur};margin-right:4px" aria-hidden="true"></span>${cat.naam} · ${u.datum ? kortDatum(u.datum) : "geen datum"}</div>
              </div>
              <div class="uitgave__bedrag">${euro(naarEuro(u), true)}${u.valuta === "MAD" ? `<small>${getalFormat.format(u.bedrag)} MAD</small>` : ""}
                <button class="chip ${u.betaald ? "chip--goed" : "chip--let"} chip-knop" type="button" data-betaald="${esc(u.id)}"
                  aria-label="${esc(u.notitie || cat.naam)}: ${u.betaald ? "betaald" : "nog te betalen"}. Tik om te wijzigen.">${u.betaald ? "Betaald" : "Nog betalen"}</button></div>
              <button class="icon-btn icon-btn--plat" type="button" data-verwijder-uitgave="${esc(u.id)}" aria-label="Uitgave ${esc(u.notitie || cat.naam)} verwijderen">${icoon("i-trash")}</button>
            </li>`;
        }).join("")}</ul>` : `<p class="leeg">Nog geen uitgaven.</p>`}
      </article>
    </div>`;

  const form = $("#form-uitgave", el);
  const omrekening = $("#u-omrekening", el);
  const toonOmrekening = () => {
    const bedrag = leesGetal(form.bedrag.value);
    const valuta = form.valuta.value;
    omrekening.textContent = Number.isFinite(bedrag) && bedrag > 0 ?
      (valuta === "MAD" ? `≈ ${euro(bedrag / data.reis.koers, true)}` : `≈ ${getalFormat.format(bedrag * data.reis.koers)} MAD`) : "";
  };
  form.addEventListener("input", toonOmrekening);
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const bedrag = leesGetal(form.bedrag.value);
    if (!Number.isFinite(bedrag) || bedrag <= 0) {
      toon("Vul een geldig bedrag in.");
      form.bedrag.focus();
      return;
    }
    data.uitgaven.push({
      id: nieuwId(), bedrag: Math.round(bedrag * 100) / 100, valuta: form.valuta.value,
      categorie: form.categorie.value, datum: form.datum.value || vandaag(), notitie: form.notitie.value.trim(),
      betaald: form.betaald.checked
    });
    bewaar();
    toon("Uitgave toegevoegd.");
    $("#u-bedrag").focus();
  });

  el.querySelectorAll("[data-betaald]").forEach((knop) => knop.addEventListener("click", () => {
    const u = data.uitgaven.find((x) => String(x.id) === knop.dataset.betaald);
    if (!u) return;
    u.betaald = !u.betaald;
    bewaar();
    toon(u.betaald ? "Gemarkeerd als betaald." : "Gemarkeerd als nog te betalen.");
  }));
  el.querySelectorAll("[data-verwijder-uitgave]").forEach((knop) => knop.addEventListener("click", async () => {
    if (!(await vraag("Deze uitgave verwijderen?"))) return;
    data.uitgaven = data.uitgaven.filter((u) => String(u.id) !== knop.dataset.verwijderUitgave);
    bewaar();
    toon("Uitgave verwijderd.");
  }));
}

/* ===== 5d. LIJSTEN ===== */

let lijstWeergave = "todos"; // welke lijst op het scherm Lijsten staat

function tekenLijsten() {
  const el = $("#scherm-lijsten");
  const vt = voortgang(data.todos), vp = voortgang(data.paklijst);
  $("#topbar-kicker").textContent = `To-do ${vt.procent}% · paklijst ${vp.procent}%`;

  const itemHtml = (item, lijstNaam) => `
    <li class="item ${item.klaar ? "klaar" : ""}">
      <button class="vink" type="button" aria-pressed="${item.klaar}" data-vink="${lijstNaam}" data-id="${esc(item.id)}"
              aria-label="${esc(item.tekst)} ${item.klaar ? "(klaar)" : ""}">
        <span class="vink__box">${icoon("i-check")}</span>
      </button>
      <button class="item__tekst" type="button" data-item="${lijstNaam}" data-id="${esc(item.id)}" aria-label="${esc(item.tekst)}: meer informatie">
        <span>${esc(item.tekst)}</span>
        ${item.deadline || item.notitie || veiligeLink(item.link) ? `<small class="item__meer">${[
          item.deadline ? `uiterlijk ${dagDatum(item.deadline)}` : "",
          item.notitie ? esc(item.notitie.split("\n")[0]) : "",
          !item.notitie && veiligeLink(item.link) ? "link" : ""].filter(Boolean).join(" · ")}</small>` : ""}
      </button>
      <button class="icon-btn icon-btn--plat" type="button" data-wis="${lijstNaam}" data-id="${esc(item.id)}" aria-label="${esc(item.tekst)} verwijderen">${icoon("i-trash")}</button>
    </li>`;

  el.innerHTML = `
    <h2 class="sr-only">Lijsten</h2>
    <div class="bento">
      <article class="tegel tegel--vol" ${lijstWeergave === "todos" ? "" : "hidden"}>
        <h2>To-do's</h2>
        ${data.todos.length ? `<ul class="lijst">${data.todos.map((t) => itemHtml(t, "todos")).join("")}</ul>` : `<p class="leeg">Alles gedaan of nog niets toegevoegd.</p>`}
        <form class="toevoeg" id="form-todo">
          <label class="sr-only" for="todo-tekst">Nieuwe to-do</label>
          <input id="todo-tekst" autocomplete="off" placeholder="Nieuwe to-do">
          <button class="btn" type="submit" aria-label="To-do toevoegen">${icoon("i-plus")}</button>
        </form>
      </article>

      <article class="tegel tegel--vol" ${lijstWeergave === "paklijst" ? "" : "hidden"}>
        <h2>Paklijst</h2>
        ${CATEGORIEEN_PAK.map((c) => {
          const items = data.paklijst.filter((p) => p.categorie === c.id);
          const v = voortgang(items);
          return `
            <section class="pak-cat" aria-label="${c.naam}">
              <h3>${c.naam} <small>${v.klaar}/${v.totaal}</small></h3>
              ${items.length ? `<ul class="lijst">${items.map((p) => itemHtml(p, "paklijst")).join("")}</ul>` : `<p class="leeg">Leeg</p>`}
            </section>`;
        }).join("")}
        <form class="toevoeg toevoeg--pak" id="form-pak">
          <label class="sr-only" for="pak-tekst">Nieuw item</label>
          <input id="pak-tekst" autocomplete="off" placeholder="Nieuw item">
          <label class="sr-only" for="pak-cat">Categorie</label>
          <select id="pak-cat">${CATEGORIEEN_PAK.map((c) => `<option value="${c.id}">${c.naam}</option>`).join("")}</select>
          <button class="btn" type="submit">${icoon("i-plus")} Toevoegen</button>
        </form>
      </article>
    </div>`;

  el.querySelectorAll("[data-vink]").forEach((knop) => knop.addEventListener("click", () => {
    const item = data[knop.dataset.vink].find((x) => String(x.id) === knop.dataset.id);
    if (!item) return;
    item.klaar = !item.klaar;
    bewaar();
    // Focus terugzetten op dezelfde knop na opnieuw tekenen.
    const zelfde = document.querySelector(`[data-vink="${knop.dataset.vink}"][data-id="${CSS.escape(knop.dataset.id)}"]`);
    if (zelfde) zelfde.focus();
  }));
  el.querySelectorAll("[data-item]").forEach((knop) => knop.addEventListener("click", () => {
    const item = data[knop.dataset.item].find((x) => String(x.id) === knop.dataset.id);
    if (item) bewerkLijstItem(knop.dataset.item, item);
  }));
  el.querySelectorAll("[data-wis]").forEach((knop) => knop.addEventListener("click", () => {
    data[knop.dataset.wis] = data[knop.dataset.wis].filter((x) => String(x.id) !== knop.dataset.id);
    bewaar();
    toon("Verwijderd.");
  }));

  $("#form-todo", el).addEventListener("submit", (e) => {
    e.preventDefault();
    const tekst = $("#todo-tekst").value.trim();
    if (!tekst) return;
    data.todos.push({ id: nieuwId(), tekst, klaar: false });
    bewaar();
    $("#todo-tekst").focus();
  });
  $("#form-pak", el).addEventListener("submit", (e) => {
    e.preventDefault();
    const tekst = $("#pak-tekst").value.trim();
    const categorie = $("#pak-cat").value;
    if (!tekst) return;
    data.paklijst.push({ id: nieuwId(), tekst, categorie, klaar: false });
    bewaar();
    $("#pak-cat").value = categorie;
    $("#pak-tekst").focus();
  });
}

/** Venster met meer informatie bij een to-do of paklijst-item. */
function bewerkLijstItem(lijst, item) {
  const pak = lijst === "paklijst";
  const link = veiligeLink(item.link);
  const html = `
    <div class="sectie">
      <div class="veld"><label for="l-tekst">${pak ? "Item" : "To-do"}</label><input id="l-tekst" name="tekst" required value="${esc(item.tekst)}"></div>
      ${pak ? `<div class="veld"><label for="l-cat">Categorie</label><select id="l-cat" name="categorie">${CATEGORIEEN_PAK.map((c) =>
        `<option value="${c.id}" ${c.id === item.categorie ? "selected" : ""}>${c.naam}</option>`).join("")}</select></div>` :
        `<div class="veld"><label for="l-deadline">Uiterlijk</label><input id="l-deadline" name="deadline" type="date" value="${esc(item.deadline || "")}"></div>`}
      <div class="veld"><label for="l-notitie">Meer informatie</label><textarea id="l-notitie" name="notitie" rows="5" placeholder="${pak ? "Bv. wie neemt het mee, hoeveel, waar ligt het" : "Bv. wie regelt het, hoe, contactgegevens"}">${esc(item.notitie || "")}</textarea></div>
      <div class="veld"><label for="l-link">Link</label><input id="l-link" name="link" type="url" inputmode="url" placeholder="https://" value="${esc(item.link || "")}"></div>
      ${link ? `<p><a href="${esc(link)}" target="_blank" rel="noopener">Link openen</a></p>` : ""}
      <label class="veld-vink"><input type="checkbox" name="klaar" ${item.klaar ? "checked" : ""}> ${pak ? "Ingepakt" : "Klaar"}</label>
    </div>
    <div class="btn-rij">
      <button class="btn" type="submit">${icoon("i-check")} Opslaan</button>
      <button class="btn btn--licht" type="button" id="l-wis">${icoon("i-trash")} Verwijderen</button>
    </div>`;
  openDialoog(pak ? "Paklijst" : "To-do", html, (f) => {
    const tekst = f.tekst.value.trim();
    if (!tekst) { toon("Vul de tekst in."); f.tekst.focus(); return false; }
    item.tekst = tekst;
    item.notitie = f.notitie.value.trim();
    item.link = f.link.value.trim();
    item.klaar = f.klaar.checked;
    if (pak) item.categorie = f.categorie.value; else item.deadline = f.deadline.value;
    bewaar();
    toon("Opgeslagen.");
  }, (f) => {
    $("#l-wis", f).addEventListener("click", async () => {
      if (!(await vraag("Dit item verwijderen?"))) return;
      data[lijst] = data[lijst].filter((x) => x !== item);
      bewaar();
      sluitDialoog();
      toon("Verwijderd.");
    });
  });
}

/* ----- Praten met AI -----
   De vraag gaat met de reisgegevens naar de Supabase-functie "praat" (die Claude aanroept).
   Het antwoord bevat voorgestelde wijzigingen; die gebeuren pas na "Toepassen". */
let aiGesprek = []; // { rol: "ik" | "ai", tekst, wijzigingen?, toegepast? }

const AI_VELDEN = {
  activiteiten: ["titel", "datum", "tijd", "plekId", "status", "link", "notitie"],
  todos: ["tekst", "klaar", "deadline", "notitie", "link"],
  paklijst: ["tekst", "categorie", "klaar", "notitie", "link"],
  uitgaven: ["bedrag", "valuta", "categorie", "datum", "notitie", "betaald"],
  plekken: ["verblijf", "bevestiging", "checkin", "notitie", "link", "vertrekTijd", "reisUren", "vervoerNaarVolgende"],
  vluchten: ["nummer", "datum", "vertrekTijd", "aankomstTijd"]
};

function aiGegevens() {
  const r = data.reis;
  return {
    reis: { titel: r.titel, vertrek: r.vertrek, terug: r.terug, reizigers: r.reizigers, budget: r.budget, koersMadPerEuro: r.koers },
    plekken: data.plekken.map((p) => ({ id: p.id, naam: p.naam, van: p.van, nachten: p.nachten, verblijf: p.verblijf, bevestiging: p.bevestiging,
      checkin: p.checkin, notitie: p.notitie, link: p.link, reistijdNaarVolgende: p.reistijdNaarVolgende, vervoerNaarVolgende: p.vervoerNaarVolgende,
      vertrekTijdNaarVolgende: p.vertrekTijd || TL_STANDAARD_VERTREK, reisUren: reisUren(p) })),
    vluchten: data.vluchten, activiteiten: data.activiteiten, todos: data.todos, paklijst: data.paklijst,
    uitgaven: data.uitgaven, dagNotities: data.dagNotities
  };
}

/** Voert één voorgestelde wijziging uit. Geeft true als het lukte. */
function pasAiWijzigingToe(w) {
  let velden = {};
  try { velden = JSON.parse(w.velden_json || "{}") || {}; } catch (e) { return false; }
  if (w.lijst === "dagNotities") {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(w.id)) return false;
    const tekst = w.actie === "verwijderen" ? "" : String(velden.tekst ?? "").trim();
    if (tekst) data.dagNotities[w.id] = tekst; else delete data.dagNotities[w.id];
    return true;
  }
  const toegestaan = AI_VELDEN[w.lijst];
  const lijst = data[w.lijst];
  if (!toegestaan || !Array.isArray(lijst)) return false;
  const schoon = {};
  toegestaan.forEach((k) => { if (k in velden) schoon[k] = velden[k]; });
  if (w.lijst === "plekken" && "reisUren" in schoon) {
    const uren = Number(schoon.reisUren);
    if (!Number.isFinite(uren) || uren <= 0 || uren > 24) return false;
    schoon.reisUren = uren; schoon.reistijdNaarVolgende = urenTekst(uren);
  }
  if (w.lijst === "plekken" && "vervoerNaarVolgende" in schoon && !VERVOERMIDDELEN.includes(schoon.vervoerNaarVolgende)) return false;
  if ("bedrag" in schoon) { schoon.bedrag = Math.round(Number(schoon.bedrag) * 100) / 100; if (!Number.isFinite(schoon.bedrag)) return false; }
  if ("plekId" in schoon) { const p = data.plekken.find((x) => String(x.id) === String(schoon.plekId)); if (!p) return false; schoon.plekId = p.id; }
  const item = lijst.find((x) => String(x.id) === String(w.id));
  if (w.actie === "toevoegen") {
    if (w.lijst === "plekken" || w.lijst === "vluchten") return false;
    const basis = { activiteiten: { titel: "", status: "geboekt" }, todos: { tekst: "", klaar: false }, paklijst: { tekst: "", categorie: "overig", klaar: false },
      uitgaven: { bedrag: 0, valuta: "EUR", categorie: "overig", datum: vandaag(), notitie: "", betaald: false } }[w.lijst];
    const nieuw = { id: nieuwId(), ...basis, ...schoon };
    if (w.lijst === "paklijst" && !CATEGORIEEN_PAK.some((c) => c.id === nieuw.categorie)) nieuw.categorie = CATEGORIEEN_PAK[0].id;
    if (w.lijst === "activiteiten" && nieuw.plekId === undefined) { const p = plekOpDatum(nieuw.datum) || data.plekken[0]; if (p) nieuw.plekId = p.id; }
    if (!(nieuw.titel || nieuw.tekst || nieuw.bedrag)) return false;
    lijst.push(nieuw);
    return true;
  }
  if (!item) return false;
  if (w.actie === "wijzigen") { Object.assign(item, schoon); return true; }
  if (w.actie === "verwijderen" && w.lijst !== "plekken" && w.lijst !== "vluchten") { data[w.lijst] = lijst.filter((x) => x !== item); return true; }
  return false;
}

/* Inspreken via de spraakherkenning van de browser (Safari/Chrome). Na een korte stilte wordt het bericht verstuurd. */
const SpraakHerkenning = window.SpeechRecognition || window.webkitSpeechRecognition || null;
function koppelSpraak(knop, vak, verstuur) {
  let herkenner = null;
  const stop = () => { if (herkenner) herkenner.stop(); };
  knop.addEventListener("click", () => {
    if (herkenner) { stop(); return; }
    herkenner = new SpraakHerkenning();
    herkenner.lang = "nl-NL";
    herkenner.interimResults = true;
    herkenner.continuous = false;
    const begin = vak.value ? vak.value.trimEnd() + " " : "";
    let definitief = "";
    herkenner.onresult = (e) => {
      let tussen = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        if (e.results[i].isFinal) definitief += e.results[i][0].transcript; else tussen += e.results[i][0].transcript;
      }
      vak.value = begin + definitief + tussen;
    };
    herkenner.onerror = (e) => { if (e.error === "not-allowed") toon("Geef de app toegang tot de microfoon, of gebruik de microfoon op het toetsenbord."); };
    herkenner.onend = () => {
      herkenner = null;
      knop.classList.remove("ai-mic--aan");
      knop.setAttribute("aria-pressed", "false");
      if (definitief.trim()) verstuur();
    };
    knop.classList.add("ai-mic--aan");
    knop.setAttribute("aria-pressed", "true");
    try { herkenner.start(); } catch (e) { herkenner = null; knop.classList.remove("ai-mic--aan"); toon("Inspreken lukt hier niet; gebruik de microfoon op het toetsenbord."); }
  });
}

/** Geschat AI-tegoed: het bedrag uit Instellingen min de kosten die de functie per vraag teruggeeft. */
function aiSaldo() {
  const ai = data.reis.ai || { tegoed: 5, besteed: 0 };
  return (Number(ai.tegoed) || 0) - (Number(ai.besteed) || 0);
}
function aiSaldoTekst() {
  const ai = data.reis.ai || { tegoed: 5, besteed: 0 };
  const dollar = (x) => `$${(Math.round(x * 100) / 100).toFixed(2).replace(".", ",")}`;
  return `AI-tegoed: ± ${dollar(aiSaldo())} over (schatting; ${dollar(Number(ai.besteed) || 0)} gebruikt sinds je het instelde).`;
}

function openAi() {
  const berichten = () => aiGesprek.map((b, i) => `
    <div class="ai-bericht ai-bericht--${b.rol}">
      <p>${esc(b.tekst).replace(/\n/g, "<br>")}</p>
      ${b.wijzigingen && b.wijzigingen.length ? `
        <ul class="ai-wijzigingen">${b.wijzigingen.map((w) => `<li>${icoon(w.actie === "verwijderen" ? "i-trash" : w.actie === "toevoegen" ? "i-plus" : "i-edit")}<span>${esc(w.uitleg)}</span></li>`).join("")}</ul>
        ${b.toegepast ? `<p class="hint">${esc(b.toegepast)}</p>` :
          `<div class="btn-rij"><button class="btn btn--klein" type="button" data-ai-toepassen="${i}">${icoon("i-check")} Toepassen</button>
           <button class="btn btn--licht btn--klein" type="button" data-ai-laat="${i}">Niet doen</button></div>`}` : ""}
    </div>`).join("") || `<p class="hint">Vraag iets of laat iets aanpassen, bijvoorbeeld: "Zet zaterdag om 19:00 een hammam in het programma", "Voeg zonnebrand toe aan de paklijst" of "Wat moet er nog betaald worden?". Je ziet altijd eerst wat er verandert.</p>`;
  const html = `
    <div class="ai-gesprek" id="ai-gesprek" aria-live="polite">${berichten()}</div>
    <div class="ai-invoer">
      <label class="sr-only" for="ai-vraag">Je bericht</label>
      <textarea id="ai-vraag" name="vraag" rows="2" placeholder="Typ of spreek je vraag of wijziging…"></textarea>
      <div class="ai-knoppen">
        ${SpraakHerkenning ? `<button class="btn btn--licht" type="button" id="ai-mic" aria-label="Inspreken" aria-pressed="false">${icoon("i-mic")}</button>` : ""}
        <button class="btn" type="submit" id="ai-stuur" aria-label="Versturen">${icoon("i-right")}</button>
      </div>
    </div>
    <p class="hint ai-privacy"><span id="ai-saldo">${aiSaldoTekst()}</span><br>Je vraag en de reisgegevens gaan naar de AI-dienst (Claude van Anthropic).</p>`;

  let bezig = false;
  const teken = () => {
    const vak = $("#ai-gesprek");
    if (!vak) return;
    vak.innerHTML = berichten() + (bezig ? `<div class="ai-bericht ai-bericht--ai"><p class="ai-denkt">Even denken…</p></div>` : "");
    vak.scrollTop = vak.scrollHeight;
    vak.querySelectorAll("[data-ai-toepassen]").forEach((k) => k.addEventListener("click", () => {
      const b = aiGesprek[+k.dataset.aiToepassen];
      const gelukt = b.wijzigingen.filter(pasAiWijzigingToe).length;
      b.toegepast = gelukt === b.wijzigingen.length ? "Toegepast." : `${gelukt} van ${b.wijzigingen.length} toegepast; de rest klopte niet met de gegevens.`;
      bewaar();
      teken();
    }));
    vak.querySelectorAll("[data-ai-laat]").forEach((k) => k.addEventListener("click", () => {
      aiGesprek[+k.dataset.aiLaat].toegepast = "Niet toegepast.";
      teken();
    }));
  };

  openDialoog("Praten met AI", html, (f) => {
    const vraag = f.vraag.value.trim();
    if (!vraag || bezig) return false;
    const eerder = aiGesprek.map((b) => ({ rol: b.rol, tekst: b.tekst }));
    aiGesprek.push({ rol: "ik", tekst: vraag });
    f.vraag.value = "";
    bezig = true;
    teken();
    Gedeeld.praat({ vraag, gesprek: eerder, gegevens: aiGegevens(), vandaag: vandaag() })
      .then((a) => {
        aiGesprek.push({ rol: "ai", tekst: a.antwoord || "", wijzigingen: Array.isArray(a.wijzigingen) ? a.wijzigingen : [] });
        if (Number.isFinite(a.kosten_usd)) {
          const ai = data.reis.ai || (data.reis.ai = { tegoed: 5, besteed: 0 });
          ai.besteed = Math.round(((ai.besteed || 0) + a.kosten_usd) * 10000) / 10000;
          bewaar({ teken: false });
          const s = $("#ai-saldo");
          if (s) s.textContent = aiSaldoTekst();
        }
      })
      .catch((e) => aiGesprek.push({ rol: "ai", tekst: `Dat lukte niet: ${e.message}` }))
      .finally(() => { bezig = false; teken(); });
    return false;
  }, (f) => {
    teken();
    const vak = $("#ai-vraag", f);
    vak.focus();
    const mic = $("#ai-mic", f);
    if (mic) koppelSpraak(mic, vak, () => f.requestSubmit());
    vak.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); f.requestSubmit(); } });
  });
}

/* ---------------------------------------------------------------------
   6. DIALOGEN
   --------------------------------------------------------------------- */

/**
 * Opent het dialoogvenster.
 * @param {string} titel
 * @param {string} html        inhoud (velden + knoppen)
 * @param {Function} opOpslaan  krijgt het formulier; return false = open laten
 * @param {Function} [na]       extra koppelingen na het tekenen
 */
function openDialoog(titel, html, opOpslaan, na) {
  const dlg = $("#dialoog");
  $("#dialoog-titel").textContent = titel;
  $("#dialoog-inhoud").innerHTML = html;
  const form = $("#dialoog-form");
  form.onsubmit = (e) => {
    e.preventDefault();
    if (opOpslaan(form) !== false) dlg.close();
  };
  if (na) na(form);
  if (!dlg.open) { if (typeof dlg.showModal === "function") dlg.showModal(); else dlg.setAttribute("open", ""); }
  const eerste = form.querySelector("#dialoog-inhoud input, #dialoog-inhoud select");
  if (eerste) eerste.focus();
}
function sluitDialoog() {
  const dlg = $("#dialoog");
  if (dlg.open) dlg.close();
}

/* ----- Plek bewerken / toevoegen ----- */
function bewerkPlek(plek) {
  const nieuw = !plek;
  const p = plek || { id: nieuwId(), naam: "", lat: "", lon: "", nachten: 1, kleur: "#2F7D4F", verblijf: "", reistijdNaarVolgende: "", vervoerNaarVolgende: "auto", gemTemp: "", link: "", notitie: "" };
  const html = `
    <div class="sectie">
      <div class="veld"><label for="p-naam">Naam</label><input id="p-naam" name="naam" required value="${esc(p.naam)}"></div>
      <div class="veld"><label for="p-verblijf">Verblijf</label><input id="p-verblijf" name="verblijf" value="${esc(p.verblijf)}" placeholder="Naam riad of hotel"></div>
      <div class="veld-rij">
        <div class="veld"><label for="p-bevestiging">Bevestigingsnummer</label><input id="p-bevestiging" name="bevestiging" value="${esc(p.bevestiging || "")}"></div>
        <div class="veld"><label for="p-checkin">Inchecken</label><input id="p-checkin" name="checkin" value="${esc(p.checkin || "")}" placeholder="bv. vanaf 15:00"></div>
      </div>
      <div class="veld"><label for="p-link">Link naar boeking</label><input id="p-link" name="link" type="url" inputmode="url" value="${esc(p.link || "")}" placeholder="https://"></div>
      <div class="veld"><label for="p-notitie">Notitie</label><textarea id="p-notitie" name="notitie">${esc(p.notitie || "")}</textarea></div>
      <div class="veld-rij">
        <div class="veld"><label for="p-nachten">Nachten</label><input id="p-nachten" name="nachten" type="number" min="1" max="60" value="${esc(p.nachten)}"></div>
        <div class="veld"><label for="p-kleur">Kleur</label><input id="p-kleur" name="kleur" type="color" value="${geldigeKleur(p.kleur)}"></div>
      </div>
    </div>
    <div class="sectie">
      <h3>Locatie</h3>
      <div class="veld-rij">
        <div class="veld"><label for="p-lat">Breedtegraad</label><input id="p-lat" name="lat" inputmode="decimal" value="${esc(p.lat)}"></div>
        <div class="veld"><label for="p-lon">Lengtegraad</label><input id="p-lon" name="lon" inputmode="decimal" value="${esc(p.lon)}"></div>
      </div>
      <button class="btn btn--licht btn--klein" type="button" id="p-zoek">${icoon("i-pin")} Zoek coördinaten bij naam</button>
      <div class="veld" style="margin-top:12px"><label for="p-temp">Gem. max. temperatuur in de reismaand (°C)</label><input id="p-temp" name="gemTemp" inputmode="numeric" value="${esc(p.gemTemp ?? "")}"></div>
    </div>
    <div class="sectie">
      <h3>Naar de volgende plek</h3>
      <div class="veld-rij">
        <div class="veld"><label for="p-reistijd">Reistijd</label><input id="p-reistijd" name="reistijd" value="${esc(p.reistijdNaarVolgende)}" placeholder="± 4 u"></div>
        <div class="veld"><label for="p-vertrek">Vertrektijd</label><input id="p-vertrek" name="vertrekTijd" type="time" value="${esc(p.vertrekTijd || "")}" placeholder="09:00"></div>
        <div class="veld"><label for="p-uren">Duur (uren)</label><input id="p-uren" name="reisUren" inputmode="decimal" value="${p.reisUren != null && p.reisUren !== "" ? getalFormat.format(p.reisUren) : ""}" placeholder="bv. 3,5"></div>
      </div>
      <div class="veld-rij">
        <div class="veld"><label for="p-vervoer">Vervoer</label><select id="p-vervoer" name="vervoer">${VERVOERMIDDELEN.map((v) => `<option ${v === (p.vervoerNaarVolgende || "auto") ? "selected" : ""}>${v}</option>`).join("")}</select></div>
      </div>
      <p class="hint">Reistijd is de tekst die je ziet; vertrektijd en duur bepalen de breedte in de tijdbalk (leeg = 09:00 en de uren uit de reistijd). De data worden automatisch doorgerekend.</p>
    </div>
    <div class="btn-rij">
      <button class="btn" type="submit">${icoon("i-check")} Opslaan</button>
      ${nieuw ? "" : `<button class="btn btn--gevaar" type="button" id="p-verwijder">${icoon("i-trash")} Verwijderen</button>`}
    </div>`;

  openDialoog(nieuw ? "Plek toevoegen" : `${p.naam} bewerken`, html, (f) => {
    const naam = f.naam.value.trim();
    const lat = leesGetal(f.lat.value), lon = leesGetal(f.lon.value);
    if (!naam) { toon("Geef de plek een naam."); f.naam.focus(); return false; }
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) { toon("Vul coördinaten in of gebruik 'Zoek coördinaten'."); f.lat.focus(); return false; }
    Object.assign(p, {
      naam, lat, lon, verblijf: f.verblijf.value.trim(), nachten: parseInt(f.nachten.value, 10) || 1,
      kleur: geldigeKleur(f.kleur.value), reistijdNaarVolgende: f.reistijd.value.trim(), vervoerNaarVolgende: f.vervoer.value,
      gemTemp: f.gemTemp.value.trim() === "" ? "" : leesGetal(f.gemTemp.value),
      link: f.link.value.trim(), notitie: f.notitie.value.trim(),
      bevestiging: f.bevestiging.value.trim(), checkin: f.checkin.value.trim(),
      vertrekTijd: f.vertrekTijd.value, reisUren: f.reisUren.value.trim() === "" ? "" : leesGetal(f.reisUren.value)
    });
    if (nieuw) data.plekken.push(p);
    bewaar();
    haalWeerOp();
    toon("Plek opgeslagen.");
  }, (f) => {
    $("#p-zoek").addEventListener("click", async () => {
      const naam = f.naam.value.trim();
      if (!naam) { toon("Vul eerst een naam in."); return; }
      try {
        const r = await fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=ma&q=${encodeURIComponent(naam)}`,
          { headers: { "Accept-Language": "nl" } });
        const res = await r.json();
        if (!res.length) { toon("Niet gevonden. Vul de coördinaten zelf in."); return; }
        f.lat.value = (+res[0].lat).toFixed(4);
        f.lon.value = (+res[0].lon).toFixed(4);
        toon(`Gevonden: ${res[0].display_name.split(",").slice(0, 2).join(",")}`);
      } catch (e) {
        toon("Zoeken lukt nu niet (geen internet?).");
      }
    });
    const verwijder = $("#p-verwijder");
    if (verwijder) verwijder.addEventListener("click", async () => {
      if (!(await vraag(`${p.naam} uit de route verwijderen?`))) return;
      data.plekken = data.plekken.filter((x) => x.id !== p.id);
      bewaar();
      sluitDialoog();
      toon("Plek verwijderd.");
    });
  });
}

/* ----- Bijlagen (bevestigingen als foto of PDF) -----
   Opgeslagen in IndexedDB op dit apparaat. Ze gaan niet mee in de JSON-back-up.
   Staat delen aan, dan gaat een versleutelde kopie naar de gedeelde opslag. */
const delenAan = () => typeof Gedeeld !== "undefined" && Gedeeld.aan();
const bijlagen = (() => {
  let dbBelofte;
  const open = () => dbBelofte || (dbBelofte = new Promise((ok, nee) => {
    const r = indexedDB.open("marokko-bijlagen", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("bijlagen", { keyPath: "id" });
    r.onsuccess = () => ok(r.result);
    r.onerror = () => nee(r.error);
  }));
  const actie = async (modus, fn) => {
    const db = await open();
    return new Promise((ok, nee) => {
      const t = db.transaction("bijlagen", modus);
      const verzoek = fn(t.objectStore("bijlagen"));
      t.oncomplete = () => ok(verzoek && verzoek.result);
      t.onerror = () => nee(t.error);
    });
  };
  return {
    lijst: async (plekId) => ((await actie("readonly", (st) => st.getAll())) || [])
      .filter((b) => String(b.plekId) === String(plekId)).sort((a, b) => a.datum.localeCompare(b.datum)),
    alle: async () => (await actie("readonly", (st) => st.getAll())) || [],
    bewaar: (b) => actie("readwrite", (st) => st.put(b)),
    wis: (id) => actie("readwrite", (st) => st.delete(id)),
    wisAlles: () => new Promise((ok) => {
      const r = indexedDB.deleteDatabase("marokko-bijlagen");
      r.onsuccess = r.onerror = r.onblocked = () => ok();
    })
  };
})();

let bijlageUrls = []; // tijdelijke blob-adressen, opgeruimd bij opnieuw tekenen

/** Kosten die bij een plek horen: uitgaven met een datum tijdens het verblijf. */
function uitgavenVanPlek(p) {
  const eind = plusDagen(p.van, p.nachten);
  return data.uitgaven.filter((u) => u.datum >= p.van && u.datum < eind);
}

/** Opent het detailvenster van een plek: verblijf, bevestiging, bijlagen, uitjes, programma en kosten. */
async function openPlekDetails(plekId) {
  const p = data.plekken.find((x) => String(x.id) === String(plekId));
  if (!p) return;
  const nr = data.plekken.indexOf(p) + 1;
  const kleur = geldigeKleur(p.kleur);
  const eind = plusDagen(p.van, p.nachten);
  const uitjes = (data.activiteiten || []).filter((a) => String(a.plekId) === String(p.id))
    .sort((a, b) => `${a.datum || "9"}${a.tijd || ""}`.localeCompare(`${b.datum || "9"}${b.tijd || ""}`));
  const kosten = uitgavenVanPlek(p);
  const totaal = kosten.reduce((s2, u) => s2 + naarEuro(u), 0);
  const open = kosten.filter((u) => !u.betaald).reduce((s2, u) => s2 + naarEuro(u), 0);
  const dagen = Array.from({ length: p.nachten + 1 }, (_, i) => plusDagen(p.van, i)).filter((d) => data.dagNotities[d]);
  let lijstBijlagen = [];
  try { lijstBijlagen = await bijlagen.lijst(p.id); } catch (e) { /* IndexedDB niet beschikbaar */ }
  bijlageUrls.forEach((u) => URL.revokeObjectURL(u));
  bijlageUrls = [];

  const link = veiligeLink(p.link);
  const html = `
    <div class="detail-kop" style="background:${kleur};color:${tekstKleur(kleur)}">
      <span class="detail-kop__nr">${nr}</span>
      <div><strong>${dagDatum(p.van)} – ${dagDatum(eind)}</strong><br>${p.nachten} ${p.nachten == 1 ? "nacht" : "nachten"}</div>
    </div>

    <section class="sectie">
      <div class="tegel-kop"><h3>Verblijf</h3>
        <button class="icon-btn icon-btn--plat" type="button" id="d-bewerk" aria-label="Verblijf bewerken">${icoon("i-edit")}</button></div>
      <p><strong>${esc(p.verblijf || "Nog niet ingevuld")}</strong></p>
      ${p.bevestiging ? `<p>Bevestiging: <strong class="kopieerbaar">${esc(p.bevestiging)}</strong></p>` : ""}
      ${p.checkin ? `<p>Inchecken: ${esc(p.checkin)}</p>` : ""}
      ${p.notitie ? `<p class="hint">${esc(p.notitie)}</p>` : ""}
      ${link ? `<a class="btn btn--klein" href="${esc(link)}" target="_blank" rel="noopener">Reservering openen</a>` : ""}
    </section>

    <section class="sectie">
      <h3>Bevestigingen</h3>
      <ul class="bijlagen">${lijstBijlagen.map((b) => {
        const url = URL.createObjectURL(b.blob);
        bijlageUrls.push(url);
        const isBeeld = /^image\//.test(b.type);
        return `<li class="bijlage">
          ${isBeeld ? `<img src="${url}" alt="">` : `<span class="bijlage__pdf" aria-hidden="true">PDF</span>`}
          <a href="${url}" target="_blank" rel="noopener">${esc(b.naam)}</a>
          <button class="icon-btn icon-btn--plat" type="button" data-wis-bijlage="${esc(b.id)}" aria-label="${esc(b.naam)} verwijderen">${icoon("i-trash")}</button>
        </li>`;
      }).join("") || `<li class="leeg">Nog geen bevestigingen. Voeg een screenshot of PDF toe.</li>`}</ul>
      <label class="btn btn--licht btn--klein" for="d-bijlage" style="cursor:pointer">${icoon("i-upload")} Bevestiging toevoegen</label>
      <input class="sr-only" type="file" id="d-bijlage" accept="image/*,application/pdf" multiple>
      <p class="hint">${delenAan() ? "Versleuteld gedeeld met je reisgenoten." : "Alleen op dit apparaat bewaard."}</p>
    </section>

    <section class="sectie">
      <h3>Uitjes en tripjes</h3>
      <ul class="uitjes">${uitjes.map((a) => `
        <li class="uitje">
          <div>
            <div class="uitje__titel">${esc(a.titel)}</div>
            <div class="uitgave__meta">${a.datum ? dagDatum(a.datum) : "geen datum"}${a.tijd ? ` · ${esc(a.tijd)}` : ""}
              <span class="chip ${a.status === "geboekt" ? "chip--goed" : "chip--licht"}">${a.status === "geboekt" ? "Geboekt" : "Idee"}</span></div>
            ${a.notitie ? `<div class="hint">${esc(a.notitie)}</div>` : ""}
            ${veiligeLink(a.link) ? `<a href="${esc(veiligeLink(a.link))}" target="_blank" rel="noopener">Link openen</a>` : ""}
          </div>
          <button class="icon-btn icon-btn--plat" type="button" data-bewerk-uitje="${esc(a.id)}" aria-label="${esc(a.titel)} wijzigen">${icoon("i-edit")}</button>
        </li>`).join("") || `<li class="leeg">Nog geen uitjes.</li>`}</ul>
      <button class="btn btn--licht btn--klein" type="button" id="a-nieuw">${icoon("i-plus")} Uitje toevoegen</button>
    </section>

    ${dagen.length ? `<section class="sectie"><h3>Programma</h3>${dagen.map((d) =>
      `<p><strong>${dagDatum(d)}</strong><br>${esc(data.dagNotities[d])}</p>`).join("")}</section>` : ""}

    <section class="sectie">
      <h3>Kosten</h3>
      ${kosten.length ? `<ul class="uitgaven">${kosten.map((u) => `
        <li class="uitgave" style="grid-template-columns:1fr auto">
          <div class="uitgave__titel">${esc(u.notitie || u.categorie)}</div>
          <div class="uitgave__bedrag">${euro(naarEuro(u), true)}<small>${u.betaald ? "betaald" : "nog te betalen"}</small></div>
        </li>`).join("")}</ul>
        <p><strong>${euro(totaal, true)}</strong> totaal${open ? `, waarvan <strong>${euro(open, true)}</strong> nog te betalen` : ""}</p>` :
        `<p class="leeg">Geen kosten op deze data.</p>`}
    </section>`;

  openDialoog(`${nr}. ${p.naam}`, html, () => false, (f) => {
    $("#d-bewerk").addEventListener("click", () => bewerkPlek(p));
    $("#d-bijlage").addEventListener("change", async (e) => {
      const bestanden = [...e.target.files];
      for (const b of bestanden) {
        if (b.size > 15 * 1024 * 1024) { toon(`${b.name} is te groot (max. 15 MB).`); continue; }
        await bijlagen.bewaar({ id: nieuwId(), plekId: p.id, naam: b.name, type: b.type, blob: b, datum: new Date().toISOString() });
        if (typeof Gedeeld !== "undefined") Gedeeld.gewijzigd();
      }
      toon("Bevestiging bewaard.");
      openPlekDetails(p.id);
    });
    f.querySelectorAll("[data-wis-bijlage]").forEach((k) => k.addEventListener("click", async () => {
      if (!(await vraag("Deze bevestiging verwijderen?"))) return;
      await bijlagen.wis(k.dataset.wisBijlage);
      if (typeof Gedeeld !== "undefined") Gedeeld.bijlageGewist(k.dataset.wisBijlage);
      openPlekDetails(p.id);
    }));
    f.querySelectorAll("[data-bewerk-uitje]").forEach((k) => k.addEventListener("click", () => {
      const a = data.activiteiten.find((x) => String(x.id) === k.dataset.bewerkUitje);
      if (a) bewerkUitje(a, {}, () => openPlekDetails(p.id));
    }));
    $("#a-nieuw").addEventListener("click", () => bewerkUitje(null, { plekId: p.id, datum: p.van }, () => openPlekDetails(p.id)));
  });
  // Het venster opent bovenaan, niet bij het eerste invoerveld.
  $("#dialoog").scrollTop = 0;
  $("#dialoog-sluit").focus();
}

/* ----- Rit naar de volgende plek: vertrektijd, duur en vervoer ----- */
function bewerkRit(p, terug) {
  const volgende = data.plekken[data.plekken.indexOf(p) + 1];
  const html = `
    <div class="sectie">
      <p>Van <strong>${esc(p.naam)}</strong> naar <strong>${esc(volgende ? volgende.naam : "?")}</strong>, ${dagDatum(plusDagen(p.van, p.nachten))}</p>
      <div class="veld-rij">
        <div class="veld"><label for="r-vertrek">Vertrektijd</label><input id="r-vertrek" name="vertrekTijd" type="time" value="${esc(p.vertrekTijd || TL_STANDAARD_VERTREK)}"></div>
        <div class="veld"><label for="r-uren">Duur (uren)</label><input id="r-uren" name="reisUren" inputmode="decimal" value="${getalFormat.format(reisUren(p))}" placeholder="bv. 3,5"></div>
      </div>
      <div class="veld"><label for="r-vervoer">Vervoer</label><select id="r-vervoer" name="vervoer">${[...new Set([p.vervoerNaarVolgende || "auto", ...VERVOERMIDDELEN])].map((v) => `<option ${v === (p.vervoerNaarVolgende || "auto") ? "selected" : ""}>${esc(v)}</option>`).join("")}</select></div>
      ${(() => { const rp = routeplannerRit(p); return rp ? `<p class="hint">Ter vergelijking, de routeplanner: <strong>${urenTekst(rp.uren)}</strong> rijden over ${rp.km} km, zonder stops, pauzes of verkeer.</p>` : ""; })()}
      <p class="hint">De aankomsttijd en de tijdbalk schuiven automatisch mee.</p>
    </div>
    <div class="btn-rij"><button class="btn" type="submit">${icoon("i-check")} Opslaan</button></div>`;
  openDialoog("Rit wijzigen", html, (f) => {
    const uren = leesGetal(f.reisUren.value);
    if (!Number.isFinite(uren) || uren <= 0 || uren > 24) { toon("Vul een duur in uren in, bv. 3,5."); f.reisUren.focus(); return false; }
    p.vertrekTijd = f.vertrekTijd.value;
    if (Math.abs(uren - reisUren(p)) > 0.001) { p.reisUren = uren; p.reistijdNaarVolgende = urenTekst(uren); }
    p.vervoerNaarVolgende = f.vervoer.value;
    bewaar();
    toon("Rit opgeslagen.");
    if (terug) { terug(); return false; }
  });
}

/* ----- Vlucht: nummer, datum en tijden ----- */
function bewerkVlucht(v, terug) {
  const html = `
    <div class="sectie">
      <p><strong>${esc(v.van || "?")} → ${esc(v.naar || "?")}</strong>${v.soort === "terug" ? " · terugvlucht (de rit naar het vliegveld rekent hiermee)" : ""}</p>
      <div class="veld-rij">
        <div class="veld"><label for="vl-nummer">Vluchtnummer</label><input id="vl-nummer" name="nummer" value="${esc(v.nummer || "")}" autocapitalize="characters"></div>
        <div class="veld"><label for="vl-datum">Datum</label><input id="vl-datum" name="datum" type="date" value="${esc(v.datum || "")}"></div>
      </div>
      <div class="veld-rij">
        <div class="veld"><label for="vl-vt">Vertrektijd</label><input id="vl-vt" name="vertrekTijd" type="time" value="${esc(v.vertrekTijd || "")}"></div>
        <div class="veld"><label for="vl-at">Aankomsttijd</label><input id="vl-at" name="aankomstTijd" type="time" value="${esc(v.aankomstTijd || "")}"></div>
      </div>
      <p class="hint">Tijden zijn plaatselijke tijd.</p>
    </div>
    <div class="btn-rij"><button class="btn" type="submit">${icoon("i-check")} Opslaan</button></div>`;
  openDialoog("Vlucht wijzigen", html, (f) => {
    v.nummer = f.nummer.value.trim().toUpperCase();
    v.datum = f.datum.value;
    v.vertrekTijd = f.vertrekTijd.value;
    v.aankomstTijd = f.aankomstTijd.value;
    bewaar();
    toon("Vlucht opgeslagen.");
    if (terug) { terug(); return false; }
  });
}

/* ----- Uitje of tripje toevoegen / wijzigen -----
   Opent een eigen venster; daarna roept het `terug` aan (bv. het plekvenster of de programmategel). */
function bewerkUitje(uitje, standaard, terug) {
  const nieuw = !uitje;
  const a = uitje || { titel: "", datum: standaard.datum || "", tijd: "", link: "", status: "geboekt", notitie: "", plekId: standaard.plekId };
  const plekKeuze = data.plekken.map((p) =>
    `<option value="${esc(p.id)}" ${String(p.id) === String(a.plekId) ? "selected" : ""}>${esc(p.naam)}</option>`).join("");
  const html = `
    <div class="sectie">
      <div class="veld"><label for="u-titel">Wat</label><input id="u-titel" name="titel" required value="${esc(a.titel)}" placeholder="bv. Dagtocht Imlil"></div>
      <div class="veld-rij">
        <div class="veld"><label for="u-datum">Datum</label><input id="u-datum" name="datum" type="date" value="${esc(a.datum || "")}" min="${data.reis.vertrek}" max="${data.reis.terug}"></div>
        <div class="veld"><label for="u-tijd">Tijd</label><input id="u-tijd" name="tijd" type="time" value="${esc(a.tijd || "")}"></div>
      </div>
      <div class="veld-rij">
        <div class="veld"><label for="u-plek">Locatie</label><select id="u-plek" name="plek">${plekKeuze}</select></div>
        <div class="veld"><label for="u-status">Status</label><select id="u-status" name="status">
          <option value="geboekt" ${a.status !== "idee" ? "selected" : ""}>Geboekt</option>
          <option value="idee" ${a.status === "idee" ? "selected" : ""}>Idee</option></select></div>
      </div>
      <div class="veld"><label for="u-link">Link</label><input id="u-link" name="link" type="url" inputmode="url" placeholder="https://" value="${esc(a.link || "")}"></div>
      <div class="veld"><label for="u-notitie">Notitie</label><textarea id="u-notitie" name="notitie" rows="3" placeholder="Ophalen, contactpersoon, bevestiging…">${esc(a.notitie || "")}</textarea></div>
    </div>
    <div class="btn-rij">
      <button class="btn" type="submit">${icoon("i-check")} ${nieuw ? "Toevoegen" : "Opslaan"}</button>
      ${nieuw ? "" : `<button class="btn btn--licht" type="button" id="u-wis">${icoon("i-trash")} Verwijderen</button>`}
    </div>`;
  openDialoog(nieuw ? "Uitje toevoegen" : "Uitje wijzigen", html, (f) => {
    const titel = f.titel.value.trim();
    if (!titel) { toon("Vul in wat het uitje is."); f.titel.focus(); return false; }
    const waarden = { titel, datum: f.datum.value, tijd: f.tijd.value, plekId: data.plekken.find((p) => String(p.id) === f.plek.value)?.id ?? a.plekId,
      status: f.status.value, link: f.link.value.trim(), notitie: f.notitie.value.trim() };
    if (nieuw) data.activiteiten.push({ id: nieuwId(), ...waarden }); else Object.assign(uitje, waarden);
    bewaar();
    toon(nieuw ? "Uitje toegevoegd." : "Uitje opgeslagen.");
    if (terug) { terug(); return false; }
  }, (f) => {
    const wis = $("#u-wis", f);
    if (wis) wis.addEventListener("click", async () => {
      if (!(await vraag("Dit uitje verwijderen?"))) return;
      data.activiteiten = data.activiteiten.filter((x) => x !== uitje);
      bewaar();
      toon("Uitje verwijderd.");
      if (terug) terug(); else sluitDialoog();
    });
  });
}

/* ----- Programma van één dag bewerken ----- */
function bewerkDag(datum) {
  const html = `
    <div class="sectie">
      <div class="veld"><label for="d-notitie">Wat staat er op het programma?</label>
        <textarea id="d-notitie" name="notitie" rows="5">${esc(data.dagNotities[datum] || "")}</textarea></div>
    </div>
    <div class="btn-rij"><button class="btn" type="submit">${icoon("i-check")} Opslaan</button></div>`;
  openDialoog(dagDatum(datum), html, (f) => {
    const tekst = f.notitie.value.trim();
    if (tekst) data.dagNotities[datum] = tekst; else delete data.dagNotities[datum];
    bewaar();
    toon("Programma opgeslagen.");
  });
}

/* ----- Instellingen: reis, vluchten en back-up ----- */
function openInstellingen() {
  const r = data.reis;
  const vluchtVelden = data.vluchten.map((v, i) => `
    <fieldset class="sectie" style="border:0">
      <h3>${v.soort === "terug" ? "Terugvlucht" : v.soort === "heen" ? "Heenvlucht" : `Vlucht ${i + 1}`}</h3>
      <div class="veld-rij">
        <div class="veld"><label for="v${i}-nummer">Vluchtnummer</label><input id="v${i}-nummer" name="v${i}-nummer" value="${esc(v.nummer)}" placeholder="bv. HV1234" autocapitalize="characters"></div>
        <div class="veld"><label for="v${i}-datum">Datum</label><input id="v${i}-datum" name="v${i}-datum" type="date" value="${esc(v.datum)}"></div>
      </div>
      <div class="veld-rij">
        <div class="veld"><label for="v${i}-van">Van (IATA)</label><input id="v${i}-van" name="v${i}-van" maxlength="3" value="${esc(v.van)}" autocapitalize="characters"></div>
        <div class="veld"><label for="v${i}-naar">Naar (IATA)</label><input id="v${i}-naar" name="v${i}-naar" maxlength="3" value="${esc(v.naar)}" autocapitalize="characters"></div>
      </div>
      <div class="veld-rij">
        <div class="veld"><label for="v${i}-vt">Vertrektijd</label><input id="v${i}-vt" name="v${i}-vt" type="time" value="${esc(v.vertrekTijd)}"></div>
        <div class="veld"><label for="v${i}-at">Aankomsttijd</label><input id="v${i}-at" name="v${i}-at" type="time" value="${esc(v.aankomstTijd)}"></div>
      </div>
    </fieldset>`).join("");

  const html = `
    <div class="sectie">
      <h3>Reis</h3>
      <div class="veld"><label for="s-titel">Naam van de reis</label><input id="s-titel" name="titel" value="${esc(r.titel)}"></div>
      <div class="veld-rij">
        <div class="veld"><label for="s-reizigers">Reizigers</label><input id="s-reizigers" name="reizigers" type="number" min="1" max="20" value="${esc(r.reizigers)}"></div>
        <div class="veld"><label for="s-vertrek">Vertrekdatum</label><input id="s-vertrek" name="vertrek" type="date" value="${esc(r.vertrek)}"></div>
      </div>
      <div class="veld-rij">
        <div class="veld"><label for="s-budget">Budget (€)</label><input id="s-budget" name="budget" inputmode="decimal" value="${esc(r.budget)}"></div>
        <div class="veld"><label for="s-aitegoed">AI-tegoed ($)</label><input id="s-aitegoed" name="aitegoed" inputmode="decimal" value="${getalFormat.format(Math.round(aiSaldo() * 100) / 100)}"></div>
      </div>
      <div class="veld-rij">
        <div class="veld"><label for="s-lh">Luchthaven terug</label><input id="s-lh" name="luchthaven" value="${esc(r.luchthavenTerug)}"></div>
        <div class="veld"><label for="s-lhtijd">Reistijd erheen</label><input id="s-lhtijd" name="lhtijd" value="${esc(r.reistijdNaarLuchthaven)}"></div>
      </div>
      <p class="hint">Terugkeerdatum (berekend uit de route): ${dagDatum(r.terug)}</p>
    </div>
    ${vluchtVelden}
    <div class="btn-rij" style="margin:0 0 16px">
      <button class="btn" type="submit">${icoon("i-check")} Opslaan</button>
    </div>
    <div class="sectie">
      <h3>Back-up</h3>
      <p class="hint">${delenAan() ? "Je gegevens worden gedeeld en staan dus ook bij je reisgenoten. Een back-up is een extra kopie voor de zekerheid." : "Je gegevens staan alleen op dit apparaat. Maak af en toe een back-up, of zet hem over naar een ander apparaat."}</p>
      <div class="btn-rij">
        <button class="btn btn--blauw btn--klein" type="button" id="s-export">${icoon("i-download")} Exporteer JSON</button>
        <label class="btn btn--licht btn--klein" for="s-import" style="cursor:pointer">${icoon("i-upload")} Importeer JSON</label>
        <input class="sr-only" type="file" id="s-import" accept="application/json,.json">
        <button class="btn btn--licht btn--klein" type="button" id="s-kopieer">Kopieer als tekst</button>
      </div>
    </div>
    <div class="sectie">
      <h3>Delen met reisgenoten</h3>
      <p class="hint" id="s-gedeeld-status">${gedeeldStatusTekst()}</p>
      ${typeof Gedeeld !== "undefined" && Gedeeld.aan() ? `<button class="btn btn--licht btn--klein" type="button" id="s-gedeeld-nu">${icoon("i-refresh")} Nu bijwerken</button>` : ""}
    </div>
    <div class="sectie" id="s-faceid-sectie" hidden>
      <h3>Face ID</h3>
      <p class="hint" id="s-faceid-uitleg"></p>
      <button class="btn btn--licht btn--klein" type="button" id="s-faceid"></button>
      <p class="hint" id="s-faceid-status" role="status" aria-live="polite" style="margin-top:8px;font-weight:600"></p>
    </div>
    <div class="sectie">
      <h3>Uitloggen</h3>
      <p class="hint">Wist de reisgegevens van dit apparaat. Daarna is het wachtwoord weer nodig.</p>
      <button class="btn btn--licht btn--klein" type="button" id="s-uitloggen">Uitloggen op dit apparaat</button>
    </div>
    <div class="sectie">
      <h3>Opnieuw beginnen</h3>
      <p class="hint">Zet alles terug naar de oorspronkelijke reisgegevens. Je eigen uitgaven en lijsten gaan dan verloren.</p>
      <button class="btn btn--gevaar btn--klein" type="button" id="s-reset">${icoon("i-trash")} Alles wissen</button>
    </div>
    <p class="hint">Live vluchtstatus: ${vluchtApiActief() ? "aan" : "uit (vul een sleutel in config.js in)"}${CONFIG.testDatum ? ` · testdatum ${esc(CONFIG.testDatum)}` : ""}</p>`;

  openDialoog("Instellingen", html, (f) => {
    const budget = leesGetal(f.budget.value);
    if (!f.vertrek.value) { toon("Vul een vertrekdatum in."); return false; }
    if (!Number.isFinite(budget) || budget < 0) { toon("Vul een geldig budget in."); return false; }
    // AI-tegoed: alleen bij een ander bedrag opnieuw beginnen met tellen (bv. na opwaarderen of na kijken in de Claude Console).
    const aiTegoed = leesGetal(f.aitegoed.value);
    if (Number.isFinite(aiTegoed) && Math.abs(aiTegoed - aiSaldo()) >= 0.005) data.reis.ai = { tegoed: aiTegoed, besteed: 0 };
    Object.assign(data.reis, {
      titel: f.titel.value.trim() || "Rondreis Marokko",
      reizigers: Math.max(1, parseInt(f.reizigers.value, 10) || 1),
      vertrek: f.vertrek.value, budget,
      luchthavenTerug: f.luchthaven.value.trim(), reistijdNaarLuchthaven: f.lhtijd.value.trim()
    });
    data.vluchten.forEach((v, i) => {
      v.nummer = f[`v${i}-nummer`].value.trim().toUpperCase();
      v.datum = f[`v${i}-datum`].value;
      v.van = f[`v${i}-van`].value.trim().toUpperCase();
      v.naar = f[`v${i}-naar`].value.trim().toUpperCase();
      v.vertrekTijd = f[`v${i}-vt`].value;
      v.aankomstTijd = f[`v${i}-at`].value;
    });
    bewaar();
    haalVluchtenOp();
    haalWeerOp();
    toon("Instellingen opgeslagen.");
  }, () => {
    $("#s-export").addEventListener("click", exporteer);
    $("#s-uitloggen").addEventListener("click", uitloggen);
    toonFaceIdInstelling();
    const gedeeldNu = $("#s-gedeeld-nu");
    if (gedeeldNu) gedeeldNu.addEventListener("click", async () => {
      gedeeldNu.disabled = true;
      $("#s-gedeeld-status").textContent = "Bezig met bijwerken…";
      await Gedeeld.nu();
      $("#s-gedeeld-status").textContent = gedeeldStatusTekst();
      gedeeldNu.disabled = false;
    });
    $("#s-kopieer").addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(JSON.stringify(data, null, 2));
        toon("Gegevens gekopieerd. Plak ze in een notitie of mail als back-up.");
      } catch (e) {
        toon("Kopiëren lukt hier niet. Gebruik Exporteer JSON.");
      }
    });
    $("#s-import").addEventListener("change", (e) => importeer(e.target.files[0]));
    $("#s-reset").addEventListener("click", async () => {
      if (!(await vraag("Weet je het zeker? Alles wordt teruggezet naar de startgegevens."))) return;
      opslag.verwijder(OPSLAG_SLEUTEL);
      data = normaliseer(standaardData());
      bewaar();
      sluitDialoog();
      toon("Alles is teruggezet.");
    });
  });
}

/** Downloadt alle gegevens als JSON-bestand. */
function exporteer() {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `marokko-backup-${vandaag()}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  toon("Back-up gedownload.");
}

/** Leest een eerder geëxporteerd JSON-bestand in. */
function importeer(bestand) {
  if (!bestand) return;
  const lezer = new FileReader();
  lezer.onload = async () => {
    try {
      const nieuw = JSON.parse(lezer.result);
      if (!nieuw || !nieuw.reis || !Array.isArray(nieuw.plekken)) throw new Error("Geen geldige back-up");
      if (!(await vraag("Huidige gegevens vervangen door deze back-up?"))) return;
      data = normaliseer(nieuw);
      bewaar();
      sluitDialoog();
      haalWeerOp();
      haalVluchtenOp();
      toon("Back-up teruggezet.");
    } catch (e) {
      toon("Dit bestand is geen geldige back-up.");
    }
  };
  lezer.readAsText(bestand);
}

/* ---------------------------------------------------------------------
   7. INLOGGEN
   ---------------------------------------------------------------------
   De reisgegevens staan versleuteld in gegevens.enc.json (AES-GCM,
   sleutel via PBKDF2 uit het wachtwoord). Na het inloggen bewaart dit
   apparaat de afgeleide sleutel, zodat je niet steeds opnieuw hoeft in
   te loggen en de app ook offline opent. Uitloggen wist alles van dit
   apparaat.
   --------------------------------------------------------------------- */

const KLUIS_BESTAND = CONFIG.versleuteldeGegevens || "gegevens.enc.json";
const SLEUTEL_OPSLAG = "marokko-sleutel-v1";   // afgeleide sleutel + zout
const START_OPSLAG = "marokko-start-v1";       // ontsleutelde startgegevens (voor offline)

const naarBytes = (tekst) => Uint8Array.from(atob(tekst), (c) => c.charCodeAt(0));
function naarB64(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let tekst = "";
  for (let i = 0; i < b.length; i += 0x8000) tekst += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
  return btoa(tekst);
}
const willekeurig = (n) => crypto.getRandomValues(new Uint8Array(n));

async function versleutelBytes(sleutel, bytes) {
  const iv = willekeurig(12);
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, sleutel, bytes);
  return { iv: naarB64(iv), ct: naarB64(ct) };
}
async function ontsleutelBytes(sleutel, pakket) {
  return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: naarBytes(pakket.iv) }, sleutel, naarBytes(pakket.ct)));
}

// De sleutel van de kluis (uit het wachtwoord) tijdens deze sessie, nodig om Face ID aan of uit te zetten.
let kluisSleutelSessie = null, kluisZoutSessie = null;

async function haalKluis() {
  const antwoord = await fetch(KLUIS_BESTAND, { cache: "no-cache" });
  if (!antwoord.ok) throw new Error(`Kan ${KLUIS_BESTAND} niet laden (${antwoord.status})`);
  return antwoord.json();
}

async function leidSleutelAf(wachtwoord, kluis) {
  const basis = await crypto.subtle.importKey("raw", new TextEncoder().encode(wachtwoord), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: naarBytes(kluis.zout), iterations: kluis.iteraties, hash: "SHA-256" },
    basis, { name: "AES-GCM", length: 256 }, true, ["decrypt"]);
}

async function ontsleutel(kluis, sleutel) {
  const platte = await crypto.subtle.decrypt({ name: "AES-GCM", iv: naarBytes(kluis.iv) }, sleutel, naarBytes(kluis.data));
  return JSON.parse(new TextDecoder().decode(platte));
}

/** Probeert zonder wachtwoord te openen met de bewaarde sleutel. Geeft startgegevens of null. */
async function automatischOntgrendelen() {
  let bewaard = null;
  try { bewaard = JSON.parse(opslag.lees(SLEUTEL_OPSLAG)); } catch (e) { bewaard = null; }
  if (faceIdGegevens()) return null; // Face ID staat aan: eerst ontgrendelen
  if (!bewaard || !bewaard.jwk) return null;
  kluisZoutSessie = bewaard.zout;
  try { kluisSleutelSessie = await crypto.subtle.importKey("jwk", bewaard.jwk, { name: "AES-GCM" }, true, ["decrypt"]); } catch (e) { /* later */ }
  let kluis;
  try {
    kluis = await haalKluis();
  } catch (e) {
    // Offline: gebruik de laatst ontsleutelde gegevens.
    try { return JSON.parse(opslag.lees(START_OPSLAG)); } catch (e2) { return null; }
  }
  if (kluis.zout !== bewaard.zout) return null; // nieuw wachtwoord: opnieuw inloggen
  try {
    const sleutel = await crypto.subtle.importKey("jwk", bewaard.jwk, { name: "AES-GCM" }, true, ["decrypt"]);
    const start = await ontsleutel(kluis, sleutel);
    opslag.schrijf(START_OPSLAG, JSON.stringify(start));
    return start;
  } catch (e) {
    return null;
  }
}

/** Toont het inlogscherm en wacht tot het wachtwoord klopt (of Face ID). Geeft de startgegevens. */
function inlogScherm() {
  const scherm = $("#login");
  scherm.hidden = false;
  document.body.classList.add("vergrendeld");
  const form = $("#login-form"), veld = $("#login-wachtwoord"), fout = $("#login-fout"), knop = $("#login-knop");
  const faceKnop = $("#login-faceid");
  const fid = faceIdGegevens();
  faceKnop.hidden = !fid;
  $("#login-uitleg").textContent = fid ? "Ontgrendel met Face ID, of log in met het reiswachtwoord." : "Log in met het reiswachtwoord.";
  if (!fid) veld.focus();

  return new Promise((klaar) => {
    const open = (start) => {
      veld.value = "";
      scherm.hidden = true;
      document.body.classList.remove("vergrendeld");
      klaar(start);
    };

    if (fid) {
      const probeer = async () => {
        fout.textContent = "";
        faceKnop.disabled = true;
        try {
          open(await ontgrendelMetFaceId(fid));
        } catch (err) {
          if (err && err.name !== "NotAllowedError" && err.name !== "AbortError") {
            fout.textContent = `Face ID lukte niet (${err.name || "fout"}). Probeer het opnieuw of gebruik het wachtwoord.`;
          }
        } finally {
          faceKnop.disabled = false;
        }
      };
      faceKnop.onclick = probeer;
      probeer(); // meteen vragen; weigert de browser dat zonder tik, dan staat de knop klaar
    }

    form.onsubmit = async (e) => {
      e.preventDefault();
      fout.textContent = "";
      if (!veld.value) { fout.textContent = "Vul het wachtwoord in."; veld.focus(); return; }
      knop.disabled = true;
      knop.textContent = "Bezig…";
      try {
        if (!window.crypto || !crypto.subtle) throw new Error("onveilig");
        const kluis = await haalKluis();
        const sleutel = await leidSleutelAf(veld.value, kluis);
        let start;
        try {
          start = await ontsleutel(kluis, sleutel);
        } catch (err) {
          fout.textContent = "Dit wachtwoord klopt niet.";
          veld.select();
          return;
        }
        kluisSleutelSessie = sleutel;
        kluisZoutSessie = kluis.zout;
        const fid2 = faceIdGegevens();
        if (fid2) {
          // Face ID staat aan: het wachtwoord opent ook de versleutelde gegevens op dit toestel.
          try {
            const ruw = await ontsleutelBytes(sleutel, fid2.viaWachtwoord);
            opslag.zetApparaatSleutel(await crypto.subtle.importKey("raw", ruw, "AES-GCM", false, ["encrypt", "decrypt"]));
            await opslag.laadGeheim();
          } catch (err) {
            // Nieuw wachtwoord: de oude gegevens op dit toestel zijn niet meer te openen. Begin opnieuw.
            opslag.zetApparaatSleutel(null);
            [START_OPSLAG, OPSLAG_SLEUTEL, FACEID_OPSLAG].forEach((k) => opslag.verwijder(k));
            toon("Het wachtwoord is veranderd. Face ID is uitgezet; zet het opnieuw aan bij Instellingen.");
          }
        }
        if (!faceIdGegevens()) {
          opslag.schrijf(SLEUTEL_OPSLAG, JSON.stringify({ zout: kluis.zout, jwk: await crypto.subtle.exportKey("jwk", sleutel) }));
        }
        opslag.schrijf(START_OPSLAG, JSON.stringify(start));
        open(start);
      } catch (err) {
        fout.textContent = err.message === "onveilig" ?
          "Inloggen werkt alleen via https of localhost (zie README)." :
          "De gegevens konden niet worden geladen. Controleer je internetverbinding en probeer het opnieuw.";
      } finally {
        knop.disabled = false;
        knop.textContent = "Inloggen";
      }
    };
  });
}

/* ----- Face ID (passkey met de PRF-uitbreiding van WebAuthn) -----
   Bij het aanzetten maakt de app een passkey voor deze site. Face ID geeft via
   die passkey een geheim terug (PRF) waarmee de sleutel van dit toestel wordt
   ontgrendeld. Die sleutel versleutelt de reisgegevens op het toestel. Het
   wachtwoord kan dezelfde sleutel ook openen, als reserve. Werkt op iPhone met
   iOS 18 of nieuwer (Safari of de app op het beginscherm). */

const FACEID_OPSLAG = "marokko-faceid-v1";
const FACEID_INFO = new TextEncoder().encode("marokko-faceid-v1");

function faceIdGegevens() {
  try { return JSON.parse(opslag.lees(FACEID_OPSLAG)); } catch (e) { return null; }
}

async function faceIdMogelijk() {
  try {
    return !!(window.PublicKeyCredential && window.isSecureContext &&
      await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable());
  } catch (e) { return false; }
}

async function sleutelUitPrf(prf) {
  const basis = await crypto.subtle.importKey("raw", prf, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(32), info: FACEID_INFO },
    basis, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

/** Vraagt Face ID en geeft het PRF-geheim van de passkey. */
async function vraagPrf(credId, zout) {
  const bewijs = await navigator.credentials.get({ publicKey: {
    challenge: willekeurig(32), rpId: location.hostname, timeout: 60000, userVerification: "required",
    allowCredentials: [{ type: "public-key", id: naarBytes(credId) }],
    extensions: { prf: { eval: { first: naarBytes(zout) } } }
  } });
  const prf = bewijs.getClientExtensionResults().prf;
  if (!prf || !prf.results || !prf.results.first) throw new Error("geen-prf");
  return new Uint8Array(prf.results.first);
}

async function ontgrendelMetFaceId(fid) {
  const prfSleutel = await sleutelUitPrf(await vraagPrf(fid.credId, fid.zout));
  const ruw = await ontsleutelBytes(prfSleutel, fid.viaFaceId);
  const apparaat = await crypto.subtle.importKey("raw", ruw, "AES-GCM", false, ["encrypt", "decrypt"]);
  opslag.zetApparaatSleutel(apparaat);
  await opslag.laadGeheim();
  const jwk = JSON.parse(new TextDecoder().decode(await ontsleutelBytes(apparaat, fid.kluisSleutel)));
  kluisSleutelSessie = await crypto.subtle.importKey("jwk", jwk, { name: "AES-GCM" }, true, ["decrypt"]);
  kluisZoutSessie = fid.kluisZout;
  // Online: haal de nieuwste reisgegevens op; offline: gebruik de laatst bewaarde.
  try {
    const kluis = await haalKluis();
    if (kluis.zout === fid.kluisZout) {
      const start = await ontsleutel(kluis, kluisSleutelSessie);
      opslag.schrijf(START_OPSLAG, JSON.stringify(start));
      return start;
    }
  } catch (e) { /* offline */ }
  const bewaard = opslag.lees(START_OPSLAG);
  if (!bewaard) throw new Error("geen gegevens");
  return JSON.parse(bewaard);
}

// Safari staat Face ID (WebAuthn) alleen toe direct na een tik. Geeft iOS het geheim
// niet meteen bij het maken van de passkey, dan is een tweede tik nodig.
let faceIdHalverwege = null; // { credId, zout } na stap 1

/**
 * Zet Face ID aan (vanuit een tik op een knop).
 * Geeft "klaar", of "bevestigen" als er nog één tik met Face ID nodig is.
 */
async function zetFaceIdAan() {
  if (!kluisSleutelSessie) throw new Error("Log eerst opnieuw in met het wachtwoord.");
  if (faceIdHalverwege) {
    const { credId, zout } = faceIdHalverwege;
    const prf = await vraagPrf(credId, zout);
    faceIdHalverwege = null;
    await rondFaceIdAf(credId, zout, prf);
    return "klaar";
  }
  const zout = willekeurig(32);
  const passkey = await navigator.credentials.create({ publicKey: {
    rp: { name: "Marokko-reisapp", id: location.hostname },
    user: { id: willekeurig(16), name: "Marokko-reis", displayName: "Marokko-reis" },
    challenge: willekeurig(32),
    pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
    authenticatorSelection: { authenticatorAttachment: "platform", residentKey: "required", requireResidentKey: true, userVerification: "required" },
    timeout: 60000,
    extensions: { prf: { eval: { first: zout } } }
  } });
  const ext = passkey.getClientExtensionResults().prf || {};
  if (ext.enabled === false) throw new Error("geen-prf");
  const credId = naarB64(passkey.rawId);
  if (ext.results && ext.results.first) {
    await rondFaceIdAf(credId, naarB64(zout), new Uint8Array(ext.results.first));
    return "klaar";
  }
  faceIdHalverwege = { credId, zout: naarB64(zout) };
  return "bevestigen";
}

async function rondFaceIdAf(credId, zout, prf) {
  const prfSleutel = await sleutelUitPrf(prf);
  const ruw = willekeurig(32);
  const apparaat = await crypto.subtle.importKey("raw", ruw, "AES-GCM", false, ["encrypt", "decrypt"]);
  const kluisJwk = await crypto.subtle.exportKey("jwk", kluisSleutelSessie);
  const wachtwoordJwk = { ...kluisJwk };
  delete wachtwoordJwk.key_ops;
  const wachtwoordSleutel = await crypto.subtle.importKey("jwk", wachtwoordJwk, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);

  opslag.schrijf(FACEID_OPSLAG, JSON.stringify({
    credId, zout, kluisZout: kluisZoutSessie,
    viaFaceId: await versleutelBytes(prfSleutel, ruw),
    viaWachtwoord: await versleutelBytes(wachtwoordSleutel, ruw),
    kluisSleutel: await versleutelBytes(apparaat, new TextEncoder().encode(JSON.stringify(kluisJwk)))
  }));
  // Gegevens versleuteld herschrijven en de leesbare sleutel weghalen.
  const waarden = [...opslag.GEHEIM].map((k) => [k, opslag.lees(k)]);
  opslag.zetApparaatSleutel(apparaat);
  waarden.forEach(([k, w]) => { if (w != null) opslag.schrijf(k, w); });
  await opslag.klaar();
  opslag.verwijder(SLEUTEL_OPSLAG);
}

/** Zet Face ID uit: terug naar ontgrendelen zonder vraag (zoals voorheen). */
async function zetFaceIdUit() {
  if (!kluisSleutelSessie) throw new Error("Log eerst opnieuw in met het wachtwoord.");
  const waarden = [...opslag.GEHEIM].map((k) => [k, opslag.lees(k)]);
  await opslag.klaar();
  opslag.zetApparaatSleutel(null);
  waarden.forEach(([k, w]) => { if (w != null) opslag.schrijf(k, w); });
  opslag.schrijf(SLEUTEL_OPSLAG, JSON.stringify({ zout: kluisZoutSessie, jwk: await crypto.subtle.exportKey("jwk", kluisSleutelSessie) }));
  opslag.verwijder(FACEID_OPSLAG);
}

/** Uitleg over het delen met reisgenoten, voor Instellingen. */
function gedeeldStatusTekst() {
  if (typeof Gedeeld === "undefined" || !Gedeeld.aan()) {
    return "Staat uit. Wat je toevoegt blijft op dit toestel. (Zie README: Delen met reisgenoten.)";
  }
  const s = Gedeeld.status();
  const fouten = { login: "inloggen bij Supabase lukte niet (controleer het account)", offline: "geen internet", "geen-sleutel": "log opnieuw in met het wachtwoord" };
  const tijd = s.laatste ? `${String(s.laatste.getHours()).padStart(2, "0")}:${String(s.laatste.getMinutes()).padStart(2, "0")}` : "";
  return `Aan: uitjes, reserveringen, uitgaven, lijsten, notities en bijlagen worden versleuteld gedeeld met iedereen die het reiswachtwoord heeft.${tijd ? ` Laatst bijgewerkt om ${tijd}.` : ""}${s.fout ? ` Let op: ${fouten[s.fout] || s.fout}.` : ""}`;
}

/** Vult het Face ID-blok in Instellingen. */
async function toonFaceIdInstelling() {
  const sectie = $("#s-faceid-sectie");
  if (!sectie || !(await faceIdMogelijk())) return;
  const knop = $("#s-faceid"), uitleg = $("#s-faceid-uitleg");
  const teken = () => {
    const aan = !!faceIdGegevens();
    uitleg.textContent = aan ?
      "Aan. De app vraagt Face ID bij het openen; de reisgegevens staan versleuteld op dit toestel. Het wachtwoord werkt altijd als reserve." :
      faceIdHalverwege ? "Passkey is gemaakt. Tik nog één keer om Face ID te bevestigen." :
      "Ontgrendel de app voortaan met Face ID. De reisgegevens op dit toestel worden dan versleuteld. Vereist iOS 18 of nieuwer.";
    knop.textContent = aan ? "Face ID uitzetten" : faceIdHalverwege ? "Bevestig met Face ID" : "Face ID aanzetten";
    knop.className = `btn btn--klein ${faceIdHalverwege && !aan ? "btn--blauw" : "btn--licht"}`;
  };
  teken();
  sectie.hidden = false;
  const status = $("#s-faceid-status");
  // Meldingen hier in het venster zelf: een toast valt achter het geopende venster.
  const meld = (tekst) => { status.textContent = tekst; toon(tekst); };
  knop.onclick = async () => {
    knop.disabled = true;
    status.textContent = "Even wachten op Face ID…";
    try {
      if (faceIdGegevens()) { await zetFaceIdUit(); meld("Face ID staat uit."); }
      else {
        const stap = await zetFaceIdAan();
        meld(stap === "klaar" ? "Face ID staat aan. Vanaf nu ontgrendel je de app met Face ID." : "Bijna klaar: tik op Bevestig met Face ID.");
      }
    } catch (e) {
      console.warn("Face ID:", e);
      const naam = (e && e.name) || "fout";
      meld(e.message === "geen-prf" ? "Dit toestel of deze browser ondersteunt dit nog niet (iOS 18 of nieuwer nodig)." :
        e.message && e.message.startsWith("Log eerst") ? e.message :
        naam === "NotAllowedError" ? "Face ID is geannuleerd of niet toegestaan (NotAllowedError). Probeer het nog een keer." :
        `Face ID aanzetten lukte niet (${naam}: ${e.message || ""}).`);
    } finally {
      knop.disabled = false;
      teken();
    }
  };
}

/** Wist sleutel en reisgegevens van dit apparaat. */
async function uitloggen() {
  const tekst = delenAan() ?
    "Uitloggen wist de reisgegevens van dit apparaat. De gedeelde gegevens blijven bewaard en komen terug als je weer inlogt. Doorgaan?" :
    "Uitloggen wist de reisgegevens van dit apparaat, ook je uitgaven en afgevinkte items. Maak eerst een back-up als je die wilt bewaren. Doorgaan?";
  if (!(await vraag(tekst))) return;
  [SLEUTEL_OPSLAG, START_OPSLAG, OPSLAG_SLEUTEL, CACHE_SLEUTEL, FACEID_OPSLAG].forEach((k) => opslag.verwijder(k));
  if (typeof Gedeeld !== "undefined") Gedeeld.vergeet();
  await bijlagen.wisAlles();
  location.reload();
}

/* ---------------------------------------------------------------------
   7. NAVIGATIE EN OPSTARTEN
   --------------------------------------------------------------------- */

function gaNaar(scherm) {
  if (scherm === "lijsten") scherm = lijstWeergave; // oude links
  if (breed() && scherm === "programma") scherm = "tijdbalk";
  if (breed() && scherm === "paklijst") scherm = "budget";
  // To-do en Paklijst zijn aparte menuknoppen, maar delen het scherm Lijsten.
  if (scherm === "todos" || scherm === "paklijst") lijstWeergave = scherm;
  actiefScherm = scherm === "todos" || scherm === "paklijst" ? "lijsten" : scherm;
  const naast = breed() && actiefScherm === "budget";
  document.body.classList.toggle("budget-naast-paklijst", naast);
  document.querySelectorAll(".screen").forEach((s) => { s.hidden = !(s.id === `scherm-${actiefScherm}` || (naast && s.id === "scherm-lijsten")); });
  document.querySelectorAll(".tab").forEach((t) => {
    if (t.dataset.scherm === scherm) t.setAttribute("aria-current", "page"); else t.removeAttribute("aria-current");
  });
  tekenActiefScherm();
  window.scrollTo({ top: 0 });
  if (location.hash !== `#${scherm}`) history.replaceState(null, "", `#${scherm}`);
}

async function start() {
  // Service worker voor offline gebruik (alleen via https of localhost).
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) {
    navigator.serviceWorker.register("sw.js", { updateViaCache: "none" })
      .then((reg) => reg.update())
      .catch((e) => console.info("Service worker niet geregistreerd:", e.message));
    // Neemt een nieuwe versie het over, laad dan één keer opnieuw zodat je meteen de nieuwste app ziet.
    // (Niet bij de allereerste keer: dan was er nog geen oude versie.)
    let herladen = !navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (herladen) return;
      // Met Face ID aan zou herladen opnieuw om Face ID vragen. De bestanden komen online al
      // vers van het netwerk, dus de nieuwe versie is er dan ook zonder herladen.
      if (faceIdGegevens()) return;
      herladen = true;
      location.reload();
    });
  }

  // Eerst inloggen; daarna pas de reisgegevens laden en tekenen.
  const startgegevens = (await automatischOntgrendelen()) || (await inlogScherm());
  CONFIG.startgegevens = startgegevens;
  document.body.classList.remove("vergrendeld");
  data = laadData();

  document.querySelectorAll(".tab").forEach((t) => t.addEventListener("click", () => gaNaar(t.dataset.scherm)));
  // Wordt het venster breder of smaller dan de grens, dan de pagina-indeling aanpassen.
  BREED.addEventListener("change", () => gaNaar(location.hash.replace("#", "") || "overzicht"));
  $("#btn-instellingen").addEventListener("click", openInstellingen);
  if (typeof Gedeeld !== "undefined" && Gedeeld.aan()) {
    $("#btn-ai").hidden = false;
    $("#btn-ai").addEventListener("click", openAi);
  }
  $("#dialoog-sluit").addEventListener("click", sluitDialoog);
  // Klik op de achtergrond sluit het dialoogvenster.
  $("#dialoog").addEventListener("click", (e) => { if (e.target.id === "dialoog") sluitDialoog(); });

  // Eerste keer: gegevens meteen opslaan zodat alles bewaard blijft.
  if (!opslag.lees(OPSLAG_SLEUTEL)) bewaar({ teken: false });

  const vanHash = location.hash.replace("#", "");
  gaNaar(["overzicht", "tijdbalk", "programma", "budget", "lijsten", "todos", "paklijst"].includes(vanHash) ? vanHash : "overzicht");

  haalWeerOp();
  haalVluchtenOp();
  haalKoersOp();
  controleerInchecken();
  if (typeof Gedeeld !== "undefined") Gedeeld.start();

  // Bij terugkeren naar de app (bv. na een dag) alles bijwerken.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") { tekenActiefScherm(); haalWeerOp(); haalVluchtenOp(); haalKoersOp(); controleerInchecken(); }
  });
  window.addEventListener("online", () => { haalWeerOp(); haalVluchtenOp(); haalKoersOp(); });
}

start();
