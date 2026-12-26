// Deux sources de positions : le GPS du téléphone, et un train simulé pour essayer chez soi.
import { situer } from "./guide.js";

export function suivreGps(recevoir, refuser) {
  let id = null;
  const demarrer = () => {
    if (id != null) navigator.geolocation.clearWatch(id);
    id = navigator.geolocation.watchPosition(
      ({ coords: c, timestamp }) =>
        recevoir({ t: Date.now(), tGps: timestamp, lat: c.latitude, lon: c.longitude, precision: c.accuracy, vitesse: c.speed }),
      (e) => e.code === e.PERMISSION_DENIED && refuser(),
      { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 },
    );
  };
  const revenir = () => document.visibilityState === "visible" && demarrer();
  demarrer();
  document.addEventListener("visibilitychange", revenir); // l'iPhone coupe le GPS quand la page est cachée
  return {
    maintenant: () => Date.now(),
    arreter() {
      navigator.geolocation.clearWatch(id);
      document.removeEventListener("visibilitychange", revenir);
    },
  };
}

/** Train simulé. `vitesse(m)` est en m/s. `prochain(p)` donne le prochain élément : les longs passages vides sont sautés. */
export function simuler(ligne, sens, depart, vitesse, { recevoir, prochain, parle, arrivee }) {
  const enM = (p) => (sens === "aller" ? p : ligne.longueur - p);
  let p = depart;
  let avance = 0; // temps gagné en sautant les passages vides
  const maintenant = () => Date.now() + avance;
  const envoyer = () => {
    const t = maintenant();
    const m = enM(p);
    recevoir({ t, tGps: t, ...situer(ligne.trace, m), precision: 8, vitesse: vitesse(m) });
  };
  let dernier = Date.now();
  envoyer();
  const id = setInterval(() => {
    const t = Date.now();
    p = Math.min(ligne.longueur, p + (vitesse(enM(p)) * (t - dernier)) / 1000);
    dernier = t;
    if (p >= ligne.longueur && !parle()) return arrivee();
    const e = prochain(p);
    const v = vitesse(enM(p));
    const saut = (e ? e.p : ligne.longueur) - 40 * v - p;
    if (saut > 0 && !parle()) {
      p += saut;
      avance += (saut / v) * 1000;
    }
    envoyer();
  }, 1000);
  return { maintenant, arreter: () => clearInterval(id) };
}
