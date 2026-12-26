// Calculs du guide, sans accès au téléphone : ils sont testés dans tests/guide.test.mjs.
//
// Vocabulaire : « m » est la distance en mètres depuis le début du tracé, dans le sens où la ligne
// est décrite ; « p » est la distance parcourue depuis le départ du voyageur, dans son sens à lui.

const PRECISION_MAX_M = 100; // au-delà, la position vient du réseau mobile et non du GPS
const AGE_MAX_MS = 5000; // un iPhone livre parfois d'abord une position gardée en mémoire
const ECART_MAX_M = 400; // plus loin du tracé, on n'est pas sur la ligne
const SILENCE_MAX_S = 20; // durée pendant laquelle on prolonge la dernière position connue
const VITESSE_MIN = 3; // m/s : en dessous, le train est considéré à l'arrêt

const AVANCE_S = 20; // une annonce commence au moins 20 s avant l'élément
const AVANCE_ETENDU_S = 2; // sauf une région ou une commune, dite quand on y entre
const AVANCE_MAX_S = 60; // et au plus 60 s, quand plusieurs éléments se suivent
const RETARD_MAX_S = 2; // un élément dépassé depuis plus longtemps n'est plus annoncé
const REPERE_AVANCE_S = 1; // « maintenant » part 1 s avant le passage, le temps que la voix commence
const REPERE_RETARD_S = 3; // plus tard, il tromperait
const CARACTERES_PAR_S = 14; // débit de la voix, pour prévoir la durée d'une annonce
const RAYON_GARE_M = 400;

const RAD = Math.PI / 180;
const METRES_PAR_DEGRE = 111195;

/** Point du tracé le plus proche : { m, ecart } en mètres. */
export function projeter(trace, { lat, lon }) {
  const kx = METRES_PAR_DEGRE * Math.cos(lat * RAD);
  let m = 0;
  let mini = Infinity;
  let [ax, ay, am] = [(trace[0][1] - lon) * kx, (trace[0][0] - lat) * METRES_PAR_DEGRE, trace[0][2]];
  for (let i = 1; i < trace.length; i++) {
    const bx = (trace[i][1] - lon) * kx;
    const by = (trace[i][0] - lat) * METRES_PAR_DEGRE;
    const bm = trace[i][2];
    const [dx, dy] = [bx - ax, by - ay];
    const long2 = dx * dx + dy * dy;
    const k = long2 ? Math.min(1, Math.max(0, -(ax * dx + ay * dy) / long2)) : 0;
    const d2 = (ax + k * dx) ** 2 + (ay + k * dy) ** 2;
    if (d2 < mini) {
      mini = d2;
      m = am + k * (bm - am);
    }
    [ax, ay, am] = [bx, by, bm];
  }
  return { m, ecart: Math.sqrt(mini) };
}

/** Coordonnées du point situé à m mètres du début : l'inverse de projeter. */
export function situer(trace, m) {
  let i = 1;
  while (i < trace.length - 1 && trace[i][2] < m) i++;
  const [a, b] = [trace[i - 1], trace[i]];
  const k = Math.min(1, Math.max(0, (m - a[2]) / (b[2] - a[2] || 1)));
  return { lat: a[0] + (b[0] - a[0]) * k, lon: a[1] + (b[1] - a[1]) * k };
}

/** Vitesse habituelle du train, en m/s, à m mètres du début. Certaines lignes ont une partie à grande vitesse. */
export function vitesseHabituelle(ligne, m, unique) {
  const palier = ligne.vitesses?.findLast(([debut]) => m >= debut);
  return (palier ? palier[1] : unique) / 3.6;
}

/**
 * Suit le train le long du tracé. Une position reçue est { t, tGps, lat, lon, precision, vitesse },
 * les temps en millisecondes et la vitesse en m/s ou null.
 */
export function creerSuivi(ligne, sens) {
  const enP = (m) => (sens === "aller" ? m : ligne.longueur - m);
  const tunnels = ligne.tunnels.map(([a, b]) => [enP(a), enP(b)].sort((x, y) => x - y));
  let dernier = null; // dernière position acceptée : { p, t, v, precision }
  let etat = "attente"; // attente, imprecis, ailleurs, ok
  let maxP = -Infinity;

  function recevoir(pos) {
    if (pos.precision > PRECISION_MAX_M || (pos.tGps != null && pos.t - pos.tGps > AGE_MAX_MS)) {
      if (!dernier) etat = "imprecis";
      return false;
    }
    const { m, ecart } = projeter(ligne.trace, pos);
    if (ecart > ECART_MAX_M) {
      if (!dernier || pos.t - dernier.t > SILENCE_MAX_S * 1000) {
        etat = "ailleurs";
        dernier = null;
      }
      return false;
    }
    const p = enP(m);
    let v = pos.vitesse != null && pos.vitesse >= 0 ? pos.vitesse : null;
    if (dernier) {
      const s = (pos.t - dernier.t) / 1000;
      if (s <= 0) return false;
      // Un saut est plus grand que ce que la vitesse et la précision expliquent. La tolérance
      // grandit avec le temps : si le train est vraiment là, il est vite retrouvé.
      // On admet aussi la marche inverse, pour reconnaître un sens mal choisi.
      const allure = Math.abs(dernier.v);
      const saut = Math.abs(Math.abs(p - dernier.p) - allure * s);
      if (saut > 30 * s + pos.precision + dernier.precision) return false;
      v ??= 0.7 * allure + 0.3 * (Math.abs(p - dernier.p) / s);
      if (p < dernier.p - pos.precision) v = -v;
    }
    dernier = { p, t: pos.t, v: v ?? 0, precision: pos.precision };
    maxP = Math.max(maxP, p);
    etat = "ok";
    return true;
  }

  /** Où est le train à l'instant t : { etat, p, v, tunnel }. Sans GPS, on prolonge un peu. */
  function estimer(t) {
    if (!dernier) return { etat, p: null, v: 0, tunnel: false };
    const s = Math.max(0, (t - dernier.t) / 1000);
    const p = Math.min(ligne.longueur, Math.max(0, dernier.p + dernier.v * s));
    // Sous un tunnel, le GPS se tait : on prolonge jusqu'à la sortie, avec une marge.
    const tunnel = tunnels.some(([a, b]) => p >= a && p <= b);
    const traverse = tunnels.some(([a, b]) => dernier.p < b && p > a && p < b + dernier.v * SILENCE_MAX_S);
    if (s > SILENCE_MAX_S && !traverse) return { etat: "perdu", p: dernier.p, v: 0, tunnel: false };
    return { etat: "ok", p, v: dernier.v, tunnel };
  }

  /** Vrai si le train recule nettement : le sens choisi au départ n'est pas le bon. */
  const contresens = () => dernier != null && maxP - dernier.p > 1000;

  return { recevoir, estimer, contresens };
}

/** Éléments du voyage dans l'ordre où on les croise, avec leur côté pour le voyageur. */
export function programme(ligne, sens, cote, themes = null) {
  const inverse = { G: "D", D: "G", 2: "2" };
  return ligne.elements
    .map((e) => ({
      ...e,
      p: sens === "aller" ? e.m : ligne.longueur - e.m,
      cote: sens === "aller" ? e.cote : inverse[e.cote],
    }))
    // Un tunnel long est annoncé à son entrée, qui dépend du sens.
    .map((e) => (e.type === "ligne" ? { ...e, p: entree(ligne, sens, e.p) } : e))
    .filter((e) => (e.cote === "2" || e.cote === cote) && (!themes || themes.includes(e.type)))
    .sort((a, b) => a.p - b.p);
}

/**
 * Endroit d'une observation du voyageur, à partir de l'estimation au moment du toucher.
 * `m` et `cote` suivent le sens où la ligne est décrite, comme dans ligne.json ; `m` est null sans GPS.
 */
export function reperer(ligne, sens, cote, { etat, p, v }) {
  const aller = sens === "aller";
  const lieu = { cote: aller ? cote : { G: "D", D: "G" }[cote], m: null };
  if (etat !== "ok") return lieu;
  const m = aller ? p : ligne.longueur - p;
  const { lat, lon } = situer(ligne.trace, m);
  return { ...lieu, m: Math.round(m), lat: Number(lat.toFixed(5)), lon: Number(lon.toFixed(5)), kmh: Math.round(Math.abs(v) * 3.6) };
}

function entree(ligne, sens, p) {
  for (const [a, b] of ligne.tunnels) {
    const [debut, fin] = sens === "aller" ? [a, b] : [ligne.longueur - b, ligne.longueur - a];
    if (p >= debut - 200 && p <= fin + 200) return debut;
  }
  return p;
}

export function nomGare(nom) {
  if (nom.startsWith("Les ")) return `Gare des ${nom.slice(4)}`;
  if (nom.startsWith("Le ")) return `Gare du ${nom.slice(3)}`;
  return /^[AEÉÈIOUY]/.test(nom) ? `Gare d'${nom}` : `Gare de ${nom}`;
}

function delai(s) {
  if (s < 8) return "maintenant";
  if (s > 52) return "dans une minute";
  return `dans ${Math.round(s / 5) * 5} secondes`;
}

/** Phrase dite, selon le temps qui reste au moment où la voix commence. */
export function phrase(e, secondes) {
  if (e.repere === false) return e.texte[0].toUpperCase() + e.texte.slice(1);
  const quand = secondes == null ? "" : delai(secondes);
  if (e.type === "gare") {
    const debut = quand ? `${nomGare(e.nom)}, ${quand}.` : `${nomGare(e.nom)}.`;
    return e.texte ? `${debut} ${e.texte}` : debut;
  }
  const lieu = { G: "À gauche", D: "À droite", 2: "" }[e.cote];
  const debut = [lieu, quand].filter(Boolean).join(", ");
  return debut ? `${debut[0].toUpperCase()}${debut.slice(1)} : ${e.texte}` : e.texte[0].toUpperCase() + e.texte.slice(1);
}

export const dureeVoix = (texte) => 1 + texte.length / CARACTERES_PAR_S;

/** Choisit quoi dire et quand. `dites` contient les identifiants déjà annoncés. */
export function creerAnnonceur(elements, dites = new Set(), { reperes = true } = {}) {
  let derniere = null;
  let attendus = []; // annoncés d'avance : « maintenant » reste à dire à leur passage
  const restants = (p, v) => elements.filter((e) => !dites.has(e.id) && e.p >= p - v * RETARD_MAX_S);

  /** À appeler chaque seconde quand la voix est libre : l'élément à dire maintenant, ou null. */
  function suivant({ etat, p, v }) {
    if (etat !== "ok") return null;
    attendus = attendus.filter((e) => e.p >= p - Math.max(v, 1) * REPERE_RETARD_S);
    if (attendus.length && attendus[0].p - p <= v * REPERE_AVANCE_S) {
      const e = attendus.shift();
      // Si une autre annonce est passée entre-temps, « maintenant » seul serait ambigu.
      const nom = e.type === "gare" ? nomGare(e.nom) : e.nom;
      return { element: e, repere: true, texte: e === derniere ? "Maintenant." : `Maintenant : ${nom}.` };
    }
    if (v < VITESSE_MIN) {
      const gare = elements.find((e) => e.type === "gare" && !dites.has(e.id) && Math.abs(e.p - p) <= RAYON_GARE_M);
      if (!gare) return null;
      dites.add(gare.id);
      return { element: gare, texte: phrase(gare, null) };
    }
    const proches = restants(p, v).filter((e) => (e.p - p) / v <= AVANCE_MAX_S + AVANCE_S);
    if (!proches.length) return null;
    // On part du dernier : chaque annonce doit finir avant que la suivante ne commence.
    let limite = Infinity;
    for (const e of [...proches].reverse()) {
      const s = (e.p - p) / v;
      const avance = e.repere === false ? AVANCE_ETENDU_S : AVANCE_S;
      limite = Math.max(s - AVANCE_MAX_S, Math.min(s - avance, limite - dureeVoix(phrase(e, s))));
    }
    if (limite > 0) return null;
    const e = proches[0];
    const s = (e.p - p) / v;
    const texte = phrase(e, s);
    // Ne pas couvrir un « maintenant » tout proche, si l'annonce peut attendre.
    const repere = attendus.length ? (attendus[0].p - p) / v : Infinity;
    if (repere < dureeVoix(texte) && s - repere - 2 > dureeVoix(texte)) return null;
    dites.add(e.id);
    derniere = e;
    if (reperes && e.repere !== false && s > dureeVoix(texte) + 1) attendus = [...attendus, e].sort((a, b) => a.p - b.p);
    return { element: e, texte };
  }

  /** Les n prochains éléments, pour l'affichage. */
  const aVenir = (p, n) => elements.filter((e) => e.p > (p ?? -1)).slice(0, n);

  return { suivant, aVenir, dites };
}
