// Garde l'appli et les lignes dans le téléphone, pour qu'elle s'ouvre sans réseau.
// VERSION doit changer avec chaque fichier listé : lancer « node outils/version.mjs ».
const VERSION = "balade-eaa3f2507c";
const FICHIERS = [
  "./",
  "index.html",
  "manifest.webmanifest",
  "appli/style.css",
  "appli/app.js",
  "appli/guide.js",
  "appli/position.js",
  "appli/voix.js",
  "appli/icone-192.png",
  "appli/icone-512.png",
  "lignes/index.json",
  "lignes/paris-cherbourg/ligne.json",
  "lignes/nantes-paris/ligne.json",
  "lignes/paris-lyon/ligne.json",
  "lignes/lyon-grenoble/ligne.json",
  "lignes/saint-malo-paris/ligne.json",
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
      .then((noms) => Promise.all(noms.filter((n) => n.startsWith("balade-") && n !== VERSION).map((n) => caches.delete(n))))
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
