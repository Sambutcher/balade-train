// Calculs purs, sans accès au téléphone : ils sont testés dans tests/logique.test.mjs.

export const DELAI_ANNONCE_S = 25; // on annonce une gare 25 s avant de l'atteindre
export const RAYON_GARE_M = 500; // ou dès qu'on en est à moins de 500 m
// Avant que le GPS soit prêt, le téléphone donne des positions estimées à partir du réseau,
// fausses de plusieurs centaines de mètres : elles ne doivent rien annoncer.
const PRECISION_MAX_M = 100;
const AGE_MAX_S = 5; // un iPhone livre parfois d'abord une position gardée en mémoire
const TROU_S = 30; // un silence du GPS plus long que cela est signalé

// Une position ne sert aux annonces que si elle est précise et vient d'être mesurée.
export const estPrecise = (pos) => pos.precision <= PRECISION_MAX_M;
export const estRecente = (pos) => pos.tGps == null || pos.t - pos.tGps <= AGE_MAX_S * 1000;
export const estFiable = (pos) => estPrecise(pos) && estRecente(pos);

export function distance(a, b) {
  const rad = Math.PI / 180;
  const h =
    Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lon - a.lon) * rad) / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(h));
}

export function garePlusProche(pos, gares) {
  let meilleure = null;
  for (const gare of gares) {
    const m = distance(pos, gare);
    if (!meilleure || m < meilleure.m) meilleure = { gare, m };
  }
  return meilleure;
}

// La vitesse donnée par le téléphone manque parfois : on la déduit alors du déplacement.
export function vitesse(pos, precedente) {
  if (pos.vitesse != null && pos.vitesse >= 0) return pos.vitesse;
  if (!precedente) return null;
  const s = (pos.t - precedente.t) / 1000;
  return s > 0 ? distance(pos, precedente) / s : null;
}

export function creerAnnonceur(gares, dejaDites = []) {
  const dites = new Set(dejaDites);
  let precedente = null;
  return function avancer(pos) {
    if (!estFiable(pos)) return [];
    const v = vitesse(pos, precedente);
    const annonces = [];
    for (const gare of gares) {
      if (dites.has(gare.nom)) continue;
      const m = distance(pos, gare);
      const approche = precedente != null && m < distance(precedente, gare) - 1;
      const secondes = v > 0 ? m / v : Infinity;
      let texte = null;
      if (approche && v > 3 && (secondes <= DELAI_ANNONCE_S || m <= RAYON_GARE_M)) {
        const arrondi = Math.max(5, Math.round(secondes / 5) * 5);
        texte = `Gare en vue : ${gare.nom}, dans environ ${arrondi} secondes.`;
      } else if (m <= RAYON_GARE_M) {
        texte = `Vous êtes en gare : ${gare.nom}.`;
      }
      if (texte) {
        dites.add(gare.nom);
        annonces.push({ gare: gare.nom, texte, m: Math.round(m) });
      }
    }
    precedente = pos;
    return annonces;
  };
}

function quantile(valeurs, q) {
  if (!valeurs.length) return null;
  const tri = [...valeurs].sort((a, b) => a - b);
  return tri[Math.min(tri.length - 1, Math.floor(q * tri.length))];
}

// Périodes où la page était cachée (écran verrouillé ou autre appli).
// Une période qui finit par un rechargement est une page fermée, pas un écran verrouillé.
function periodesCachees(journal, fin) {
  const periodes = [];
  let debut = null;
  for (const e of journal) {
    if (e.type === "cache" && debut == null) debut = e.t;
    if ((e.type === "visible" || e.type === "chargement") && debut != null) {
      periodes.push({ debut, fin: e.t, fermee: e.type === "chargement" });
      debut = null;
    }
  }
  if (debut != null) periodes.push({ debut, fin });
  return periodes;
}

export function resumer(journal) {
  const trie = [...journal].sort((a, b) => a.t - b.t);
  const debut = trie[0]?.t ?? 0;
  const fin = trie.at(-1)?.t ?? 0;
  const gps = trie.filter((e) => e.type === "gps");
  const cachees = periodesCachees(trie, fin);
  const dansCache = (t) => cachees.some((p) => t > p.debut && t < p.fin);

  const intervalles = [];
  const trous = [];
  for (let i = 1; i < gps.length; i++) {
    const s = (gps[i].t - gps[i - 1].t) / 1000;
    intervalles.push(s);
    if (s > TROU_S) {
      const cache = cachees.some((p) => p.debut < gps[i].t && p.fin > gps[i - 1].t);
      trous.push({ t: gps[i - 1].t, s: Math.round(s), cache });
    }
  }
  const premierePrecise = gps.find(estFiable);
  // Le temps utile repart de zéro quand la page revient à l'écran.
  const affichee = Math.max(debut, ...cachees.filter((p) => p.fin <= premierePrecise?.t).map((p) => p.fin));
  const demandes = trie.filter((e) => e.type === "voix-demande");
  const parId = (type) => new Set(trie.filter((e) => e.type === type).map((e) => e.id));
  const debuts = parId("voix-debut");
  const entendues = trie.filter((e) => e.type === "avis" && e.entendu).length;
  const pasEntendues = trie.filter((e) => e.type === "avis" && !e.entendu).length;
  const batterie = trie.filter((e) => e.type === "batterie");

  return {
    debut,
    fin,
    dureeS: Math.round((fin - debut) / 1000),
    positions: gps.length,
    positionsHorsLigne: gps.filter((e) => !e.enLigne).length,
    attentePreciseS: premierePrecise ? Math.round((premierePrecise.t - debut) / 1000) : null,
    attentePreciseAfficheeS: premierePrecise ? Math.round((premierePrecise.t - affichee) / 1000) : null,
    intervalleMedianS: quantile(intervalles, 0.5),
    precisionMedianeM: quantile(gps.map((e) => e.precision), 0.5),
    precision90M: quantile(gps.map((e) => e.precision), 0.9),
    trous,
    erreursGps: trie.filter((e) => e.type === "gps-erreur").length,
    cachees: cachees.filter((p) => !p.fermee && p.fin - p.debut >= 5000).map((p) => ({
      t: p.debut,
      s: Math.round((p.fin - p.debut) / 1000),
      positions: gps.filter((e) => e.t > p.debut && e.t < p.fin).length,
    })),
    voix: {
      demandees: demandes.length,
      parties: demandes.filter((e) => debuts.has(e.id)).length,
      demandeesHorsLigne: demandes.filter((e) => !e.enLigne).length,
      partiesHorsLigne: demandes.filter((e) => !e.enLigne && debuts.has(e.id)).length,
      demandeesCache: demandes.filter((e) => dansCache(e.t)).length,
      entendues,
      pasEntendues,
    },
    ecranPerdu: trie.filter((e) => e.type === "ecran-perdu" && e.visible).length,
    ecranRefuse: trie.filter((e) => e.type === "ecran-refuse").length,
    rouverteHorsLigne: trie.some((e) => (e.type === "chargement" && !e.enLigne) || e.ouverteEnLigne === false),
    batterie: batterie.length > 1 ? [batterie[0].niveau, batterie.at(-1).niveau] : null,
  };
}

export const duree = (s) =>
  s >= 3600
    ? `${Math.floor(s / 3600)} h ${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}`
    : s >= 60
      ? `${Math.floor(s / 60)} min ${String(Math.round(s % 60)).padStart(2, "0")}`
      : `${Math.round(s)} s`;

const nombre = (n) => (Math.round(n * 10) / 10).toLocaleString("fr-FR");

// Lignes [intitulé, valeur] affichées à l'écran et recopiées dans le fichier.
export function lignesResume(r) {
  const horsCache = r.trous.filter((t) => !t.cache);
  const totalTrous = Math.max(0, ...horsCache.map((t) => t.s));
  const lignes = [
    ["Durée", duree(r.dureeS)],
    ["Positions reçues", `${r.positions}, dont ${r.positionsHorsLigne} sans réseau`],
  ];
  const { attentePreciseS: attente, attentePreciseAfficheeS: affichee } = r;
  lignes.push([
    "Première position précise",
    attente == null
      ? "jamais obtenue"
      : `après ${duree(attente)}` + (affichee < attente ? `, dont ${duree(affichee)} depuis le dernier retour sur la page` : ""),
  ]);
  if (r.positions > 1) {
    lignes.push(
      ["Rythme du GPS", `une position toutes les ${nombre(r.intervalleMedianS)} s`],
      ["Précision", `${Math.round(r.precisionMedianeM)} m en général, ${Math.round(r.precision90M)} m dans les moins bons cas`],
      [
        "Coupures du GPS, page affichée",
        horsCache.length ? `${horsCache.length}, la plus longue de ${duree(totalTrous)}` : "aucune de plus de 30 s",
      ],
    );
  }
  lignes.push([
    "Écran verrouillé ou autre appli",
    r.cachees.length
      ? r.cachees.map((c) => `${duree(c.s)} : ${c.positions} position${c.positions > 1 ? "s" : ""}`).join(" ; ")
      : "pas essayé",
  ]);
  const v = r.voix;
  lignes.push([
    "Annonces parties",
    `${v.parties} sur ${v.demandees}` +
      (v.demandeesHorsLigne ? `, dont ${v.partiesHorsLigne} sur ${v.demandeesHorsLigne} sans réseau` : ""),
  ]);
  if (v.entendues + v.pasEntendues) lignes.push(["Ton avis", `${v.entendues} entendues, ${v.pasEntendues} pas entendues`]);
  lignes.push(
    ["Écran", r.ecranRefuse ? "le téléphone a refusé de le garder allumé" : r.ecranPerdu ? `extinction possible ${r.ecranPerdu} fois` : "gardé allumé"],
    ["Page ouverte sans réseau", r.rouverteHorsLigne ? "oui" : "pas constaté"],
  );
  if (r.batterie) lignes.push(["Batterie", `de ${r.batterie[0]} % à ${r.batterie[1]} %`]);
  return lignes;
}

export function fichierTexte(session, journal, appareil) {
  const lignes = lignesResume(resumer(journal)).map(([a, b]) => `${a} : ${b}`);
  return [
    `Essai Balade audio en train${session.simule ? " (TRAJET SIMULÉ)" : ""}`,
    `Début : ${new Date(session.id).toISOString()}`,
    `Appareil : ${appareil}`,
    "",
    ...lignes,
    "",
    "--- mesures détaillées (une par ligne) ---",
    ...journal.map((e) => JSON.stringify(e)),
    "",
  ].join("\n");
}
