import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { creerAnnonceur, creerSuivi, dureeVoix, nomGare, phrase, programme, projeter, reperer, situer, vitesseHabituelle } from "../appli/guide.js";
import { aJour, fichiers } from "../outils/version.mjs";

const lire = (f) => JSON.parse(readFileSync(new URL(`../${f}`, import.meta.url), "utf8"));
const index = lire("lignes/index.json");

/** Roule d'un bout à l'autre, une position par seconde, muette sous les tunnels. */
function rouler(ligne, sens, cote, unique, { bruit = 0 } = {}) {
  const suivi = creerSuivi(ligne, sens);
  const elements = programme(ligne, sens, cote);
  const annonceur = creerAnnonceur(elements);
  const dites = [];
  const reperes = [];
  let libre = 0;
  for (let s = 0, p = 0, v; p <= ligne.longueur; s++, p += v) {
    const m = sens === "aller" ? p : ligne.longueur - p;
    v = vitesseHabituelle(ligne, m, unique);
    if (!ligne.tunnels.some(([a, b]) => m > a && m < b)) {
      const { lat, lon } = situer(ligne.trace, m);
      const d = (((s * 7919) % 100) / 50 - 1) * bruit;
      suivi.recevoir({ t: s * 1000, tGps: s * 1000, lat: lat + d / 111195, lon, precision: 15, vitesse: v });
    }
    if (s < libre) continue;
    const a = annonceur.suivant(suivi.estimer(s * 1000));
    if (!a) continue;
    libre = s + dureeVoix(a.texte);
    if (a.repere) {
      reperes.push({ id: a.element.id, ecart: (p - a.element.p) / v });
      continue;
    }
    dites.push({ ...a, avance: (a.element.p - p) / v, fin: (a.element.p - p) / v - dureeVoix(a.texte) });
  }
  return { elements, dites, reperes };
}

for (const { id, vitesse } of index) {
  const ligne = lire(`lignes/${id}/ligne.json`);

  for (const cote of ["G", "D"])
    test(`${id} ${cote} : jamais plus de deux minutes et demie sans annonce, hors tunnels`, () => {
      const reperes = [0, ...programme(ligne, "aller", cote).map((e) => e.p), ligne.longueur];
      const duree = (a, b) => {
        let s = 0;
        for (let m = a; m < b; m += 10) if (!ligne.tunnels.some(([d, f]) => m >= d && m < f)) s += Math.min(10, b - m) / vitesseHabituelle(ligne, m, vitesse);
        return s;
      };
      const silences = reperes.slice(1).map((p, i) => [reperes[i], p]).filter(([a, b]) => duree(a, b) > 155);
      assert.deepEqual(silences, []);
    });

  test(`${id} : données cohérentes`, () => {
    ligne.trace.forEach((pt, i) => i && assert.ok(pt[2] > ligne.trace[i - 1][2], `tracé ${i}`));
    assert.equal(new Set(ligne.elements.map((e) => e.id)).size, ligne.elements.length);
    for (const e of ligne.elements) {
      assert.ok(e.m >= 0 && e.m <= ligne.longueur, e.id);
      assert.ok(["G", "D", "2"].includes(e.cote), e.id);
      assert.ok(e.type === "gare" || (e.texte.endsWith(".") && e.texte.length <= 170 && e.source.startsWith("https://")), e.id);
    }
  });

  for (const sens of ["aller", "retour"])
    for (const cote of ["G", "D"])
      test(`${id} ${sens} ${cote} : tout est annoncé, à temps et une seule fois`, () => {
        const { elements, dites, reperes } = rouler(ligne, sens, cote, vitesse, { bruit: 20 });
        const manques = elements.filter((e) => !dites.some((d) => d.element.id === e.id)).map((e) => e.id);
        assert.deepEqual(manques, []);
        assert.equal(new Set(dites.map((d) => d.element.id)).size, dites.length);
        const attendus = dites.filter((d) => d.element.repere !== false && d.avance > 12).length;
        assert.ok(reperes.length > attendus * 0.8, `« maintenant » : ${reperes.length} sur ${attendus}`);
        for (const r of reperes) assert.ok(r.ecart > -3 && r.ecart < 5, `« maintenant » décalé : ${r.id} ${r.ecart} s`);
        for (const d of dites) {
          assert.ok(d.avance <= 62, `${d.element.id} trop tôt : ${d.avance} s`);
          // Une annonce courte peut finir au passage, jamais longtemps après (sauf la gare de départ).
          assert.ok(d.fin > (d.element.repere === false ? -16 : -6) || d.element.p < 6000, `${d.element.id} trop tard : ${d.fin} s`);
        }
      });
}

const ligne = lire("lignes/paris-cherbourg/ligne.json");
const element = (id) => ligne.elements.find((e) => e.id === id);

test("les côtés connus sont justes, et s'inversent au retour", () => {
  assert.equal(element("maison-zola").cote, "G");
  assert.equal(element("basilique-lisieux").cote, "D");
  const aGauche = (sens) => programme(ligne, sens, "G").map((e) => e.id);
  assert.ok(aGauche("aller").includes("maison-zola") && !aGauche("aller").includes("basilique-lisieux"));
  assert.ok(!aGauche("retour").includes("maison-zola") && aGauche("retour").includes("basilique-lisieux"));
});

test("projeter et situer sont inverses", () => {
  for (const m of [0, 12345, 200000, ligne.longueur]) {
    const r = projeter(ligne.trace, situer(ligne.trace, m));
    assert.ok(Math.abs(r.m - m) < 5 && r.ecart < 1, `${m} → ${r.m}`);
  }
});

const gps = (m, s, plus = {}) => ({ t: s * 1000, tGps: s * 1000, ...situer(ligne.trace, m), precision: 20, vitesse: 40, ...plus });

test("positions vagues, périmées, hors de la ligne ou aberrantes : ignorées", () => {
  const suivi = creerSuivi(ligne, "aller");
  assert.equal(suivi.recevoir(gps(150000, 0, { precision: 1200 })), false);
  assert.equal(suivi.estimer(0).etat, "imprecis");
  assert.equal(suivi.recevoir(gps(150000, 60, { tGps: 16000 })), false);
  assert.equal(suivi.recevoir({ ...gps(150000, 61), lat: 45.76, lon: 4.85 }), false);
  assert.equal(suivi.estimer(61000).etat, "ailleurs");
  assert.equal(suivi.recevoir(gps(150000, 62)), true);
  assert.equal(suivi.recevoir(gps(150264, 63, { precision: 50 })), false, "saut de 224 m en une seconde");
  assert.equal(suivi.recevoir(gps(150080, 64)), true);
});

test("sans GPS, on prolonge peu de temps, sauf sous un tunnel", () => {
  const [entree, sortie] = ligne.tunnels.reduce((a, b) => (b[1] - b[0] > a[1] - a[0] ? b : a));
  const suivi = creerSuivi(ligne, "aller");
  suivi.recevoir(gps(entree - 100, 0));
  const milieu = suivi.estimer((((sortie - entree) / 2) / 40) * 1000);
  assert.deepEqual([milieu.etat, milieu.tunnel], ["ok", true]);
  assert.equal(suivi.estimer(200000).etat, "perdu");
  const dehors = creerSuivi(ligne, "aller");
  dehors.recevoir(gps(160000, 0));
  assert.equal(dehors.estimer(10000).etat, "ok");
  assert.equal(dehors.estimer(30000).etat, "perdu");
});

test("un mauvais sens est signalé, pas un simple recul du GPS", () => {
  const suivi = creerSuivi(ligne, "retour");
  suivi.recevoir(gps(150000, 0));
  suivi.recevoir(gps(150400, 10));
  assert.equal(suivi.contresens(), false);
  suivi.recevoir(gps(151200, 30));
  assert.equal(suivi.contresens(), true);
});

test("à l'arrêt, seule la gare où l'on se trouve est annoncée", () => {
  const annonceur = creerAnnonceur(programme(ligne, "aller", "D"));
  const p = element("gare-caen").m;
  assert.equal(annonceur.suivant({ etat: "ok", p, v: 0 }).texte, "Gare de Caen.");
  assert.equal(annonceur.suivant({ etat: "ok", p, v: 0 }), null);
});

test("« maintenant » est dit au passage, une fois, et peut être coupé", () => {
  const e = { id: "a", type: "nature", nom: "La mer", cote: "D", texte: "la mer.", p: 1000 };
  const dire = (options) => {
    const annonceur = creerAnnonceur([e], new Set(), options);
    return Array.from({ length: 40 }, (_, s) => [s, annonceur.suivant({ etat: "ok", p: s * 40, v: 40 })?.texte]).filter((x) => x[1]);
  };
  assert.deepEqual(dire(), [[5, "À droite, dans 20 secondes : la mer."], [24, "Maintenant."]]);
  assert.equal(dire({ reperes: false }).length, 1);
});

test("une observation est située là où est le train, du bon côté de la ligne", () => {
  const ou = { etat: "ok", p: 100000, v: 40 };
  const aller = reperer(ligne, "aller", "D", ou);
  assert.deepEqual([aller.m, aller.cote, aller.kmh], [100000, "D", 144]);
  assert.ok(Math.abs(projeter(ligne.trace, aller).m - 100000) < 5);
  const retour = reperer(ligne, "retour", "D", ou);
  assert.deepEqual([retour.m, retour.cote], [ligne.longueur - 100000, "G"]);
  assert.deepEqual(reperer(ligne, "aller", "G", { etat: "perdu", p: 100000, v: 0 }), { cote: "G", m: null });
});

test("les phrases sont correctes", () => {
  assert.equal(nomGare("Évreux"), "Gare d'Évreux");
  assert.equal(nomGare("Le Molay-Littry"), "Gare du Molay-Littry");
  assert.equal(nomGare("Les Mureaux"), "Gare des Mureaux");
  assert.equal(phrase({ type: "gare", nom: "Caen", texte: "" }, 21), "Gare de Caen, dans 20 secondes.");
  assert.equal(phrase({ type: "nature", cote: "G", texte: "la mer." }, 19), "À gauche, dans 20 secondes : la mer.");
  assert.equal(phrase({ type: "nature", cote: "2", repere: false, texte: "vous traversez le Bessin." }, 21), "Vous traversez le Bessin.");
  assert.equal(phrase({ type: "nature", cote: "2", texte: "la mer." }, 3), "Maintenant : la mer.");
});

test("le mode sans réseau contient tout, et sa version est à jour", () => {
  for (const f of fichiers) assert.ok(existsSync(new URL(`../${f}`, import.meta.url)), f);
  for (const { id } of index) assert.ok(fichiers.includes(`lignes/${id}/ligne.json`), id);
  assert.ok(aJour, "lancer node outils/version.mjs");
});
