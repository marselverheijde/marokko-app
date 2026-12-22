// Supabase Edge Function "praat": praten met AI over de reisgegevens.
// De app stuurt de vraag, het gesprek tot nu toe en de huidige reisgegevens.
// Claude antwoordt met een kort antwoord en een lijst voorgestelde wijzigingen;
// de app laat die eerst zien en voert ze pas uit na "Toepassen".
//
// Nodig (Supabase-dashboard → Edge Functions → Secrets): ANTHROPIC_API_KEY.
// Alleen ingelogde reizigers (het gedeelde account) mogen deze functie aanroepen.
import Anthropic from "npm:@anthropic-ai/sdk";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const MAX_VRAAG = 2000;          // tekens per bericht
const MAX_GESPREK = 20;          // berichten die meegaan
const MAX_GEGEVENS = 120_000;    // tekens reisgegevens

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["antwoord", "wijzigingen"],
  properties: {
    antwoord: { type: "string", description: "Kort antwoord in het Nederlands voor de reiziger." },
    wijzigingen: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["actie", "lijst", "id", "velden_json", "uitleg"],
        properties: {
          actie: { type: "string", enum: ["toevoegen", "wijzigen", "verwijderen"] },
          lijst: { type: "string", enum: ["activiteiten", "todos", "paklijst", "uitgaven", "dagNotities", "plekken", "vluchten"] },
          id: { type: "string", description: "id van het bestaande item; leeg bij toevoegen. Bij dagNotities de datum (JJJJ-MM-DD)." },
          velden_json: { type: "string", description: "JSON-object met de velden die nieuw zijn of veranderen; \"{}\" bij verwijderen." },
          uitleg: { type: "string", description: "Eén korte regel die de wijziging beschrijft, bv. 'Uitje Hammam op 7 mrt 19:00 toevoegen'." },
        },
      },
    },
  },
};

const SYSTEEM = `Je bent de reisassistent in een reisapp voor een rondreis door Marokko. Je praat Nederlands, kort en vriendelijk.
De reizigers vragen je om gegevens in de app toe te voegen, te wijzigen of te verwijderen, of stellen vragen over hun reis.
Je krijgt de actuele reisgegevens als JSON. Beantwoord vragen op basis daarvan. Verzin geen boekingen, bedragen of tijden die er niet staan; vraag ernaar als iets ontbreekt.
Stel wijzigingen voor in "wijzigingen"; de app laat ze eerst zien en voert ze pas uit als de reiziger op Toepassen tikt. Zeg dus "ik stel voor" en niet "ik heb gedaan".
Lijsten en velden (gebruik alleen deze velden in velden_json):
- activiteiten (uitjes/tripjes): titel, datum (JJJJ-MM-DD), tijd (UU:MM), plekId (id van een plek), status ("geboekt" of "idee"), link, notitie
- todos: tekst, klaar (true/false), deadline (JJJJ-MM-DD), notitie, link
- paklijst: tekst, categorie (kleding, documenten, toilettas, elektronica, woestijn), klaar, notitie, link
- uitgaven: bedrag (getal), valuta ("EUR" of "MAD"), categorie (vervoer, verblijf, eten, activiteiten, souvenirs, overig), datum, notitie, betaald (true/false)
- dagNotities: id is de datum, velden_json {"tekst": "..."} (lege tekst = notitie weghalen). Dit is het programma/de notitie van een dag.
- plekken (verblijfplaatsen): alleen "wijzigen", velden: verblijf, bevestiging, checkin, notitie, link, en voor de rit naar de volgende plek: vertrekTijd (UU:MM, vertrek uit deze plek; in de gegevens heet dit vertrekTijdNaarVolgende), reisUren (getal, bv. 3.5), vervoerNaarVolgende ("auto", "bus", "trein", "taxi", "vlucht" of "anders"). De aankomsttijd bij de volgende plek volgt daar automatisch uit.
- vluchten: alleen "wijzigen", velden: nummer, datum, vertrekTijd, aankomstTijd (plaatselijke tijd). De rit naar het vliegveld op de laatste dag rekent automatisch terug vanaf de terugvlucht.
Bij "wijzigen" alleen de velden die veranderen. Bij "toevoegen" is id leeg. Kies bij een uitje de plekId van de plek waar de reizigers op die datum zijn.
Geen wijzigingen nodig? Geef dan een lege lijst.`;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  if (req.method !== "POST") return json({ fout: "alleen POST" }, 405);

  // Alleen ingelogde gebruikers: controleer het token bij Supabase Auth.
  const auth = req.headers.get("Authorization") || "";
  const apikey = req.headers.get("apikey") || "";
  const gebruiker = await fetch(`${Deno.env.get("SUPABASE_URL")}/auth/v1/user`, { headers: { Authorization: auth, apikey } });
  if (!gebruiker.ok) return json({ fout: "niet ingelogd" }, 401);

  const sleutel = Deno.env.get("ANTHROPIC_API_KEY");
  if (!sleutel) return json({ fout: "ANTHROPIC_API_KEY ontbreekt in de secrets van de functie" }, 500);

  let invoer: { vraag?: string; gesprek?: { rol: string; tekst: string }[]; gegevens?: unknown; vandaag?: string };
  try { invoer = await req.json(); } catch { return json({ fout: "ongeldige invoer" }, 400); }
  const vraag = String(invoer.vraag || "").slice(0, MAX_VRAAG).trim();
  if (!vraag) return json({ fout: "lege vraag" }, 400);
  const gegevens = JSON.stringify(invoer.gegevens ?? {}).slice(0, MAX_GEGEVENS);
  const eerder = (invoer.gesprek || []).slice(-MAX_GESPREK)
    .filter((b) => (b.rol === "ik" || b.rol === "ai") && b.tekst)
    .map((b) => ({ role: b.rol === "ik" ? "user" as const : "assistant" as const, content: String(b.tekst).slice(0, MAX_VRAAG) }));
  // Het gesprek moet met de gebruiker beginnen.
  while (eerder.length && eerder[0].role !== "user") eerder.shift();

  const client = new Anthropic({ apiKey: sleutel });
  try {
    const antwoord = await client.beta.messages.create({
      model: "claude-sonnet-5-6",
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "medium", format: { type: "json_schema", schema: SCHEMA } },
      system: [
        { type: "text", text: SYSTEEM },
        { type: "text", text: `Vandaag is het ${invoer.vandaag || new Date().toISOString().slice(0, 10)}.\nReisgegevens:\n${gegevens}` },
      ],
      messages: [...eerder, { role: "user", content: vraag }],
    } as never) as unknown as { stop_reason: string; content: { type: string; text?: string }[]; usage?: { input_tokens?: number; output_tokens?: number } };

    // Kosten van deze vraag in dollars (Claude Sonnet 5.6: $2 per miljoen invoer-, $10 per miljoen uitvoertokens).
    const u = antwoord.usage || {};
    const kosten_usd = ((u.input_tokens || 0) * 2 + (u.output_tokens || 0) * 10) / 1_000_000;

    if (antwoord.stop_reason !== "end_turn") {
      return json({ antwoord: "Dat lukte niet goed. Probeer het anders te formuleren.", wijzigingen: [], reden: antwoord.stop_reason, kosten_usd });
    }
    const tekst = antwoord.content.filter((b) => b.type === "text").map((b) => b.text).join("");
    return json({ ...JSON.parse(tekst), kosten_usd });
  } catch (e) {
    const status = e instanceof Anthropic.APIError ? e.status ?? 502 : 502;
    return json({ fout: `AI-dienst: ${e instanceof Error ? e.message : String(e)}` }, status === 401 ? 502 : status);
  }
});
