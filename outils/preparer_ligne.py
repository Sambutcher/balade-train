"""Prépare une ligne : à partir de lignes/<id>/contenu.json, écrit lignes/<id>/ligne.json.

Le contenu (gares, textes, coordonnées) est rédigé à la main. Ce script calcule le reste :
le tracé des voies, le point kilométrique, le côté du train, les tunnels, et si le relief
laisse voir l'élément. Il signale les éléments probablement cachés.

    pip install pyarrow shapely networkx numpy pyproj
    python outils/preparer_ligne.py paris-cherbourg

Sources : Overture Maps (voies, issues d'OpenStreetMap, ODbL) et AWS Terrain Tiles (relief).
Les téléchargements sont gardés dans .cache/.
"""

import gzip, json, math, os, sys, urllib.request
from pathlib import Path

import networkx as nx
import numpy as np
import pyproj
import pyarrow.dataset as ds
import pyarrow.fs as fs
import pyarrow.parquet as pq
import shapely
from shapely import wkb
from shapely.geometry import LineString, Point
from shapely.ops import substring

RACINE = Path(__file__).resolve().parent.parent
CACHE = RACINE / ".cache"
VERSION_OVERTURE = "2026-12-16.0"
PAS_VUE_M = 100
RAYON_GARE_M = 200
PORTEE_VUE_M = 1500

contenu = json.loads((RACINE / "lignes" / sys.argv[1] / "contenu.json").read_text())
ouest, sud, est, nord = contenu["emprise"]
# Lambert 93, la projection officielle pour la France métropolitaine, en mètres.
_vers = pyproj.Transformer.from_crs(4326, 2154, always_xy=True)
_depuis = pyproj.Transformer.from_crs(2154, 4326, always_xy=True)
CACHE.mkdir(exist_ok=True)


def en_metres(lon, lat):
    return _vers.transform(lon, lat)


def en_degres(x, y):
    return _depuis.transform(x, y)


# --- Voies ferrées ---


def stockage():
    options = {}
    if os.environ.get("HTTPS_PROXY"):
        options["proxy_options"] = os.environ["HTTPS_PROXY"]
    if os.environ.get("SSL_CERT_FILE"):
        options["tls_ca_file_path"] = os.environ["SSL_CERT_FILE"]
    return fs.S3FileSystem(anonymous=True, region="us-west-2", **options)


def charger_voies():
    fichier = CACHE / f"voies-{contenu['id']}-{VERSION_OVERTURE}.parquet"
    if not fichier.exists():
        base = f"overturemaps-us-west-2/release/{VERSION_OVERTURE}/theme=transportation/type=segment/"
        f = ds.field
        filtre = (
            (f("bbox", "xmin") < est) & (f("bbox", "xmax") > ouest)
            & (f("bbox", "ymin") < nord) & (f("bbox", "ymax") > sud)
            & (f("subtype") == "rail") & (f("class") == "standard_gauge")
        )
        table = ds.dataset(base, filesystem=stockage(), format="parquet").to_table(
            filter=filtre, columns=["names", "connectors", "rail_flags", "geometry"]
        )
        pq.write_table(table, fichier)
    return pq.read_table(fichier).to_pylist()


def construire_reseau(voies):
    reseau, noeuds = nx.Graph(), {}
    for voie in voies:
        drapeaux = [(set(d["values"]), d["between"] or (0, 1)) for d in voie["rail_flags"] or []]
        if any(v & {"is_abandoned", "is_disused", "is_under_construction"} for v, _ in drapeaux):
            continue
        trace = shapely.transform(wkb.loads(voie["geometry"]), lambda a: np.column_stack(en_metres(a[:, 0], a[:, 1])))
        nom = (voie["names"] or {}).get("primary") or ""
        cout = 1 if nom in contenu["lignes_osm"] else 1.6  # rester sur la ligne nommée
        for a, b in zip(voie["connectors"], voie["connectors"][1:]):
            portee = b["at"] - a["at"]
            if portee <= 0:
                continue
            morceau = substring(trace, a["at"], b["at"], normalized=True)
            debut, fin = a["connector_id"], b["connector_id"]
            noeuds[debut], noeuds[fin] = morceau.coords[0], morceau.coords[-1]
            tunnels = []
            for valeurs, (d, f) in drapeaux:
                if valeurs & {"is_tunnel", "is_covered"}:
                    d, f = max(0, ((d or 0) - a["at"]) / portee), min(1, ((1 if f is None else f) - a["at"]) / portee)
                    if f > d:
                        tunnels.append((d, f))
            poids = morceau.length * cout
            if not reseau.has_edge(debut, fin) or reseau.edges[debut, fin]["poids"] > poids:
                reseau.add_edge(debut, fin, poids=poids, trace=morceau, debut=debut, tunnels=tunnels, nom=nom)
    principal = max(nx.connected_components(reseau), key=len)
    return reseau.subgraph(principal), noeuds


def sans_rebroussement(reseau):
    """Graphe des tronçons orientés, reliés seulement si un train peut continuer sans repartir en arrière."""
    def cap(a, b, arrivee):
        points = list(reseau.edges[a, b]["trace"].coords)
        if reseau.edges[a, b]["debut"] != a:
            points.reverse()
        (x1, y1), (x2, y2) = points[-2:] if arrivee else points[:2]
        return math.atan2(y2 - y1, x2 - x1)

    sens = nx.DiGraph()
    for n in reseau:
        for a in reseau[n]:
            for c in reseau[n]:
                if a != c and math.cos(cap(a, n, True) - cap(n, c, False)) > 0.5:
                    sens.add_edge((a, n), (n, c), poids=reseau.edges[n, c]["poids"])
    return sens


def tracer(reseau, noeuds):
    def proche(gare):
        x, y = en_metres(gare["lon"], gare["lat"])
        return min(reseau, key=lambda n: (noeuds[n][0] - x) ** 2 + (noeuds[n][1] - y) ** 2)

    # Le plus court chemin suffit en général ; « passer_par » lève les ambiguïtés avec des gares.
    noms = {g["nom"]: g for g in contenu["gares"]}
    etapes = [contenu["gares"][0], *(noms[n] for n in contenu.get("passer_par", [])), contenu["gares"][-1]]
    sens = sans_rebroussement(reseau)
    depart = proche(etapes[0])
    atteints = {(depart, v): (reseau.edges[depart, v]["poids"], [depart, v]) for v in reseau[depart]}
    for etape in etapes[1:]:
        # Une gare a plusieurs voies : toutes celles à quai restent possibles jusqu'à l'étape suivante.
        x, y = en_metres(etape["lon"], etape["lat"])
        a_quai = {n for n in reseau if math.dist(noeuds[n], (x, y)) < RAYON_GARE_M} | {proche(etape)}
        for etat, (cout, _) in atteints.items():
            sens.add_edge("départ", etat, poids=cout)
        couts, trajets = nx.single_source_dijkstra(sens, "départ", weight="poids")
        sens.remove_node("départ")
        atteints = {
            e: (couts[e], atteints[trajets[e][1]][1] + [n for _, n in trajets[e][2:]])
            for e in couts if e != "départ" and e[1] in a_quai
        }
    but = proche(etapes[-1])
    chemin = min((v for e, v in atteints.items() if e[1] == but), default=min(atteints.values()))[1]
    points, tunnels, position, noms_voies = [], [], 0, {}
    for a, b in zip(chemin, chemin[1:]):
        arete = reseau.edges[a, b]
        morceau, inverse = arete["trace"], arete["debut"] != a
        points += list(morceau.coords)[:: -1 if inverse else 1][1 if points else 0 :]
        for d, f in arete["tunnels"]:
            if inverse:
                d, f = 1 - f, 1 - d
            tunnels.append([position + d * morceau.length, position + f * morceau.length])
        position += morceau.length
        noms_voies[arete["nom"]] = noms_voies.get(arete["nom"], 0) + morceau.length
    print("Voies empruntées :", {n or "sans nom": round(m / 1000) for n, m in noms_voies.items() if m > 500})
    fusion = []
    for d, f in sorted(tunnels):
        if fusion and d - fusion[-1][1] < 5:
            fusion[-1][1] = max(f, fusion[-1][1])
        else:
            fusion.append([d, f])
    return LineString(points), [t for t in fusion if t[1] - t[0] >= 150]


# --- Relief ---

_dalles = {}


def altitude(x, y):
    lon, lat = en_degres(x, y)
    cle = math.floor(lat), math.floor(lon)
    if cle not in _dalles:
        nom = f"{'N' if cle[0] >= 0 else 'S'}{abs(cle[0]):02d}{'E' if cle[1] >= 0 else 'W'}{abs(cle[1]):03d}"
        fichier = CACHE / f"{nom}.hgt.gz"
        if not fichier.exists():
            urllib.request.urlretrieve(
                f"https://s3.amazonaws.com/elevation-tiles-prod/skadi/{nom[:3]}/{nom}.hgt.gz", fichier
            )
        _dalles[cle] = np.frombuffer(gzip.decompress(fichier.read_bytes()), ">i2").reshape(3601, 3601)
    return float(_dalles[cle][round((cle[0] + 1 - lat) * 3600), round((lon - cle[1]) * 3600)])


def se_voit(depuis, cible, hauteur):
    """Vrai si le relief ne coupe pas la vue du train vers le sommet de l'élément."""
    d = math.dist(depuis, cible)
    oeil, sommet = altitude(*depuis) + 3, altitude(*cible) + hauteur
    n = max(2, int(d / 40))
    for i in range(1, n):
        t = i / n
        if t * d < 60 or (1 - t) * d < 60:
            continue
        x, y = depuis[0] + (cible[0] - depuis[0]) * t, depuis[1] + (cible[1] - depuis[1]) * t
        if altitude(x, y) > oeil + (sommet - oeil) * t - 1:
            return False
    return True


def placer(ligne, tunnels, e):
    """Où annoncer un élément rédigé : mètres depuis le départ, côté, distance à la voie."""
    if e.get("cote") == "2":  # rivière franchie, tunnel, région : annoncé des deux côtés
        return ligne.project(Point(en_metres(e["lon"], e["lat"]))), "2", 0

    def sous_terre(m):
        return any(d - 5 <= m <= f + 5 for d, f in tunnels)

    cible = en_metres(e["lon"], e["lat"])
    m = ligne.project(Point(cible))
    a, b = ligne.interpolate(max(0, m - 60)), ligne.interpolate(min(ligne.length, m + 60))
    vectoriel = (b.x - a.x) * (cible[1] - a.y) - (b.y - a.y) * (cible[0] - a.x)
    reperes = np.arange(max(0, m - PORTEE_VUE_M), min(ligne.length, m + PORTEE_VUE_M) + 1, PAS_VUE_M)
    vus = [
        float(r) for r in reperes
        if not sous_terre(r) and se_voit(ligne.interpolate(r).coords[0], cible, e["hauteur"])
    ]
    if "vue" not in e and len(vus) < len(reperes) * 0.4:
        print(f"  à vérifier, peu visible : {e['id']} ({len(vus)}/{len(reperes)})")
    if "vue" in e:  # élément lointain, vu d'ailleurs que du point le plus proche : [lat, lon] sur la voie
        m = ligne.project(Point(en_metres(*e["vue"][::-1])))
        if not se_voit(ligne.interpolate(m).coords[0], cible, e["hauteur"]):
            print(f"  à vérifier, caché depuis le point de vue indiqué : {e['id']}")
        return m, "G" if vectoriel > 0 else "D", ligne.distance(Point(cible))
    # Le meilleur point de vue est l'endroit visible le plus proche.
    meilleur = min(vus, key=lambda r: abs(r - m)) if vus else m
    m = m if abs(meilleur - m) <= PAS_VUE_M else meilleur
    return m, "G" if vectoriel > 0 else "D", ligne.distance(Point(cible))


def main():
    ligne, tunnels = tracer(*construire_reseau(charger_voies()))
    print(f"{ligne.length / 1000:.1f} km, {len(tunnels)} tunnels")

    elements = []
    for g in contenu["gares"]:
        m = ligne.project(Point(en_metres(g["lon"], g["lat"])))
        elements.append({"id": "gare-" + g["nom"].lower().replace(" ", "-"), "type": "gare", "nom": g["nom"],
                         "m": round(m), "cote": "2", "texte": g.get("texte", "")})
    for e in contenu["elements"]:
        m, cote, distance = placer(ligne, tunnels, e)
        if cote != "2":
            # Essai du 26 décembre 2026 : l'abbaye d'Ardenne, 25 m de haut à 1 570 m, était introuvable.
            # Le cimetière britannique de Bayeux, au ras du sol à 720 m, n'a pas été vu. Une usine, très large, l'est de plus loin.
            limite = {"nature": math.inf, "industrie": 1000}.get(e["type"], 500)
            if distance > limite and e["hauteur"] < 0.02 * distance:
                print(f"  à retirer, trop petit à cette distance : {e['id']} ({e['hauteur']} m à {distance:.0f} m)")
        # Une région se traverse : ni « dans 20 secondes », ni « maintenant ».
        etendu = {"repere": False} if e.get("etendu") else {}
        elements.append({"id": e["id"], "type": e["type"], "nom": e["nom"], **etendu, "m": round(m), "cote": cote,
                         "distance": round(distance, -1), "texte": e["texte"], "source": e["source"]})
    complements = RACINE / "lignes" / contenu["id"] / "complements.json"
    if complements.exists():  # écrit par completer_ligne.py
        for e in json.loads(complements.read_text()):
            elements.append({k: v for k, v in e.items() if k not in ("lat", "lon")})
    elements.sort(key=lambda e: e["m"])

    simple = ligne.simplify(3)
    sortie = {
        "id": contenu["id"], "nom": contenu["nom"], "depart": contenu["depart"], "arrivee": contenu["arrivee"],
        "longueur": round(ligne.length),
        **({"vitesses": contenu["vitesses"]} if "vitesses" in contenu else {}),
        "tunnels": [[round(d), round(f)] for d, f in tunnels],
        # Chaque point : latitude, longitude, mètres depuis le départ.
        "trace": [[*(round(v, 5) for v in en_degres(*p)[::-1]), round(ligne.project(Point(p)))] for p in simple.coords],
        "elements": elements,
    }
    entete = {k: v for k, v in sortie.items() if k not in ("trace", "elements")}
    texte = json.dumps(entete, ensure_ascii=False)[:-1]
    texte += ',\n"elements": [\n' + ",\n".join(json.dumps(e, ensure_ascii=False) for e in elements)
    texte += '\n],\n"trace": ' + json.dumps(sortie["trace"], separators=(",", ":")) + "}\n"
    (RACINE / "lignes" / contenu["id"] / "ligne.json").write_text(texte)
    print(f"{len(elements)} éléments, {len(sortie['trace'])} points, {len(texte) // 1024} Ko")


main()
