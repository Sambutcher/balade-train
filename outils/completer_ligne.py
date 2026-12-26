"""Comble les silences d'une ligne : écrit lignes/<ligne>/complements.json, que preparer_ligne.py reprend.

Usage : python outils/completer_ligne.py paris-cherbourg, puis python outils/preparer_ligne.py paris-cherbourg

Vise une annonce toutes les 50 s, de chaque côté, avec ce qu'OpenStreetMap nomme au bord de la voie : rivières
franchies, églises, châteaux, étangs, villages, routes croisées. Une commune ou sa limite ne se voit pas du train : on ne l'annonce pas. Tout est recalculé à chaque fois.
"""

import json
import re
import unicodedata

import numpy as np
import pyarrow.dataset as ds
import pyarrow.parquet as pq
import shapely
import shapely.ops
from shapely.geometry import Point

import preparer_ligne as base

PAS_S = 50
PETIT = 0.02  # hauteur / distance : en dessous, un élément est introuvable depuis le train
SOURCE = "https://www.openstreetmap.org/copyright"
ARTICLES = {
    "château": "le", "manoir": "le", "moulin": "le", "prieuré": "le", "lac": "le", "bois": "le", "canal": "le",
    "ruisseau": "le", "marais": "le", "fort": "le", "étang": "l'", "abbaye": "l'", "forêt": "la", "rivière": "la",
    "chapelle": "la", "église": "l'", "cathédrale": "la", "basilique": "la", "collégiale": "la", "ferme": "la",
}


def telecharger(theme, genre, colonnes, filtre=None, ligne=None, sans_nom=False):
    fichier = base.CACHE / f"{genre}{'-sans-nom' if sans_nom else ''}-{base.contenu['id']}-{base.VERSION_OVERTURE}.parquet"
    if not fichier.exists():
        ouest, sud, est, nord = base.contenu["emprise"]
        f = ds.field
        zones = [(ouest, sud, est, nord)]
        if ligne is not None:  # données trop lourdes pour toute l'emprise : des rectangles le long de la voie
            bouts = [shapely.ops.substring(ligne, m, m + 10000) for m in range(0, int(ligne.length), 10000)]
            zones = [(*base.en_degres(*b.bounds[:2]), *base.en_degres(*b.bounds[2:])) for b in bouts]
        dans = None
        for o, s, e, n in zones:
            zone = (f("bbox", "xmin") < e) & (f("bbox", "xmax") > o) & (f("bbox", "ymin") < n) & (f("bbox", "ymax") > s)
            dans = zone if dans is None else dans | zone
        chemin = f"overturemaps-us-west-2/release/{base.VERSION_OVERTURE}/theme={theme}/type={genre}/"
        source = ds.dataset(chemin, filesystem=base.stockage(), format="parquet")
        pq.write_table(source.to_table(filter=dans if filtre is None else dans & filtre, columns=colonnes), fichier)
    return [x for x in pq.read_table(fichier).to_pylist() if sans_nom or genre == "segment" or (x["names"] or {}).get("primary")]


def geometrie(x):
    return shapely.transform(shapely.from_wkb(x["geometry"]), lambda a: np.column_stack(base.en_metres(a[:, 0], a[:, 1])))


def avec_article(nom):
    """« Étang de la Noë » devient « l'étang de la Noë », « La Vire » devient « la Vire » ; None si l'on ne sait pas."""
    mot, _, reste = nom.partition(" ")
    if mot in ("Le", "La", "Les") or nom.startswith("L'"):
        return nom[0].lower() + nom[1:]
    article = ARTICLES.get(mot.lower())
    if not article or not reste:
        return None
    return f"{article}{'' if article.endswith(chr(39)) else ' '}{mot.lower()} {reste}"


def de(nom):
    if nom.startswith("Le "):
        return f"du {nom[3:]}"
    if nom.startswith("Les "):
        return f"des {nom[4:]}"
    if nom.startswith("La ") or nom.startswith("L'"):
        return f"de l{nom[1:]}"
    return f"d'{nom}" if re.match("[AEÉÈIOUYŒ]", nom) else f"de {nom}"


def cle(texte):
    return re.sub(r"[^a-z0-9]+", "-", unicodedata.normalize("NFD", texte.lower()).encode("ascii", "ignore").decode()).strip("-")


def reperes_anonymes(ligne, abords, commune, a_cote, ajouter):
    """Ce qui se remarque sans porter de nom : château d'eau, éoliennes, étang, verger, ligne à haute tension…"""
    f, eoliennes = ds.field, []

    def ou(point):
        nom = commune(point)
        return f", à {nom}".replace(", à Le ", ", au ").replace(", à Les ", ", aux ") if nom else ""

    classes = ["water_tower", "silo", "generator", "communication_tower", "plant", "power_line", "storage_tank"]
    for x in telecharger("base", "infrastructure", ["names", "class", "height", "source_tags", "geometry"],
                         f("class").isin(classes), ligne, sans_nom=True):
        g, etiquettes, genre = geometrie(x), dict(x["source_tags"] or []), x["class"]
        if genre == "power_line":
            if g.geom_type == "LineString" and g.crosses(ligne):
                point = ligne.intersection(g).representative_point()
                ajouter(ligne.project(point), "2", 1.8, "lieu", "Ligne à haute tension", "vous passez sous une ligne à haute tension.", point)
            continue
        point = g.centroid
        source = etiquettes.get("generator:source") or etiquettes.get("plant:source")
        if genre == "generator" and source == "wind":
            if point.distance(ligne) < 3000:
                eoliennes.append((point, x["height"] or 100))
        elif not abords.contains(point):
            continue
        elif genre == "water_tower":
            haut = x["height"] or 25
            a_cote(point, 4, "lieu", f"Château d'eau{ou(point)}", f"un château d'eau{ou(point)}.", haut, haut / PETIT)
        elif genre == "silo":
            haut = x["height"] or 8
            a_cote(point, 3, "lieu", "Silo", "un silo.", haut, min(800, haut / PETIT))
        elif genre == "storage_tank" and g.area > 300:
            a_cote(point, 2.5, "industrie", "Grand réservoir", "un grand réservoir.", 8, 300)
        elif genre == "communication_tower" and (x["height"] or 0) >= 25:
            a_cote(point, 2.2, "lieu", "Pylône de télécommunications", "un grand pylône de télécommunications.", x["height"], 700)
        elif genre == "plant" and source == "solar" and g.area > 5000:
            a_cote(point, 4, "industrie", f"Centrale solaire{ou(point)}", f"une centrale solaire{ou(point)}.", 3, 350)
    while eoliennes:  # un parc se signale une fois, par sa machine la plus proche de la voie
        point, haut = min(eoliennes, key=lambda e: e[0].distance(ligne))
        parc = [e for e in eoliennes if e[0].distance(point) < 2500]
        eoliennes = [e for e in eoliennes if e not in parc]
        texte = "des éoliennes" if len(parc) > 1 else "une éolienne"
        a_cote(point, 4, "lieu", texte[0].upper() + texte[1:], f"{texte}.", haut, 3000)

    for x in telecharger("base", "water", ["names", "subtype", "class", "geometry"],
                         f("subtype").isin(["pond", "lake", "water", "reservoir"]) & (f("class") != "wastewater"), sans_nom=True):
        if (x["names"] or {}).get("primary"):
            continue
        g = geometrie(x)
        if g.area > 1500 and g.distance(ligne) < 200 and g.length**2 / g.area < 60:  # ni fossé ni bras de rivière
            texte = "un bassin" if x["class"] == "basin" else "un étang" if x["class"] == "pond" else "un plan d'eau"
            a_cote(shapely.ops.nearest_points(g, ligne)[0], 3, "nature", texte[0].upper() + texte[1:], f"{texte}.", 2, 200)

    textes = {
        "orchard": ("un verger", 3, 5000, 150), "vineyard": ("des vignes", 3, 5000, 200), "quarry": ("une carrière", 3, 10000, 300),
        "golf_course": ("un golf", 3, 50000, 200), "farmyard": ("une ferme", 2.2, 800, 300), "works": ("une usine", 3, 8000, 350),
        "greenhouse_horticulture": ("des serres", 3, 2000, 200),
    }
    for x in telecharger("base", "land_use", ["names", "class", "geometry"], f("class").isin(list(textes)), sans_nom=True):
        g = geometrie(x)
        texte, note, surface, portee = textes[x["class"]]
        if g.area < surface or g.distance(ligne) > portee:
            continue
        nom = (x["names"] or {}).get("primary")
        if x["class"] == "works" and nom:
            texte, note = (f"l'usine {nom}" if not nom.lower().startswith("usine") else f"l'u{nom[1:]}"), 4
        bord = shapely.ops.nearest_points(g, ligne)[0]
        genre = "industrie" if x["class"] in ("works", "quarry") else "nature" if x["class"] in ("orchard", "vineyard") else "lieu"
        a_cote(bord, note, genre, texte[0].upper() + texte[1:], f"{texte}.", 8, portee)

    for x in telecharger("base", "land", ["names", "class", "geometry"], f("subtype") == "forest", ligne, sans_nom=True):
        g = geometrie(x)
        if g.area > 20000 and g.distance(ligne) < 40:
            a_cote(shapely.ops.nearest_points(g, ligne)[0], 1.2, "nature", "Bois", "un bois, au bord de la voie.", 10, 40)


def candidats(ligne, tunnels):
    """Liste de (m, côté, note, genre, nom, texte, point). Une note haute passe d'abord."""
    f, liste = ds.field, []
    abords = ligne.buffer(1300)
    shapely.prepare(abords)

    def ajouter(m, cote, note, genre, nom, texte, point):
        if not any(d - 50 <= m <= g + 50 for d, g in tunnels):
            liste.append((m, cote, note, genre, nom, texte, point))

    def a_cote(point, note, genre, nom, texte, hauteur, portee):
        if point.distance(ligne) > portee:
            return
        m = ligne.project(point)
        if m < 300 or m > ligne.length - 300 or not base.se_voit(ligne.interpolate(m).coords[0], point.coords[0], hauteur):
            return
        a, b = ligne.interpolate(max(0, m - 60)), ligne.interpolate(m + 60)
        gauche = (b.x - a.x) * (point.y - a.y) - (b.y - a.y) * (point.x - a.x) > 0
        ajouter(m, "G" if gauche else "D", note, genre, nom, texte, point)

    # Départements traversés, et communes pour situer le reste
    communes = []
    aires = telecharger("divisions", "division_area", ["names", "subtype", "geometry"],
                        (f("country") == "FR") & f("subtype").isin(["locality", "county"]) & (f("class") == "land"))
    for genre in ("county", "locality"):
        traversees = []
        for x in aires:
            if x["subtype"] != genre:
                continue
            g = geometrie(x)
            if genre == "locality" and g.intersects(abords):
                communes.append((x["names"]["primary"], g))
            if genre == "county" and g.intersects(ligne):
                for bout in getattr(ligne.intersection(g), "geoms", [ligne.intersection(g)]):
                    if bout.length > 150:
                        ms = sorted(ligne.project(Point(p)) for p in (bout.coords[0], bout.coords[-1]))
                        traversees.append((*ms, x["names"]["primary"]))
        traversees.sort()
        for (_, fin, avant), (debut, _, apres) in zip(traversees, traversees[1:]):
            if avant != apres and abs(debut - fin) < 100:
                texte = f"vous changez de département, entre {avant} et {apres}."
                ajouter(fin, "2", 6, "lieu", f"{avant} – {apres}", texte, ligne.interpolate(fin))

    def commune(point):
        return next((nom for nom, g in communes if g.contains(point)), None)

    for x in telecharger("divisions", "division", ["names", "subtype", "class", "geometry"],
                         (f("country") == "FR") & (f("subtype") == "locality")):
        point, nom = geometrie(x), x["names"]["primary"]
        if x["class"] in ("village", "town", "city"):
            genre = "le village" if x["class"] == "village" else "la ville"
            a_cote(point, 3, "lieu", nom, f"{genre} {de(nom)}.", 10, 1200)
        elif x["class"] == "hamlet" and not re.search(r"\b(gare|rue|village|pont|cité|zone|lotissement)\b", nom, re.I):
            texte = f"le hameau {nom[7:]}." if nom.startswith("Hameau ") else f"le hameau {de(nom)}."
            a_cote(point, 2, "lieu", nom, texte, 8, 400)
            a_cote(point, 0.5, "lieu", nom, texte, 8, 800)

    for x in telecharger("base", "water", ["names", "subtype", "class", "geometry"], f("names").is_valid()):
        nom, g = x["names"]["primary"], geometrie(x)
        texte = avec_article(nom)
        if not texte or not g.intersects(abords):
            continue
        if x["subtype"] in ("river", "canal", "stream"):
            if g.intersects(ligne):
                point = ligne.intersection(g).representative_point()
                ajouter(ligne.project(point), "2", 3 if x["subtype"] == "stream" else 5, "nature", nom, f"vous franchissez {texte}.", point)
        elif x["subtype"] in ("lake", "pond", "reservoir") and g.area > 8000:
            a_cote(g.representative_point(), 5, "nature", nom, f"{texte}.", 3, 600)

    reperes_anonymes(ligne, abords, commune, a_cote, ajouter)

    routes = {}
    for x in telecharger("transportation", "segment", ["names", "class", "routes", "geometry"],
                         (f("subtype") == "road") & f("class").isin(["motorway", "trunk", "primary", "secondary", "tertiary", "unclassified", "residential"]), ligne):
        g = geometrie(x)
        if not g.crosses(ligne):
            continue
        point = ligne.intersection(g).representative_point()
        m = ligne.project(point)
        refs = [re.fullmatch(r"([AND]) ?(\d+[A-Z]?)", (route["ref"] or "")) for route in x["routes"] or []]
        ref = next((t for t in refs if t), None)
        nom = (x["names"] or {}).get("primary") or ""
        if ref:
            texte = {"A": "l'autoroute A", "N": "la route nationale ", "D": "la départementale "}[ref[1]] + ref[2]
            note = {"A": 5, "N": 4, "D": 1.5}[ref[1]]
        elif re.match("(Route|Rue|Avenue) d", nom):
            texte, note = f"{'l' + chr(39) if nom[0] == 'A' else 'la '}{nom[0].lower()}{nom[1:]}", 1.2
        elif commune(point):
            texte, note = f"une route, à {commune(point)}".replace(", à Le ", ", au ").replace(", à Les ", ", aux "), 0.8
        else:
            continue
        if (texte, round(m / 1000)) not in routes:
            routes[texte, round(m / 1000)] = True
            titre = re.sub("^(l'|la |une )", "", texte)
            ajouter(m, "2", note, "lieu", titre[0].upper() + titre[1:], f"vous croisez {texte}.", point)

    batiments = telecharger("buildings", "building", ["names", "subtype", "class", "geometry"], f("names").is_valid())
    terrains = telecharger("base", "land_use", ["names", "subtype", "class", "geometry"], f("names").is_valid())
    for x in batiments + terrains:
        nom = x["names"]["primary"]
        texte = avec_article(nom)
        mot = nom.split(" ")[0].lower()
        if not texte or mot not in ("église", "cathédrale", "basilique", "collégiale", "abbaye", "prieuré", "château", "manoir", "chapelle"):
            continue
        if re.search(r"parc|école|clinique|résidence|lotissement|d'eau|golf|hôtel|camping|ferme", nom, re.I):
            continue
        point = geometrie(x).centroid
        if not abords.contains(point):
            continue
        ou = commune(point)
        suite = f", à {ou}" if ou and cle(ou) not in cle(nom) else ""
        suite = suite.replace(", à Le ", ", au ").replace(", à Les ", ", aux ")
        grand = mot not in ("chapelle", "manoir")
        a_cote(point, 5 if grand else 4, "patrimoine", f"{nom}{f' ({ou})' if suite else ''}", f"{texte}{suite}.", 20 if grand else 10, 900 if grand else 350)
    return liste


def main():
    ligne, tunnels = base.tracer(*base.construire_reseau(base.charger_voies()))
    unique = base.contenu.get("vitesse_basse") or next(
        x["vitesse"] for x in json.loads((base.RACINE / "lignes/index.json").read_text()) if x["id"] == base.contenu["id"]
    )
    paliers = base.contenu.get("vitesses") or [[0, unique]]

    def en_s(m, secondes):
        """Mètres parcourus en tant de secondes, à la vitesse habituelle du train à cet endroit."""
        return next(v for debut, v in reversed(paliers) if m >= debut) / 3.6 * secondes

    deja = [(ligne.project(Point(base.en_metres(g["lon"], g["lat"]))), "2", g["nom"]) for g in base.contenu["gares"]]
    for e in base.contenu["elements"]:
        m, cote, _ = base.placer(ligne, tunnels, e)
        deja.append((m, cote, f"{e['nom']} {e['texte']}"))
    possibles = candidats(ligne, tunnels)
    choisis = []

    def utile(c):
        """Ni répété, ni collé à une autre annonce du même côté."""
        m, cote, _, _, nom, _, _ = c
        if re.match("(un|une|des) ", c[5]) or c[4] == "Ligne à haute tension":  # sans nom : peut revenir, mais pas coup sur coup
            if any(texte == nom and abs(m2 - m) < en_s(m, PAS_S) * 2 for m2, _, texte in deja):
                return False
            nom = f"{nom} {m:.0f}"
        elif c[2] < 1:  # une simple route : seul son emplacement compte
            nom = f"{nom} {m:.0f}"
        court = cle(re.sub(r" \(.*", "", nom))
        for m2, cote2, texte in deja:
            if (cote == "2" or cote2 in ("2", cote)) and abs(m2 - m) < en_s(m, PAS_S) * 0.25:
                return False
            if abs(m2 - m) < 5000 and court in cle(texte):
                return False
        return True

    def prendre(c):
        choisis.append(c)
        deja.append((c[0], c[1], c[4]))

    for c in possibles:  # les changements de département, toujours
        if c[2] == 6 and utile(c):
            prendre(c)
    for cotes in (("2",), ("2", "G"), ("2", "D")):
        cote = cotes[-1]
        m = 0
        while m < ligne.length:
            pas, minute = en_s(m, PAS_S), en_s(m, 60)
            suivant = min((x for x, c, _ in deja if x > m and c in ("2", cote)), default=ligne.length)
            if suivant - m <= pas:
                m = suivant if suivant > m else ligne.length
                continue
            fenetre = [c for c in possibles if c[1] in cotes and m < c[0] < suivant and utile(c) and (cote != "2" or c[2] >= 2.5)]
            proches = [c for c in fenetre if c[0] - m <= pas]
            if not proches and fenetre:  # un peu plus loin, mais dans la minute
                proches = [c for c in fenetre if c[0] - m <= minute]
            if proches:  # le plus intéressant, puis le plus loin
                c = max(proches, key=lambda c: (c[2] >= 2, c[2] + 3 * (c[0] - m) / pas))
            elif fenetre:
                c = min(fenetre, key=lambda c: c[0])
            else:
                if cote != "2" and suivant - m > minute:
                    print(f"  silence côté {cote} : km {m / 1000:.1f} à {suivant / 1000:.1f}")
                m = suivant
                continue
            prendre(c)
            m = c[0]

    sortie, vus = [], set()
    for m, cote, note, genre, nom, texte, point in sorted(choisis, key=lambda c: c[0]):
        lon, lat = base.en_degres(point.x, point.y)
        identifiant = f"c-{cle(nom)}"
        while identifiant in vus:
            identifiant += "-b"
        vus.add(identifiant)
        repere = {"repere": False} if note == 6 else {}  # pas de lieu précis : ni « dans 20 secondes », ni « maintenant »
        sortie.append({"id": identifiant, "type": genre, "nom": nom, **repere, "lat": round(lat, 5), "lon": round(lon, 5),
                       "m": round(m), "cote": cote, "distance": round(point.distance(ligne), -1), "texte": texte, "source": SOURCE})
    chemin = base.RACINE / "lignes" / base.contenu["id"] / "complements.json"
    chemin.write_text("[\n" + ",\n".join(json.dumps(e, ensure_ascii=False) for e in sortie) + "\n]\n")
    print(f"{len(sortie)} compléments")


if __name__ == "__main__":
    main()
