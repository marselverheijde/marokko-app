/* =====================================================================
   tools/versleutel.mjs — versleutelt de reisgegevens met een wachtwoord
   ---------------------------------------------------------------------
   Gebruik (Node 18 of nieuwer):
     node tools/versleutel.mjs pad/naar/gegevens.json
   Het script vraagt om het wachtwoord en schrijft gegevens.enc.json in
   de hoofdmap van de app. Zet daarna alleen gegevens.enc.json online,
   NOOIT gegevens.json zelf.

   Versleuteling: AES-GCM 256 bit, sleutel afgeleid van het wachtwoord
   met PBKDF2-SHA256 (600.000 rondes) en een willekeurig zout.
   Verhoog "versie" in gegevens.json als telefoons de nieuwe gegevens
   moeten overnemen (dat vervangt de gegevens op het toestel).
   ===================================================================== */

import { webcrypto as crypto } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const ITERATIES = 600000;
const invoer = process.argv[2];
if (!invoer) {
  console.error("Gebruik: node tools/versleutel.mjs pad/naar/gegevens.json");
  process.exit(1);
}
const uitvoer = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "gegevens.enc.json");

async function vraagWachtwoord() {
  if (process.env.MAROKKO_WACHTWOORD) return process.env.MAROKKO_WACHTWOORD;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const een = await rl.question("Wachtwoord: ");
  const twee = await rl.question("Nog een keer: ");
  rl.close();
  if (een !== twee) throw new Error("De wachtwoorden zijn niet gelijk.");
  if (een.length < 8) throw new Error("Kies een wachtwoord van minstens 8 tekens.");
  return een;
}

const b64 = (buf) => Buffer.from(buf).toString("base64");

const gegevens = JSON.parse(await readFile(invoer, "utf8"));
const wachtwoord = await vraagWachtwoord();
const zout = crypto.getRandomValues(new Uint8Array(16));
const iv = crypto.getRandomValues(new Uint8Array(12));
const basis = await crypto.subtle.importKey("raw", new TextEncoder().encode(wachtwoord), "PBKDF2", false, ["deriveKey"]);
const sleutel = await crypto.subtle.deriveKey(
  { name: "PBKDF2", salt: zout, iterations: ITERATIES, hash: "SHA-256" },
  basis, { name: "AES-GCM", length: 256 }, false, ["encrypt"]);
const versleuteld = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, sleutel,
  new TextEncoder().encode(JSON.stringify(gegevens)));

await writeFile(uitvoer, JSON.stringify({
  formaat: 1, iteraties: ITERATIES, zout: b64(zout), iv: b64(iv), data: b64(versleuteld)
}, null, 2) + "\n");
console.log(`Klaar: ${uitvoer}`);
