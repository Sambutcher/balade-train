import { GARES } from "./gares.js";
import { creerAnnonceur, distance, fichierTexte, garePlusProche, lignesResume, estFiable, resumer, vitesse } from "./logique.js";
import { ajouterMesure, enregistrerSession, lireMesures, listerSessions, supprimerSession } from "./journal.js";

const $ = (id) => document.getElementById(id);
const OUVERTE_EN_LIGNE = navigator.onLine;
const CLE_EN_COURS = "essai-en-cours";
let session = null; // essai en cours
let annoncer = null;
let precedente = null;
let nombre = 0;
let suiviGps = null;
let verrou = null;
let minuteries = [];
let bilan = null; // { session, fichier }

function montrer(ecran) {
  for (const id of ["accueil", "trajet", "bilan"]) $(id).hidden = id !== ecran;
  scrollTo(0, 0);
}

function etat(id, texte, bon) {
  $(id).textContent = texte;
  $(id).className = bon == null ? "" : bon ? "bon" : "mauvais";
}

function alerter(texte) {
  $("alerte").textContent = texte;
  $("alerte").hidden = !texte;
}

function noter(type, details = {}) {
  if (!session) return;
  const mesure = { s: session.id, t: Date.now(), type, enLigne: navigator.onLine, ...details };
  ajouterMesure(mesure).catch((e) => alerter(`Mesure non enregistrée : ${e?.message ?? e}`));
}

// --- Voix ---

const enonces = new Set(); // garder une référence, sinon certains navigateurs perdent les événements
let numeroVoix = 0;

function voixFrancaises() {
  return speechSynthesis
    .getVoices()
    .filter((v) => /^fr\b/i.test(v.lang.replace("_", "-")))
    .sort((a, b) => note(b) - note(a));
}
function note(v) {
  return (v.localService ? 4 : 0) + (/^fr.FR/i.test(v.lang) ? 2 : 0) + (/Thomas|Audrey|Marie|Aurélie/.test(v.name) ? 1 : 0);
}

function remplirVoix() {
  const voix = voixFrancaises();
  const choix = localStorage.getItem("essai-voix");
  $("voix").replaceChildren(
    ...(voix.length
      ? voix.map((v) => new Option(`${v.name}${v.localService ? "" : " (demande du réseau)"}`, v.voiceURI))
      : [new Option("Voix par défaut du téléphone", "")]),
  );
  if (voix.some((v) => v.voiceURI === choix)) $("voix").value = choix;
  const locale = voix.some((v) => v.localService);
  etat("etat-voix", !voix.length ? "non listée, à écouter" : locale ? "dans le téléphone" : "demande du réseau", locale);
}

function dire(texte, details = {}) {
  if (!("speechSynthesis" in window)) return;
  const id = `${Date.now()}-${++numeroVoix}`;
  const demande = performance.now();
  const e = new SpeechSynthesisUtterance(texte);
  const voix = voixFrancaises().find((v) => v.voiceURI === $("voix").value);
  if (voix) e.voice = voix;
  e.lang = "fr-FR";
  const fini = () => {
    clearTimeout(attente);
    enonces.delete(e);
  };
  // Une voix qui ne démarre pas bloque les suivantes : on vide alors la file.
  const attente = setTimeout(() => {
    noter("voix-muette", { id });
    speechSynthesis.cancel();
    enonces.delete(e);
  }, 15000);
  e.onstart = () => {
    clearTimeout(attente);
    noter("voix-debut", { id, delaiMs: Math.round(performance.now() - demande) });
  };
  e.onend = () => {
    noter("voix-fin", { id });
    fini();
  };
  e.onerror = (err) => {
    noter("voix-erreur", { id, erreur: err.error });
    fini();
  };
  enonces.add(e);
  noter("voix-demande", { id, texte, voix: voix?.name ?? null, locale: voix?.localService ?? null, ...details });
  speechSynthesis.speak(e);
  if (session) {
    $("avis").hidden = false;
    $("avis-texte").textContent = `« ${texte} »`;
    $("avis").dataset.id = id;
  }
}

function donnerAvis(entendu) {
  noter("avis", { id: $("avis").dataset.id, entendu });
  $("avis").hidden = true;
}

// --- Écran ---

async function garderEcran() {
  if (!session || document.visibilityState !== "visible" || (verrou && !verrou.released)) return;
  if (!("wakeLock" in navigator)) {
    etat("m-ecran", "peut s'éteindre", false);
    noter("ecran-refuse", { erreur: "absent" });
    return;
  }
  try {
    const obtenu = await navigator.wakeLock.request("screen");
    if (!session) return obtenu.release();
    verrou = obtenu;
    noter("ecran-garde");
    etat("m-ecran", "gardé allumé", true);
    obtenu.addEventListener("release", () => {
      if (!session) return;
      noter("ecran-perdu", { visible: document.visibilityState === "visible" });
      etat("m-ecran", "peut s'éteindre", false);
    });
  } catch (e) {
    noter("ecran-refuse", { erreur: `${e.name} ${e.message}` });
    etat("m-ecran", "peut s'éteindre", false);
  }
}

// --- GPS ---

function recevoir(pos) {
  if (!session) return;
  nombre++;
  noter("gps", pos);
  const v = vitesse(pos, precedente);
  const { gare, m } = garePlusProche(pos, GARES);
  $("gare-nom").textContent = gare.nom;
  $("gare-distance").textContent = m < 1000 ? `à ${Math.round(m)} m` : `à ${(m / 1000).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} km`;
  $("m-precision").textContent = `${Math.round(pos.precision)} m`;
  $("m-vitesse").textContent = v == null ? "–" : `${Math.round(v * 3.6)} km/h`;
  $("m-nombre").textContent = nombre;
  alerter(
    !estFiable(pos)
      ? "Position encore approximative ou ancienne : les annonces attendent le GPS. Garde cette page affichée, près de la fenêtre."
      : "",
  );
  for (const a of annoncer(pos)) dire(a.texte, { gare: a.gare, m: a.m });
  precedente = pos;
}

function erreurGps(e) {
  noter("gps-erreur", { code: e.code, message: e.message });
  alerter(
    e.code === 1
      ? "Position refusée. Sur iPhone : Réglages, Confidentialité et sécurité, Service de localisation, Sites web Safari, puis « Lorsque l'app est active » et « Position exacte ». Sur Android : autorise la position pour ce site."
      : "Pas encore de position. Approche le téléphone de la fenêtre.",
  );
}

function suivreGps() {
  if (!("geolocation" in navigator)) return alerter("Ce navigateur ne donne pas accès au GPS.");
  const id = navigator.geolocation.watchPosition(
    ({ coords: c, timestamp }) =>
      recevoir({
        t: Date.now(),
        tGps: timestamp,
        lat: c.latitude,
        lon: c.longitude,
        precision: c.accuracy,
        vitesse: c.speed,
        cap: c.heading,
        visible: document.visibilityState === "visible",
      }),
    erreurGps,
    { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 },
  );
  suiviGps = () => navigator.geolocation.clearWatch(id);
}

// Trois passages en gare à 160 km/h, pour essayer sans prendre le train.
function simulerGps() {
  const passages = ["Bernay", "Lisieux", "Caen"].map((nom) => GARES.findIndex((g) => g.nom === nom));
  let passage = 0;
  let reste = 1300;
  const id = setInterval(() => {
    if (passage >= passages.length) return terminer();
    const gare = GARES[passages[passage]];
    const avant = GARES[passages[passage] - 1];
    const k = reste / distance(avant, gare);
    recevoir({
      t: Date.now(),
      lat: gare.lat + (avant.lat - gare.lat) * k,
      lon: gare.lon + (avant.lon - gare.lon) * k,
      precision: 8,
      vitesse: 44,
      cap: null,
      visible: document.visibilityState === "visible",
    });
    reste -= 44;
    if (reste < 300) {
      passage++;
      reste = 1300;
    }
  }, 1000);
  suiviGps = () => clearInterval(id);
}

// --- Déroulement ---

async function lancer({ simule = false, reprise = null } = {}) {
  if (session) return;
  session = reprise ?? { id: Date.now(), simule };
  localStorage.setItem(CLE_EN_COURS, JSON.stringify(session));
  // Sur iPhone, la voix doit être déclenchée par un toucher : ne rien attendre avant.
  try {
    if (navigator.audioSession) navigator.audioSession.type = "playback";
  } catch {}
  noter(reprise ? "reprise" : "debut", { simule: session.simule, ouverteEnLigne: OUVERTE_EN_LIGNE });
  dire(reprise ? "L'essai reprend." : "L'essai commence.");
  montrer("trajet");
  etat("m-ecran", "–");
  $("gare-nom").textContent = "Recherche du GPS…";
  $("gare-distance").textContent = "\u00a0";
  alerter("");
  precedente = null;
  nombre = 0;
  let dites = [];
  await enregistrerSession(session).catch((e) => alerter(`Essai non enregistré : ${e?.message ?? e}`));
  if (reprise) {
    const mesures = await lireMesures(session.id);
    dites = mesures.filter((e) => e.gare).map((e) => e.gare);
    nombre = mesures.filter((e) => e.type === "gps").length;
  }
  annoncer = creerAnnonceur(GARES, dites);
  $("m-nombre").textContent = nombre;
  garderEcran();
  if (session.simule) simulerGps();
  else suivreGps();
  surveiller();
}

function surveiller() {
  let dernier = Date.now();
  const rafraichir = () => {
    const maintenant = Date.now();
    if (maintenant - dernier > 10000) noter("page-gelee", { dureeS: Math.round((maintenant - dernier) / 1000) });
    dernier = maintenant;
    if (precedente) {
      const s = Math.round((maintenant - precedente.t) / 1000);
      etat("m-age", s < 2 ? "à l'instant" : `il y a ${s} s`, s < 15);
    } else etat("m-age", "aucune", false);
    etat("m-reseau", navigator.onLine ? "oui" : "non");
  };
  const batterie = async () => {
    const b = await navigator.getBattery?.().catch(() => null);
    if (b) noter("batterie", { niveau: Math.round(b.level * 100), enCharge: b.charging });
  };
  rafraichir();
  batterie();
  minuteries = [setInterval(rafraichir, 1000), setInterval(batterie, 300000)];
}

async function terminer() {
  if (!session) return;
  noter("fin");
  const finie = session;
  session = null;
  suiviGps?.();
  suiviGps = null;
  minuteries.forEach(clearInterval);
  verrou?.release().catch(() => {});
  verrou = null;
  $("avis").hidden = true;
  localStorage.removeItem(CLE_EN_COURS);
  await ouvrirBilan(finie);
}

async function ouvrirBilan(s) {
  const mesures = await lireMesures(s.id);
  $("bilan-titre").textContent = s.simule ? "Bilan du trajet simulé" : "Bilan de l'essai";
  $("bilan-lignes").replaceChildren(
    ...lignesResume(resumer(mesures)).flatMap(([a, b]) => {
      const dt = document.createElement("dt");
      const dd = document.createElement("dd");
      dt.textContent = a;
      dd.textContent = b;
      return [dt, dd];
    }),
  );
  const nom = `essai-train-${new Date(s.id).toISOString().slice(0, 16).replace(/[:T]/g, "-")}.txt`;
  // Prêt d'avance : le partage doit suivre immédiatement le toucher.
  bilan = { session: s, fichier: new File([fichierTexte(s, mesures, navigator.userAgent)], nom, { type: "text/plain" }) };
  $("envoi-etat").textContent = "";
  montrer("bilan");
}

async function envoyer() {
  const { fichier } = bilan;
  if (navigator.canShare?.({ files: [fichier] })) {
    try {
      await navigator.share({ files: [fichier] });
      $("envoi-etat").textContent = "Fichier transmis.";
      return;
    } catch (e) {
      if (e.name === "AbortError") return;
    }
  }
  const lien = document.createElement("a");
  lien.href = URL.createObjectURL(fichier);
  lien.download = fichier.name;
  lien.click();
  setTimeout(() => URL.revokeObjectURL(lien.href), 60000);
  $("envoi-etat").textContent = "Fichier enregistré dans les téléchargements.";
}

async function accueil() {
  const enCours = lireEnCours();
  $("demarrer").textContent = enCours ? "Reprendre l'essai en cours" : "Démarrer l'essai";
  const sessions = (await listerSessions()).filter((s) => s.id !== enCours?.id).reverse();
  $("bloc-essais").hidden = !sessions.length;
  $("essais").replaceChildren(
    ...sessions.map((s) => {
      const li = document.createElement("li");
      const b = document.createElement("button");
      b.className = "second";
      b.textContent = `${new Date(s.id).toLocaleString("fr-FR", { dateStyle: "medium", timeStyle: "short" })}${s.simule ? ", simulé" : ""}`;
      b.onclick = () => ouvrirBilan(s);
      li.append(b);
      return li;
    }),
  );
  montrer("accueil");
}

function lireEnCours() {
  try {
    return JSON.parse(localStorage.getItem(CLE_EN_COURS));
  } catch {
    return null;
  }
}

async function preparerHorsLigne() {
  if (!("serviceWorker" in navigator)) return etat("etat-cache", "impossible ici", false);
  try {
    await navigator.serviceWorker.register("sw.js");
    await navigator.serviceWorker.ready;
    etat("etat-cache", "oui", true);
  } catch {
    // Sans réseau, l'enregistrement peut échouer alors que la page est déjà gardée.
    const gardee = Boolean(navigator.serviceWorker.controller);
    etat("etat-cache", gardee ? "oui" : "non, recharge la page", gardee);
  }
}

function proposerInstallation() {
  if (matchMedia("(display-mode: standalone)").matches || navigator.standalone) return;
  const iphone = /iPhone|iPad/.test(navigator.userAgent);
  $("installer").textContent = iphone
    ? "D'abord, installe la page : bouton Partager de Safari, puis « Sur l'écran d'accueil ». Ouvre-la ensuite une fois depuis sa nouvelle icône, avec du réseau, car l'iPhone la garde séparément de Safari."
    : "D'abord, installe la page : menu du navigateur, puis « Ajouter à l'écran d'accueil ». Ouvre-la ensuite une fois depuis sa nouvelle icône, avec du réseau.";
  $("installer").hidden = false;
}

document.addEventListener("visibilitychange", () => {
  const visible = document.visibilityState === "visible";
  noter(visible ? "visible" : "cache");
  if (visible && session) {
    speechSynthesis?.resume();
    garderEcran();
  }
});
addEventListener("online", () => noter("reseau-retrouve"));
addEventListener("offline", () => noter("reseau-perdu"));

$("demarrer").onclick = () => lancer({ reprise: lireEnCours() });
$("simuler").onclick = () => lancer({ simule: true });
$("tester-voix").onclick = () => dire("Bonjour. Gare en vue : Lisieux, dans environ vingt secondes.");
$("voix").onchange = () => localStorage.setItem("essai-voix", $("voix").value);
$("parler").onclick = () => dire(`Il est ${new Date().toLocaleTimeString("fr-FR", { hour: "numeric", minute: "2-digit" })}. La voix fonctionne.`);
$("avis-oui").onclick = () => donnerAvis(true);
$("avis-non").onclick = () => donnerAvis(false);
$("terminer").onclick = terminer;
$("envoyer").onclick = envoyer;
$("retour").onclick = accueil;
$("supprimer").onclick = async () => {
  await supprimerSession(bilan.session.id);
  accueil();
};

if ("speechSynthesis" in window) {
  remplirVoix();
  speechSynthesis.addEventListener?.("voiceschanged", remplirVoix);
} else etat("etat-voix", "absente", false);
etat("etat-ecran", "wakeLock" in navigator ? "possible" : "impossible ici", "wakeLock" in navigator);

// Rechargement en plein essai : on le note dans cet essai, avec l'état du réseau.
const interrompu = lireEnCours();
if (interrompu) {
  ajouterMesure({ s: interrompu.id, t: Date.now(), type: "chargement", enLigne: navigator.onLine });
}
navigator.storage?.persist?.();
proposerInstallation();
preparerHorsLigne();
accueil();
