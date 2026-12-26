// Garde la page dans le téléphone pour qu'elle s'ouvre sans réseau.
// Changer VERSION à chaque modification d'un fichier de ce dossier.
const VERSION = "essai-3";
const FICHIERS = [
  "./",
  "index.html",
  "style.css",
  "app.js",
  "logique.js",
  "journal.js",
  "gares.js",
  "manifest.webmanifest",
  "icone-192.png",
  "icone-512.png",
];

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches
      .open(VERSION)
      .then((c) => c.addAll(FICHIERS.map((f) => new Request(f, { cache: "reload" }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((noms) => Promise.all(noms.filter((n) => n.startsWith("essai-") && n !== VERSION).map((n) => caches.delete(n))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET") return;
  e.respondWith(
    caches
      .open(VERSION)
      .then((c) => c.match(e.request, { ignoreSearch: true }))
      .then((r) => r ?? fetch(e.request)),
  );
});
