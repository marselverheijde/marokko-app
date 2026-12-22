/* =====================================================================
   config.js — instellingen die je zelf aanpast
   ---------------------------------------------------------------------
   Algemene instellingen. De reisgegevens zelf staan versleuteld in
   gegevens.enc.json (zie onderaan en de README).
   ===================================================================== */

window.APP_CONFIG = {
  /* ---------------------------------------------------------------
     Vluchtstatus via AeroDataBox (gratis "Basic"-plan op RapidAPI).
     1. Maak een gratis account op https://rapidapi.com
     2. Zoek "AeroDataBox" en abonneer je op het gratis Basic-plan.
     3. Kopieer je "X-RapidAPI-Key" hieronder.
     Laat de sleutel leeg ("") om de vluchtstatus uit te zetten;
     de app toont dan alleen de geplande tijden.
     Let op: deze sleutel staat leesbaar in de broncode van je site.
     Gebruik dus alleen een gratis sleutel zonder betaalgegevens.
     --------------------------------------------------------------- */
  vluchtApi: {
    sleutel: "",
    host: "aerodatabox.p.rapidapi.com",
    dagenVooraf: 2,     // hoeveel dagen vóór de vlucht de status wordt opgehaald
    cacheMinuten: 15    // hoe lang een opgehaalde status geldig blijft
  },

  /* Zet hier een datum (bv. "2027-03-10") om de app te testen alsof het
     die dag is ("Jij bent hier", NU-label, aftelteller). null = echte datum. */
  testDatum: null,

  // Delen met reisgenoten via Supabase (zie README). Leeg = uit.
  // De publieke sleutel ("anon"/"publishable") mag openbaar zijn: alle gegevens zijn versleuteld
  // en alleen het gedeelde account (wachtwoord afgeleid van het reiswachtwoord) kan lezen of schrijven.
  gedeeld: {
    url: "https://txlhgfoiwzwwchavzpqa.supabase.co",
    sleutel: "sb_publishable_dBnB1kievueYy5RZkAFJiw_K0-HkD2g", // publieke sleutel van het project
    email: "reizigers@marokko-reisapp.nl"
  },

  /* ---------------------------------------------------------------
     REISGEGEVENS (versleuteld)
     De echte planning (route, verblijven, uitgaven, to-do's) staat NIET
     leesbaar in deze repo, maar versleuteld in gegevens.enc.json.
     De app ontsleutelt die met het wachtwoord bij het inloggen.
     Aanpassen of wachtwoord wijzigen: zie README ("Wachtwoord").
     --------------------------------------------------------------- */
  versleuteldeGegevens: "gegevens.enc.json"
};
