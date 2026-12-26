# Balade audio en train

Décrire à voix haute le paysage vu par la fenêtre du train, sans réseau, à partir du GPS du téléphone.

Pour l'instant, le dépôt contient une page d'essai (`essai/`) qui mesure, dans un vrai train, ce qu'une
appli web permet : GPS, voix hors ligne, écran gardé allumé, ouverture sans réseau.

- Lancer en local : `npx http-server .` puis ouvrir `http://localhost:8080/essai/`
- Tests : `node --test tests/*.test.mjs`
- Après toute modification dans `essai/`, changer `VERSION` dans `essai/sw.js`, sinon les téléphones gardent l'ancienne page.

Positions des gares : [trainline-eu/stations](https://github.com/trainline-eu/stations), licence ODbL.
