// Voix du téléphone. Une seule phrase à la fois : la suivante est choisie quand la voix est libre.

const enCours = new Set(); // garder une référence, sinon certains navigateurs perdent les événements
const CLE = "balade-voix";

export const disponible = "speechSynthesis" in globalThis;

function note(v) {
  return (v.localService ? 4 : 0) + (/^fr.FR/i.test(v.lang) ? 2 : 0) + (/Thomas|Audrey|Marie|Aurélie/.test(v.name) ? 1 : 0);
}

export function voixFrancaises() {
  if (!disponible) return [];
  return speechSynthesis
    .getVoices()
    .filter((v) => /^fr\b/i.test(v.lang.replace("_", "-")))
    .sort((a, b) => note(b) - note(a));
}

export function voixChoisie() {
  const voix = voixFrancaises();
  return voix.find((v) => v.voiceURI === localStorage.getItem(CLE)) ?? voix[0] ?? null;
}

export const choisirVoix = (uri) => localStorage.setItem(CLE, uri);
export const quandVoixChangent = (f) => disponible && speechSynthesis.addEventListener?.("voiceschanged", f);
export const parle = () => enCours.size > 0;
export const reveiller = () => disponible && speechSynthesis.resume();

export function taire() {
  enCours.clear();
  if (disponible) speechSynthesis.cancel();
}

export function dire(texte) {
  if (!disponible) return;
  const e = new SpeechSynthesisUtterance(texte);
  const voix = voixChoisie();
  if (voix) e.voice = voix;
  e.lang = "fr-FR";
  let attente;
  const fini = () => {
    clearTimeout(attente);
    enCours.delete(e);
  };
  const surveiller = (ms) => {
    clearTimeout(attente);
    attente = setTimeout(() => {
      if (!enCours.has(e)) return;
      fini();
      speechSynthesis.cancel(); // une voix bloquée retiendrait toutes les suivantes
    }, ms);
  };
  e.onstart = () => surveiller(40000);
  e.onend = e.onerror = fini;
  enCours.add(e);
  surveiller(8000);
  speechSynthesis.speak(e);
}
