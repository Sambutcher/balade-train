import test from "node:test";
import assert from "node:assert/strict";
import { GARES } from "../essai/gares.js";
import { creerAnnonceur, distance, resumer } from "../essai/logique.js";

function trajet(gares, v, { sansVitesse = false } = {}) {
  const positions = [];
  let t = 0;
  for (let i = 1; i < gares.length; i++) {
    const [a, b] = [gares[i - 1], gares[i]];
    const n = Math.ceil(distance(a, b) / v);
    for (let k = 0; k < n; k++, t += 1000)
      positions.push({ t, lat: a.lat + ((b.lat - a.lat) * k) / n, lon: a.lon + ((b.lon - a.lon) * k) / n, precision: 10, vitesse: sansVitesse ? null : v });
  }
  positions.push({ t, ...gares.at(-1), precision: 10, vitesse: 0 });
  return positions;
}

test("les gares se suivent de Paris à Cherbourg", () => {
  for (let i = 1; i < GARES.length; i++) {
    const m = distance(GARES[i - 1], GARES[i]);
    assert.ok(m > 1000 && m < 40000, `${GARES[i - 1].nom} – ${GARES[i].nom} : ${m}`);
  }
});

for (const [nom, gares] of [["aller", GARES], ["retour", [...GARES].reverse()]])
  for (const options of [{}, { sansVitesse: true }])
    test(`${nom} : chaque gare est annoncée une fois, dans l'ordre ${JSON.stringify(options)}`, () => {
      const annoncer = creerAnnonceur(GARES);
      const dites = trajet(gares, 50, options).flatMap(annoncer);
      assert.deepEqual(dites.map((a) => a.gare), gares.map((g) => g.nom));
      for (const a of dites.slice(1)) assert.ok(a.m <= 1250 && a.m > 400, `${a.gare} à ${a.m} m`);
    });

test("une position trop vague ne déclenche rien, une gare déjà dite non plus", () => {
  const paris = { t: 0, ...GARES[0], precision: 400, vitesse: 0 };
  assert.deepEqual(creerAnnonceur(GARES)(paris), []);
  assert.deepEqual(creerAnnonceur(GARES, [GARES[0].nom])({ ...paris, precision: 10 }), []);
});

test("le bilan distingue coupure du GPS et écran verrouillé", () => {
  const gps = (s, enLigne = true) => ({ type: "gps", t: s * 1000, precision: 10, enLigne });
  const r = resumer([
    gps(0), gps(1), gps(61, false),
    { type: "cache", t: 62000 },
    { type: "visible", t: 242000 },
    gps(243, false),
    { type: "voix-demande", id: "a", t: 243000, enLigne: false },
    { type: "voix-debut", id: "a", t: 243100, enLigne: false },
    { type: "chargement", t: 244000, enLigne: false },
  ]);
  assert.deepEqual(r.trous.map((t) => [t.s, t.cache]), [[60, false], [182, true]]);
  assert.deepEqual(r.cachees, [{ t: 62000, s: 180, positions: 0 }]);
  assert.equal(r.voix.partiesHorsLigne, 1);
  assert.equal(r.positionsHorsLigne, 2);
  assert.equal(r.rouverteHorsLigne, true);
});

test("l'attente du GPS précis est comptée depuis le début et depuis le retour sur la page", () => {
  const r = resumer([
    { type: "debut", t: 0 },
    { type: "gps", t: 3000, precision: 3000 },
    { type: "cache", t: 60000 },
    { type: "visible", t: 100000 },
    { type: "gps", t: 190000, precision: 20 },
  ]);
  assert.equal(r.attentePreciseS, 190);
  assert.equal(r.attentePreciseAfficheeS, 90);
});

test("une position précise mais gardée en mémoire n'annonce rien et n'arrête pas l'attente", () => {
  const vieille = { type: "gps", t: 60000, tGps: 15000, ...GARES[0], precision: 20, vitesse: 40 };
  assert.deepEqual(creerAnnonceur(GARES)(vieille), []);
  const r = resumer([{ type: "debut", t: 57000, ouverteEnLigne: false }, vieille, { ...vieille, t: 97000, tGps: 97000 }]);
  assert.equal(r.attentePreciseS, 40);
  assert.equal(r.rouverteHorsLigne, true);
});
