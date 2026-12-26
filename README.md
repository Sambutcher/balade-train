# Balade audio en train

Une appli web qui annonce à voix haute ce que l'on voit par la fenêtre du train : gares, patrimoine, usines, nature.
Elle suit le train avec le GPS du téléphone, n'annonce que ce qui est du côté du voyageur, et marche sans réseau.

Lignes : Paris – Cherbourg, Nantes – Paris, Paris – Lyon, Lyon – Grenoble et Saint-Malo – Paris.

## Fichiers

- `index.html`, `appli/` : l'appli. `guide.js` contient les calculs (suivi du train, choix des annonces), sans accès au téléphone.
- `lignes/<ligne>/contenu.json` : gares, textes et coordonnées, rédigés à la main avec leur source.
- `lignes/<ligne>/complements.json` : annonces simples (villages, rivières, routes) écrites par `outils/completer_ligne.py` pour
  viser une annonce par minute de chaque côté. Il signale les silences qu'il ne sait pas combler. Relancer ce script après avoir modifié `contenu.json`.
- `lignes/<ligne>/ligne.json` : fichier produit par `outils/preparer_ligne.py`, à ne pas modifier à la main.
- `sw.js` : liste des fichiers gardés dans le téléphone.
- `essai/` : ancienne page d'essai du GPS, de la voix et de l'écran.

## Commandes

- Lancer en local : `npx http-server .` puis ouvrir `http://localhost:8080/`
- Tests : `node --test tests/*.test.mjs`
- Après toute modification de l'appli ou d'une ligne : `node outils/version.mjs`, sinon les téléphones gardent l'ancienne version (un test le vérifie).

## Corriger ou ajouter une annonce

1. Modifier `contenu.json`. Le côté et le moment sont calculés à partir des coordonnées. `"cote": "2"` désigne ce qui se
   traverse (rivière, tunnel, région) et s'annonce des deux côtés.
   `"etendu": true` désigne une région que l'on traverse : l'appli dit « Vous traversez… », sans délai ni « maintenant ».
   `"vue": [lat, lon]` indique, pour un élément lointain, l'endroit de la voie d'où l'annoncer.
   `"vitesses": [[0, 120], [87000, 290]]` (mètres depuis le départ, km/h) sert aux lignes dont une partie est à grande vitesse.
2. Lancer `python outils/completer_ligne.py paris-cherbourg`, puis `python outils/preparer_ligne.py paris-cherbourg` (dépendances en tête du script). Il signale ce que le relief cache
   et ce qui est trop petit à cette distance. Un élément lointain doit dire quoi chercher (forme, position).
   Les arbres et les bâtiments ne sont pas pris en compte : seuls les essais en train les révèlent.
3. Lancer `node outils/version.mjs`, puis les tests.

Les observations du bouton « Je vois quelque chose » arrivent dans le fichier de fin de trajet. L'endroit est celui du train
au moment du toucher, pas celui de l'élément : `m` et le côté (`G` ou `D`) suivent le sens où la ligne est décrite, comme dans
`ligne.json`. Retrouver l'élément sur une carte, de ce côté de la voie, donne ses coordonnées pour `contenu.json`.

Pour une nouvelle ligne : créer son `contenu.json`, l'ajouter à `lignes/index.json` et à la liste de `sw.js`.

## Données

- Voies : © contributeurs d'OpenStreetMap, par Overture Maps, licence ODbL.
- Gares : [trainline-eu/stations](https://github.com/trainline-eu/stations), licence ODbL.
- Relief : [AWS Terrain Tiles](https://registry.opendata.aws/terrain-tiles/).
