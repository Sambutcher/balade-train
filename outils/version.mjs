// Met dans sw.js une VERSION calculée sur les fichiers gardés hors ligne.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const racine = new URL("../", import.meta.url);
const sw = readFileSync(new URL("sw.js", racine), "utf8");
export const fichiers = [...sw.match(/FICHIERS = \[([^\]]+)\]/)[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]).filter((f) => f !== "./");

const empreinte = createHash("sha256");
for (const f of fichiers) empreinte.update(f).update(readFileSync(new URL(f, racine)));
const attendue = `balade-${empreinte.digest("hex").slice(0, 10)}`;
const corrige = sw.replace(/VERSION = "[^"]+"/, `VERSION = "${attendue}"`);
export const aJour = corrige === sw;

if (import.meta.url === `file://${process.argv[1]}`) {
  writeFileSync(new URL("sw.js", racine), corrige);
  console.log(attendue);
}
