// Chaque mesure est écrite aussitôt dans le téléphone (IndexedDB) :
// si la page est fermée ou tuée pendant le trajet, rien n'est perdu.

let base;
function ouvrir() {
  base ??= new Promise((ok, ko) => {
    const r = indexedDB.open("balade-essai", 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore("sessions", { keyPath: "id" });
      r.result.createObjectStore("mesures", { autoIncrement: true }).createIndex("s", "s");
    };
    r.onsuccess = () => ok(r.result);
    r.onerror = () => ko(r.error);
  });
  return base;
}

async function operation(magasin, mode, faire) {
  const db = await ouvrir();
  return new Promise((ok, ko) => {
    const tx = db.transaction(magasin, mode);
    const requete = faire(tx.objectStore(magasin));
    tx.oncomplete = () => ok(requete?.result);
    tx.onerror = tx.onabort = () => ko(tx.error);
  });
}

export const enregistrerSession = (s) => operation("sessions", "readwrite", (o) => o.put(s));
export const listerSessions = () => operation("sessions", "readonly", (o) => o.getAll());
export const ajouterMesure = (m) => operation("mesures", "readwrite", (o) => o.add(m));
export const lireMesures = (id) => operation("mesures", "readonly", (o) => o.index("s").getAll(id));

export async function supprimerSession(id) {
  await operation("mesures", "readwrite", (o) => {
    o.index("s").openKeyCursor(IDBKeyRange.only(id)).onsuccess = (e) => {
      const c = e.target.result;
      if (c) {
        o.delete(c.primaryKey);
        c.continue();
      }
    };
  });
  await operation("sessions", "readwrite", (o) => o.delete(id));
}
