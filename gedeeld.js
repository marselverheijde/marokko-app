/* =====================================================================
   Gedeelde gegevens met reisgenoten (Supabase)
   ---------------------------------------------------------------------
   Wat iemand toevoegt of wijzigt (uitjes, reserveringen, uitgaven,
   lijsten, notities, bijlagen) komt bij iedereen die het reiswachtwoord
   heeft. Alles wordt op het toestel versleuteld met een sleutel die uit
   het reiswachtwoord volgt: Supabase ziet alleen onleesbare tekst.

   Opslag in Supabase:
   - tabel reis_items: één rij per item (id, data = versleuteld, door, gewijzigd)
   - bucket "bijlagen": versleutelde pdf's en foto's
   Inloggen bij Supabase gebeurt met één gedeeld account; het wachtwoord
   daarvan wordt ook uit het reiswachtwoord afgeleid.

   Synchronisatie per item, de laatste wijziging wint. Plekken, vluchten
   en de reisinstellingen gaan als één geheel (volgorde blijft gelijk).
   Uit als CONFIG.gedeeld.url of .sleutel leeg is.
   ===================================================================== */

const Gedeeld = (() => {
  const C = (typeof CONFIG !== "undefined" && CONFIG.gedeeld) || {};
  const aan = () => Boolean(C.url && C.sleutel);
  const SYNC_OPSLAG = "marokko-sync-v1";
  const APPARAAT_OPSLAG = "marokko-apparaat-v1";
  const LIJSTEN = ["activiteiten", "uitgaven", "todos", "paklijst"];
  const GEHEEL = ["plekken", "vluchten"];
  const INTERVAL_MS = 60 * 1000;

  let sleutel = null;       // AES-GCM-sleutel voor de gedeelde gegevens
  let wachtwoord = null;    // afgeleid wachtwoord voor het Supabase-account
  let token = null, tokenTot = 0;
  let bezig = null, opnieuw = false, timer = null;
  let staat = { laatste: null, fout: "" };

  const apparaat = (() => {
    let id = opslag.lees(APPARAAT_OPSLAG);
    if (!id) { id = nieuwId(); opslag.schrijf(APPARAAT_OPSLAG, id); }
    return id;
  })();

  const leesSync = () => {
    try { return JSON.parse(opslag.lees(SYNC_OPSLAG)) || null; } catch (e) { return null; }
  };
  let sync = leesSync() || { sinds: null, bekend: {}, bijlagen: {} };
  const bewaarSync = () => opslag.schrijf(SYNC_OPSLAG, JSON.stringify(sync));

  /** Korte vingerafdruk van een tekst (geen beveiliging, alleen om wijzigingen te zien). */
  function vinger(tekst) {
    let h = 0x811c9dc5;
    for (let i = 0; i < tekst.length; i++) { h ^= tekst.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    return (h >>> 0).toString(36) + ":" + tekst.length;
  }

  /* ----- sleutels uit het reiswachtwoord ----- */
  async function maakSleutels() {
    if (sleutel) return;
    if (!kluisSleutelSessie) throw new Error("geen-sleutel");
    const ruw = await crypto.subtle.exportKey("raw", kluisSleutelSessie);
    const basis = await crypto.subtle.importKey("raw", ruw, "HKDF", false, ["deriveKey", "deriveBits"]);
    const leeg = new Uint8Array(32);
    sleutel = await crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: leeg, info: new TextEncoder().encode("marokko-gedeeld-data") },
      basis, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    const bits = await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: leeg, info: new TextEncoder().encode("marokko-gedeeld-login") }, basis, 256);
    wachtwoord = naarB64(bits).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  /* ----- Supabase via gewone fetch (geen extra bibliotheek nodig) ----- */
  async function inloggen() {
    if (token && Date.now() < tokenTot) return token;
    const r = await fetch(`${C.url}/auth/v1/token?grant_type=password`, {
      method: "POST", headers: { apikey: C.sleutel, "Content-Type": "application/json" },
      body: JSON.stringify({ email: C.email, password: wachtwoord })
    });
    if (!r.ok) throw new Error(r.status === 400 ? "login" : `auth ${r.status}`);
    const j = await r.json();
    token = j.access_token;
    tokenTot = Date.now() + Math.max(60, (j.expires_in || 3600) - 120) * 1000;
    return token;
  }

  async function api(pad, opties = {}) {
    const t = await inloggen();
    const r = await fetch(`${C.url}${pad}`, { ...opties, headers: { apikey: C.sleutel, Authorization: `Bearer ${t}`, ...(opties.headers || {}) } });
    if (r.status === 401) { token = null; throw new Error("verlopen"); }
    if (!r.ok) throw new Error(`${pad.split("?")[0]} ${r.status}`);
    return r;
  }

  async function versleutel(obj) {
    const p = await versleutelBytes(sleutel, new TextEncoder().encode(JSON.stringify(obj)));
    return `${p.iv}:${p.ct}`;
  }
  async function ontsleutelTekst(tekst) {
    const [iv, ct] = tekst.split(":");
    return JSON.parse(new TextDecoder().decode(await ontsleutelBytes(sleutel, { iv, ct })));
  }

  /* ----- de reisgegevens als losse items ----- */
  function itemsUitData() {
    const items = {};
    for (const naam of LIJSTEN) for (const x of data[naam] || []) items[`${naam}:${x.id}`] = x;
    for (const naam of GEHEEL) items[naam] = data[naam];
    for (const [datum, tekst] of Object.entries(data.dagNotities || {})) if (tekst) items[`dag:${datum}`] = tekst;
    const { koers, terug, ...reis } = data.reis; // koers komt van internet, terug wordt berekend
    items.reis = reis;
    return items;
  }

  /** Verwerkt één item van een reisgenoot in de gegevens. Geeft true als er iets veranderde. */
  function pasToe(id, waarde) {
    const [soort, ...rest] = id.split(":");
    const sub = rest.join(":");
    if (LIJSTEN.includes(soort)) {
      const lijst = data[soort] || (data[soort] = []);
      const i = lijst.findIndex((x) => String(x.id) === sub);
      if (waarde == null) { if (i >= 0) lijst.splice(i, 1); }
      else if (i >= 0) lijst[i] = waarde; else lijst.push(waarde);
      return true;
    }
    if (GEHEEL.includes(soort) && Array.isArray(waarde)) { data[soort] = waarde; return true; }
    if (soort === "dag") {
      if (waarde == null) delete data.dagNotities[sub]; else data.dagNotities[sub] = waarde;
      return true;
    }
    if (soort === "reis" && waarde) { Object.assign(data.reis, waarde); return true; }
    return false;
  }

  /** Herkent hetzelfde item met een ander id (bv. startgegevens op twee toestellen). */
  function handtekening(soort, x) {
    if (!x) return "";
    if (soort === "activiteiten") return [x.plekId, x.titel, x.datum, x.link].join("|");
    if (soort === "uitgaven") return [x.bedrag, x.valuta, x.datum, x.categorie, x.notitie].join("|");
    if (soort === "todos") return x.tekst;
    if (soort === "paklijst") return [x.categorie, x.tekst].join("|");
    return "";
  }

  /* ----- bijlagen ----- */
  async function uploadBijlage(b) {
    const bytes = new Uint8Array(await b.blob.arrayBuffer());
    const p = await versleutelBytes(sleutel, bytes);
    const pakket = new Uint8Array([...naarBytes(p.iv), ...naarBytes(p.ct)]);
    await api(`/storage/v1/object/bijlagen/${encodeURIComponent(b.id)}`, {
      method: "POST", headers: { "Content-Type": "application/octet-stream", "x-upsert": "true" }, body: pakket
    });
    return { plekId: b.plekId, naam: b.naam, type: b.type, datum: b.datum };
  }

  async function downloadBijlage(id, meta) {
    const r = await api(`/storage/v1/object/authenticated/bijlagen/${encodeURIComponent(id)}`);
    const pakket = new Uint8Array(await r.arrayBuffer());
    const platte = await crypto.subtle.decrypt({ name: "AES-GCM", iv: pakket.slice(0, 12) }, sleutel, pakket.slice(12));
    await bijlagen.bewaar({ id, ...meta, blob: new Blob([platte], { type: meta.type || "application/octet-stream" }) });
  }

  /* ----- één synchronisatieronde ----- */
  async function ronde() {
    await maakSleutels();
    const eersteKeer = !sync.sinds;
    let veranderd = false, nieuweBijlagen = 0;

    // 1. Ophalen wat reisgenoten veranderden.
    const sinds = sync.sinds || "1970-01-01T00:00:00Z";
    const r = await api(`/rest/v1/reis_items?select=id,data,door,gewijzigd&gewijzigd=gte.${encodeURIComponent(sinds)}&order=gewijzigd.asc&limit=5000`);
    const rijen = await r.json();
    for (const rij of rijen) {
      if (rij.gewijzigd > (sync.sinds || "")) sync.sinds = rij.gewijzigd;
      if (rij.door === apparaat && !eersteKeer) continue;
      const waarde = rij.data ? await ontsleutelTekst(rij.data) : null;
      const vingerafdruk = vinger(JSON.stringify(waarde));
      if (sync.bekend[rij.id] === vingerafdruk) continue;

      if (rij.id.startsWith("bijlage:")) {
        const id = rij.id.slice(8);
        if (waarde) { await downloadBijlage(id, waarde); nieuweBijlagen++; sync.bijlagen[id] = true; }
        else { await bijlagen.wis(id); delete sync.bijlagen[id]; }
        sync.bekend[rij.id] = vingerafdruk;
        continue;
      }
      // Eerste keer: dubbele items uit de startgegevens samenvoegen.
      const [soort] = rij.id.split(":");
      if (eersteKeer && waarde && LIJSTEN.includes(soort)) {
        const h = handtekening(soort, waarde);
        const dubbel = (data[soort] || []).findIndex((x) => String(x.id) !== String(waarde.id) && handtekening(soort, x) === h);
        if (dubbel >= 0) data[soort].splice(dubbel, 1);
      }
      if (pasToe(rij.id, waarde)) {
        veranderd = true;
        if (waarde == null) delete sync.bekend[rij.id]; else sync.bekend[rij.id] = vingerafdruk;
      }
    }
    if (veranderd) bewaar({ teken: false });

    // 2. Eigen wijzigingen versturen.
    const items = itemsUitData();
    const rijenUit = [];
    for (const [id, waarde] of Object.entries(items)) {
      const v = vinger(JSON.stringify(waarde));
      if (sync.bekend[id] !== v) { rijenUit.push({ id, data: await versleutel(waarde), door: apparaat }); sync.bekend[id] = v; }
    }
    for (const id of Object.keys(sync.bekend)) {
      if (id.startsWith("bijlage:") || id in items) continue;
      rijenUit.push({ id, data: null, door: apparaat });
      delete sync.bekend[id];
    }
    // Bijlagen die nog niet gedeeld zijn.
    for (const b of await bijlagen.alle()) {
      if (sync.bijlagen[b.id]) continue;
      const meta = await uploadBijlage(b);
      rijenUit.push({ id: `bijlage:${b.id}`, data: await versleutel(meta), door: apparaat });
      sync.bijlagen[b.id] = true;
      sync.bekend[`bijlage:${b.id}`] = vinger(JSON.stringify(meta));
    }
    for (const id of Object.keys(sync.bijlagen)) {
      if (sync.bijlagen[id] === "wissen") {
        await api(`/storage/v1/object/bijlagen/${encodeURIComponent(id)}`, { method: "DELETE" }).catch(() => {});
        rijenUit.push({ id: `bijlage:${id}`, data: null, door: apparaat });
        delete sync.bijlagen[id];
        sync.bekend[`bijlage:${id}`] = vinger("null");
      }
    }
    for (let i = 0; i < rijenUit.length; i += 200) {
      await api("/rest/v1/reis_items", {
        method: "POST", headers: { "Content-Type": "application/json", Prefer: "resolution=merge-duplicates,return=minimal" },
        body: JSON.stringify(rijenUit.slice(i, i + 200))
      });
    }
    bewaarSync();
    staat = { laatste: new Date(), fout: "" };
    if (veranderd || nieuweBijlagen) {
      tekenActiefScherm();
      if (!eersteKeer) toon("Nieuwe informatie van je reisgenoot binnengekomen.");
    }
  }

  async function synchroniseer() {
    if (!aan() || !data || !kluisSleutelSessie) return;
    if (!navigator.onLine) { staat.fout = "offline"; return; }
    if (bezig) { opnieuw = true; return bezig; }
    bezig = (async () => {
      try {
        await ronde();
      } catch (e) {
        if (e.message === "verlopen") { try { await ronde(); } catch (e2) { staat.fout = e2.message; } }
        else staat.fout = e.message;
        console.info("Delen:", staat.fout);
      } finally {
        bezig = null;
        if (opnieuw) { opnieuw = false; synchroniseer(); }
      }
    })();
    return bezig;
  }

  /** Praten met AI: roept de Supabase-functie "praat" aan als ingelogde reiziger. */
  async function praat(body) {
    await maakSleutels();
    const t = await inloggen();
    const r = await fetch(`${C.url}/functions/v1/praat`, {
      method: "POST",
      headers: { apikey: C.sleutel, Authorization: `Bearer ${t}`, "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    let j = {};
    try { j = await r.json(); } catch (e) { /* geen JSON */ }
    if (r.status === 401) token = null;
    if (!r.ok) throw new Error(j.fout || (r.status === 404 ? "de functie 'praat' staat nog niet in Supabase" : `fout ${r.status}`));
    return j;
  }

  return {
    aan,
    praat,
    /** Na het inloggen: meteen synchroniseren en daarna elke minuut. */
    start() {
      if (!aan()) return;
      synchroniseer();
      setInterval(() => { if (document.visibilityState === "visible") synchroniseer(); }, INTERVAL_MS);
      document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") synchroniseer(); });
      window.addEventListener("online", synchroniseer);
    },
    /** Na elke wijziging: kort wachten en dan versturen. */
    gewijzigd() {
      if (!aan()) return;
      clearTimeout(timer);
      timer = setTimeout(synchroniseer, 1500);
    },
    bijlageGewist(id) {
      if (!aan()) return;
      if (sync.bijlagen[id]) { sync.bijlagen[id] = "wissen"; bewaarSync(); }
      this.gewijzigd();
    },
    nu: synchroniseer,
    status() { return { aan: aan(), ...staat }; },
    /** Wist de synchronisatiestand (bij uitloggen). */
    vergeet() { opslag.verwijder(SYNC_OPSLAG); sync = { sinds: null, bekend: {}, bijlagen: {} }; }
  };
})();
