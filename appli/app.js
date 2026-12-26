import { creerAnnonceur, creerSuivi, nomGare, programme, reperer, vitesseHabituelle } from "./guide.js";
import { simuler, suivreGps } from "./position.js";
import * as voix from "./voix.js";

const $ = (id) => document.getElementById(id);
const CLE_CHOIX = "balade-choix";
const CLE_TRAJET = "balade-trajet";
const CLE_ENVOIS = "balade-envois"; // remarques des trajets finis, tant qu'elles ne sont pas transmises
const THEMES = {
  gare: "Gares",
  patrimoine: "Patrimoine",
  industrie: "Usines",
  nature: "Nature",
  histoire: "Histoire",
  ligne: "Tunnels",
  lieu: "Villages et routes",
};
const LIEUX = { G: "à gauche", D: "à droite", 2: "sur la ligne" };
const COTES = { G: "Côté gauche", D: "Côté droit" };

let lignes = [];
let ligne = null; // données de la ligne choisie
let trajet = null; // voyage en cours
let verrou = null;
let choix = { ligne: null, sens: "aller", cote: null, themes: Object.keys(THEMES), reperes: true, ...lire(CLE_CHOIX) };
// Un thème ajouté depuis la dernière visite est activé.
const themesConnus = choix.themesConnus ?? ["gare", "patrimoine", "industrie", "nature", "histoire", "ligne"];
choix.themes = Object.keys(THEMES).filter((t) => choix.themes.includes(t) || !themesConnus.includes(t));
choix.themesConnus = Object.keys(THEMES);

function lire(cle) {
  try {
    return JSON.parse(localStorage.getItem(cle));
  } catch {
    return null;
  }
}
const ecrire = (cle, valeur) => localStorage.setItem(cle, JSON.stringify(valeur));

function montrer(ecran) {
  for (const id of ["accueil", "trajet", "bilan"]) $(id).hidden = id !== ecran;
  scrollTo(0, 0);
}

function element(balise, texte, classe) {
  const e = document.createElement(balise);
  if (texte != null) e.textContent = texte;
  if (classe) e.className = classe;
  return e;
}

async function charger(id) {
  const r = await fetch(`lignes/${id}/ligne.json`);
  if (!r.ok) throw new Error(`Ligne ${id} introuvable`);
  return r.json();
}

// --- Accueil ---

function noterChoix(changement) {
  choix = { ...choix, ...changement };
  ecrire(CLE_CHOIX, choix);
  $("partir").disabled = $("essayer").disabled = !ligne || !choix.cote;
  $("partir").textContent = choix.cote ? "Partir" : "Choisis ta fenêtre pour partir";
}

const extremites = (l, sens) => (sens === "aller" ? [l.depart, l.arrivee] : [l.arrivee, l.depart]);

async function choisirLigne(id) {
  ligne = null;
  noterChoix({ ligne: id });
  const chargee = await charger(id);
  if (choix.ligne !== id) return; // une autre ligne a été choisie entre-temps
  ligne = chargee;
  $("sens").replaceChildren(
    ...["aller", "retour"].map((sens) => {
      const label = element("label");
      const radio = element("input");
      Object.assign(radio, { type: "radio", name: "sens", value: sens, checked: choix.sens === sens });
      radio.onchange = () => {
        noterChoix({ sens });
        listerGares();
      };
      const [de, a] = extremites(ligne, sens);
      label.append(radio, element("span", `${de} → ${a}`));
      return label;
    }),
  );
  listerGares();
  noterChoix({});
}

function listerGares() {
  const gares = programme(ligne, choix.sens, "G", ["gare"]).slice(0, -1);
  $("gare-depart").replaceChildren(...gares.map((g) => new Option(g.nom, g.p)));
}

function listerThemes() {
  $("themes").replaceChildren(
    ...Object.entries(THEMES).map(([id, nom]) => {
      const label = element("label");
      const c = element("input");
      Object.assign(c, { type: "checkbox", checked: choix.themes.includes(id) });
      c.onchange = () => noterChoix({ themes: Object.keys(THEMES).filter((t) => (t === id ? c.checked : choix.themes.includes(t))) });
      label.append(c, element("span", nom));
      return label;
    }),
  );
}

function listerVoix() {
  const liste = voix.voixFrancaises();
  $("voix").replaceChildren(
    ...(liste.length
      ? liste.map((v) => new Option(`${v.name}${v.localService ? "" : " (demande du réseau)"}`, v.voiceURI))
      : [new Option("Voix du téléphone", "")]),
  );
  $("voix").value = voix.voixChoisie()?.voiceURI ?? "";
}

function accueil() {
  const sauve = lire(CLE_TRAJET);
  const connue = sauve && lignes.find((l) => l.id === sauve.ligne);
  $("reprendre").hidden = !connue;
  if (connue) $("reprendre").textContent = `Reprendre ${extremites(connue, sauve.sens).join(" → ")}`;
  envois = lire(CLE_ENVOIS) ?? [];
  $("envoyer-accueil").hidden = !envois.length;
  $("envoi-accueil").textContent = "";
  montrer("accueil");
}

// --- Trajet ---

function demarrer({ reprise = null, simulation = null } = {}) {
  const { sens, cote } = reprise ?? choix;
  // Sur iPhone, la voix doit être déclenchée par un toucher : ne rien attendre avant.
  try {
    if (navigator.audioSession) navigator.audioSession.type = "playback";
  } catch {}
  voix.dire(reprise ? "Le trajet reprend." : "Bon voyage !");
  trajet = { ligne: ligne.id, sens, cote, simule: Boolean(simulation), debut: reprise?.debut ?? Date.now(), journal: reprise?.journal ?? [] };
  trajet.observations = (reprise?.observations ?? []).filter((o) => o.texte);
  fermerObservation();
  preparer();
  const recevoir = (pos) => trajet?.suivi.recevoir(pos);
  if (simulation) {
    const unique = lignes.find((l) => l.id === ligne.id).vitesse;
    const vitesse = (m) => vitesseHabituelle(ligne, m, unique);
    const depart = Math.max(0, simulation.depart - 30 * vitesse(sens === "aller" ? simulation.depart : ligne.longueur - simulation.depart)); // pour entendre aussi la gare choisie
    trajet.source = simuler(ligne, sens, depart, vitesse, {
      recevoir,
      parle: voix.parle,
      prochain: (p) => trajet.annonceur.aVenir(p, 1)[0],
      arrivee: terminer,
    });
  } else if ("geolocation" in navigator) {
    trajet.source = suivreGps(recevoir, () => {
      trajet.refuse = true;
    });
  } else {
    trajet.refuse = true;
    trajet.source = { maintenant: () => Date.now(), arreter() {} };
  }
  $("trajet-nom").textContent = "";
  $("annonce-lieu").textContent = simulation ? "Trajet simulé" : "Prêt";
  $("annonce-nom").textContent = "En attente de la première annonce";
  $("annonce-texte").textContent = "";
  $("avis").hidden = true;
  $("repeter").disabled = true;
  montrer("trajet");
  garderEcran();
  trajet.minuterie = setInterval(avancer, 1000);
  avancer();
}

/** (Re)crée le suivi et le programme après un changement de sens ou de côté. */
function preparer({ garderSuivi = false } = {}) {
  const dites = new Set(trajet.journal.map((a) => a.id));
  trajet.annonceur = creerAnnonceur(programme(ligne, trajet.sens, trajet.cote, choix.themes), dites, { reperes: choix.reperes });
  if (!garderSuivi) trajet.suivi = creerSuivi(ligne, trajet.sens);
  trajet.affiche = null;
  sauver();
}

function sauver() {
  if (trajet.simule) return;
  const { ligne: id, sens, cote, debut, journal, observations } = trajet;
  ecrire(CLE_TRAJET, { ligne: id, sens, cote, debut, journal, observations });
}

function avancer() {
  const ou = trajet.suivi.estimer(trajet.source.maintenant());
  // Pendant une observation, le guide se tait : le micro du clavier entendrait la voix.
  if (!trajet.observation && !voix.parle()) {
    const annonce = trajet.annonceur.suivant(ou);
    if (annonce) (annonce.repere ? signalerPassage : annoncer)(annonce);
  }
  afficher(ou);
}

/** « Maintenant » : l'élément annoncé est à la hauteur du train. */
function signalerPassage({ element: e, texte }) {
  voix.dire(texte);
  const annonce = trajet.journal.find((a) => a.id === e.id);
  if (annonce) annonce.passage = Date.now();
  sauver();
  if (annonce && annonce === trajet.journal.at(-1)) $("annonce-lieu").textContent = `Maintenant, ${LIEUX[e.cote]}`;
}

function annoncer({ element: e, texte }) {
  voix.dire(texte);
  trajet.journal.push({ id: e.id, nom: e.nom, cote: e.cote, t: Date.now(), texte });
  sauver();
  $("annonce").dataset.cote = e.cote;
  $("annonce-lieu").textContent = { G: "À gauche", D: "À droite", 2: "Des deux côtés" }[e.cote];
  if (e.type === "gare" || e.type === "ligne" || e.repere === false) $("annonce-lieu").textContent = "Sur la ligne";
  $("annonce-nom").textContent = e.type === "gare" ? nomGare(e.nom) : e.nom;
  const detail = e.type === "gare" ? e.texte : `${e.texte[0].toUpperCase()}${e.texte.slice(1)}`;
  $("annonce-texte").textContent = detail;
  $("avis").hidden = false;
  for (const b of $("avis").children) b.setAttribute("aria-pressed", "false");
  $("repeter").disabled = false;
}

// --- Observations du voyageur ---

/** L'endroit est celui du toucher : le train avance pendant que l'on écrit. */
function observer() {
  const lieu = reperer(ligne, trajet.sens, trajet.cote, trajet.suivi.estimer(trajet.source.maintenant()));
  voix.taire();
  trajet.observation = { t: Date.now(), ...lieu, vers: trajet.cote, texte: "" };
  // Gardée dès maintenant : le texte déjà écrit survit à une fermeture de l'appli.
  trajet.observations.push(trajet.observation);
  $("observer").hidden = true;
  $("observation").hidden = false;
  $("observation-suite").textContent = "";
  $("observation-noter").disabled = true;
  $("observation-lieu").textContent = `${lieu.m == null ? "Le GPS n'est pas calé : seule l'heure est notée." : "L'endroit est noté."} Prends ton temps, ou dicte avec le micro du clavier. Les annonces attendent.`;
  $("observation-texte").focus(); // dans le toucher, sinon l'iPhone n'ouvre pas le clavier
}

function fermerObservation() {
  trajet.observation = null;
  $("observation-texte").value = "";
  $("observation-texte").blur();
  $("observation").hidden = true;
  $("observer").hidden = false;
  $("observation-suite").textContent = "";
  sauver();
}

function noterObservation() {
  const { texte } = trajet.observation;
  if (!texte) return;
  fermerObservation();
  voix.reveiller();
  $("observation-suite").textContent = `Noté : ${texte}`;
}

function annulerObservation() {
  trajet.observations = trajet.observations.filter((o) => o !== trajet.observation);
  fermerObservation();
  voix.reveiller();
}

const MESSAGES = {
  attente: "",
  imprecis: "Le GPS se cale. Reste près de la fenêtre et garde l'appli affichée.",
  ailleurs: "Ta position est loin de cette ligne. Vérifie le trajet choisi, ou attends que le train la rejoigne.",
  perdu: "Le GPS ne répond plus. Rapproche le téléphone de la fenêtre.",
  refuse:
    "La position est refusée. Sur iPhone : Réglages, Confidentialité et sécurité, Service de localisation, Sites web Safari, puis « Lorsque l'app est active » et « Position exacte ». Sur Android : autorise la position pour ce site.",
};

function distance(m) {
  if (m < 950) return `${Math.max(0, Math.round(m / 50) * 50)} m`;
  return `${(m / 1000).toLocaleString("fr-FR", { maximumFractionDigits: m < 9950 ? 1 : 0 })} km`;
}

function afficher({ etat, p, v, tunnel }) {
  const e = trajet.refuse && etat === "attente" ? "refuse" : etat;
  $("gps").textContent = { ok: tunnel ? "Tunnel" : `${Math.round(Math.abs(v) * 3.6)} km/h`, refuse: "Position refusée", perdu: "GPS perdu", ailleurs: "Loin de la ligne" }[e] ?? "Recherche du GPS…";
  $("gps").className = e === "ok" ? "bon" : "";
  $("trajet-nom").textContent = `${extremites(ligne, trajet.sens).join(" → ")}, ${COTES[trajet.cote].toLowerCase()}`;
  const contresens = trajet.suivi.contresens();
  const message = contresens ? "Le train roule dans l'autre sens que celui choisi." : MESSAGES[e] ?? "";
  if ($("alerte").textContent !== message) $("alerte").textContent = message;
  $("alerte").hidden = !message;
  $("inverser").hidden = !contresens;

  const suivants = trajet.annonceur.aVenir(p, 5);
  const cle = suivants.map((s) => s.id).join();
  if (trajet.affiche !== cle) {
    trajet.affiche = cle;
    $("voie").replaceChildren(
      ...suivants.map((s) => {
        const li = element("li");
        li.dataset.cote = s.cote;
        li.dataset.type = s.type;
        const lieu = { G: "à gauche", D: "à droite", 2: "" }[s.cote];
        li.append(element("span", s.nom, "nom"), element("span", "", "distance"), element("span", lieu, "sr"));
        return li;
      }),
    );
  }
  suivants.forEach((s, i) => {
    $("voie").children[i].querySelector(".distance").textContent = p == null ? "" : distance(s.p - p);
  });
}

async function garderEcran() {
  if (!trajet || document.visibilityState !== "visible" || (verrou && !verrou.released)) return;
  try {
    const obtenu = await navigator.wakeLock.request("screen");
    if (trajet) verrou = obtenu;
    else obtenu.release();
  } catch {
    // Trop ancien ou refusé (économie d'énergie) : l'écran s'éteindra selon les réglages du téléphone.
  }
}

function terminer() {
  if (!trajet) return;
  clearInterval(trajet.minuterie);
  trajet.source.arreter();
  voix.taire();
  verrou?.release().catch(() => {});
  verrou = null;
  const fini = trajet;
  trajet = null;
  if (!fini.simule) localStorage.removeItem(CLE_TRAJET);
  bilan(fini);
}

// --- Bilan ---

let envois = lire(CLE_ENVOIS) ?? []; // { nom, texte, simule }
let version = "inconnue";

/** Le texte à transmettre : la ligne, le sens, le côté et la version suffisent à le comprendre. */
function rapport({ ligne: id, sens, cote, debut, simule, journal, observations = [] }) {
  const vues = observations.filter((o) => o.texte);
  const texte = [
    `Balade en train : ${extremites(lignes.find((l) => l.id === id), sens).join(" → ")}, ${COTES[cote].toLowerCase()}${simule ? " (TRAJET SIMULÉ)" : ""}`,
    `Ligne ${id}, sens ${sens}, version ${version}`,
    `Début : ${new Date(debut).toLocaleString("fr-FR")}`,
    "",
    ...journal.map((a) => `${new Date(a.t).toLocaleTimeString("fr-FR")}  [${a.avis ?? "sans avis"}]  ${a.id} : ${a.texte}${a.passage ? ` (« maintenant » à ${new Date(a.passage).toLocaleTimeString("fr-FR")})` : ""}`),
    "",
    ...(vues.length ? ["Observations (l'endroit est celui du train au moment du toucher) :", ...vues.map(ligneObservation), ""] : []),
  ].join("\n");
  const jour = new Date(debut).toISOString().slice(0, 19).replace(/[:T]/g, "-");
  return { nom: `balade-${id}-${jour}.txt`, texte, simule: Boolean(simule) };
}

/** Met les remarques d'un trajet dans la file d'envoi. Un essai simulé n'y reste pas. */
function garder(fini) {
  envois = lire(CLE_ENVOIS) ?? []; // sans ce qui est déjà transmis
  if (fini.journal.length || fini.observations?.some((o) => o.texte)) envois.push(rapport(fini));
  ecrire(CLE_ENVOIS, envois.filter((e) => !e.simule));
}

function ligneObservation({ t, texte, vers, cote, m, lat, lon, kmh }) {
  const lieu = m == null ? "endroit inconnu" : `m ${m}, voie ${lat}, ${lon}, ${kmh} km/h`;
  return `${new Date(t).toLocaleTimeString("fr-FR")}  [observation]  ${LIEUX[vers]} (côté ${cote} de la ligne), ${lieu} : ${texte}`;
}

function bilan(fini) {
  const { simule, journal, observations } = fini;
  const vues = observations.filter((o) => o.texte);
  const n = journal.length;
  $("bilan-texte").textContent = n ? `${n} annonce${n > 1 ? "s" : ""} pendant ce trajet${simule ? " simulé" : ""}.` : "Aucune annonce pendant ce trajet.";
  garder(fini);
  const signales = journal.filter((a) => a.avis && a.avis !== "vu");
  $("bilan-liste").replaceChildren(
    ...signales.map((a) => element("li", `${a.nom} : ${a.avis}`)),
    ...vues.map((o) => element("li", `Tu as vu : ${o.texte}`)),
  );
  $("envoyer").hidden = $("envoi").hidden = !n && !vues.length;
  $("envoi").textContent = ENVOI;
  montrer("bilan");
}

const ENVOI = $("envoi").textContent;

async function envoyer() {
  // Rien d'asynchrone avant le partage : il doit suivre immédiatement le toucher.
  const fichiers = envois.map((e) => new File([e.texte], e.nom, { type: "text/plain" }));
  const transmis = (message) => {
    ecrire(CLE_ENVOIS, []);
    $("envoi").textContent = $("envoi-accueil").textContent = message;
  };
  if (navigator.canShare?.({ files: fichiers })) {
    try {
      await navigator.share({ files: fichiers });
      transmis("Fichier transmis. Merci !");
      return;
    } catch (e) {
      if (e.name === "AbortError") return;
    }
  }
  for (const fichier of fichiers) {
    const lien = element("a");
    lien.href = URL.createObjectURL(fichier);
    lien.download = fichier.name;
    lien.click();
    setTimeout(() => URL.revokeObjectURL(lien.href), 60000);
  }
  transmis("Fichier enregistré dans les téléchargements : joins-le à un message pour la personne qui t'a donné l'appli.");
}

// --- Installation ---

async function preparerHorsLigne() {
  const dire = (texte) => ($("pret").textContent = texte);
  if (!("serviceWorker" in navigator)) return dire("Ce navigateur ne permet pas le mode sans réseau.");
  try {
    await navigator.serviceWorker.register("sw.js");
    await navigator.serviceWorker.ready;
    dire("Prête à fonctionner sans réseau.");
  } catch {
    // Sans réseau, l'enregistrement peut échouer alors que l'appli est déjà gardée.
    dire(navigator.serviceWorker.controller ? "Prête à fonctionner sans réseau." : "Pas encore utilisable sans réseau : rouvre l'appli avec du réseau.");
  }
}

function proposerInstallation() {
  if (matchMedia("(display-mode: standalone)").matches || navigator.standalone) return;
  $("installer").textContent = /iPhone|iPad/.test(navigator.userAgent)
    ? "Pour l'installer : bouton Partager de Safari, puis « Sur l'écran d'accueil ». Ouvre-la ensuite une fois depuis son icône, avec du réseau."
    : "Pour l'installer : menu du navigateur, puis « Ajouter à l'écran d'accueil ». Ouvre-la ensuite une fois depuis son icône, avec du réseau.";
  $("installer").hidden = false;
}

// --- Commandes ---

$("ligne").onchange = () => choisirLigne($("ligne").value);
for (const radio of document.getElementsByName("cote")) {
  radio.checked = radio.value === choix.cote;
  radio.onchange = () => noterChoix({ cote: radio.value });
}
$("partir").onclick = () => {
  // Un trajet quitté sans « Terminer » garde ses remarques.
  const oublie = lire(CLE_TRAJET);
  if (oublie && lignes.some((l) => l.id === oublie.ligne)) garder(oublie);
  localStorage.removeItem(CLE_TRAJET);
  demarrer();
};
$("reprendre").onclick = () => {
  const reprise = lire(CLE_TRAJET);
  if (ligne?.id === reprise.ligne) return demarrer({ reprise });
  $("ligne").value = reprise.ligne;
  choisirLigne(reprise.ligne).then(() => demarrer({ reprise }));
};
$("essayer").onclick = () => demarrer({ simulation: { depart: Number($("gare-depart").value) } });
$("ecouter").onclick = () => voix.dire("À droite, dans 20 secondes : la maison d'Émile Zola.");
$("voix").onchange = () => voix.choisirVoix($("voix").value);
$("repeter").onclick = () => {
  voix.taire();
  voix.dire(trajet.journal.at(-1).texte.replace(/, (dans [^:.,]+|maintenant)(?=[ .])/i, "").replace(/^Dans [^:]+: (.)/, (_, c) => c.toUpperCase()));
};
$("changer").onclick = () => {
  trajet.cote = trajet.cote === "G" ? "D" : "G";
  preparer({ garderSuivi: true });
  avancer();
};
$("inverser").onclick = () => {
  trajet.sens = trajet.sens === "aller" ? "retour" : "aller";
  preparer();
  avancer();
};
$("terminer").onclick = terminer;
$("avis").onclick = ({ target }) => {
  if (!target.dataset.avis) return;
  trajet.journal.at(-1).avis = target.dataset.avis;
  for (const b of $("avis").children) b.setAttribute("aria-pressed", String(b === target));
  sauver();
};
$("observer").onclick = observer;
$("observation-texte").oninput = ({ target }) => {
  trajet.observation.texte = target.value.replace(/\s+/g, " ").trim();
  $("observation-noter").disabled = !trajet.observation.texte;
  sauver();
};
$("observation-texte").onkeydown = (e) => {
  if (e.key !== "Enter" || e.isComposing) return;
  e.preventDefault();
  noterObservation();
};
$("observation").onsubmit = (e) => {
  e.preventDefault();
  noterObservation();
};
$("observation-annuler").onclick = annulerObservation;
$("envoyer").onclick = $("envoyer-accueil").onclick = envoyer;
$("retour").onclick = accueil;
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible" || !trajet) return;
  voix.reveiller();
  garderEcran();
});

proposerInstallation();
preparerHorsLigne();
listerThemes();
listerVoix();
$("reperes").checked = choix.reperes;
$("reperes").onchange = () => noterChoix({ reperes: $("reperes").checked });
voix.quandVoixChangent(listerVoix);
navigator.storage?.persist?.();

// Pendant une mise à jour, l'ancienne version, encore affichée, est la première.
version = (await globalThis.caches?.keys())?.find((c) => c.startsWith("balade-"))?.slice(7) ?? version;
lignes = await (await fetch("lignes/index.json")).json();
$("ligne").replaceChildren(...lignes.map((l) => new Option(l.nom, l.id)));
$("ligne").hidden = lignes.length < 2;
const premiere = lignes.find((l) => l.id === choix.ligne) ?? lignes[0];
$("ligne").value = premiere.id;
await choisirLigne(premiere.id);
accueil();
