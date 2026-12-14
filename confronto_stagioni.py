#!/usr/bin/env python3
"""
Confronto stagioni intervals.icu
--------------------------------
Scarica le uscite in bici di due periodi (es. nov-dic 2025 e nov-dic 2026)
e crea la pagina "confronto_stagioni.html" con i grafici affiancati:
ore e TSS settimanali, fitness (CTL), distribuzione nelle zone,
efficienza aerobica (EF) e decoupling.

Come si usa:
  1. intervals.icu > Settings > Developer Settings > copia la API key
  2. pip install requests
  3. python confronto_stagioni.py      (la API key te la chiede lui)
     oppure imposta la variabile d'ambiente INTERVALS_API_KEY
"""
import os
import sys
import json
import math
import getpass
import datetime as dt
from collections import defaultdict

try:
    import requests
except ImportError:
    sys.exit("Manca il pacchetto 'requests': installalo con  pip install requests")

# ------------------------------------------------------------------ impostazioni
BASE = "https://intervals.icu/api/v1"
ATHLETE_ID = os.environ.get("INTERVALS_ATHLETE_ID", "0")   # "0" = l'atleta della API key

PERIODI = [  # (nome, inizio, fine) -> l'ultimo è la stagione in corso
    ("Nov-Dic 2025", "2025-11-01", "2025-12-31"),
    ("Nov-Dic 2026", "2026-11-01", "2026-12-31"),
]
# Se la stagione in corso non è finita, taglia tutti i periodi allo stesso
# numero di giorni (confronto alla pari: 1-14 dic contro 1-14 dic)
FINO_A_OGGI = True

USCITA_LUNGA_EF = 60 * 60       # EF calcolato su uscite >= 1 h
USCITA_LUNGA_DEC = 90 * 60      # decoupling su uscite >= 1 h 30'
# ------------------------------------------------------------------------------


def crea_get(api_key):
    def get(path, params):
        r = requests.get(BASE + path, params=params, auth=("API_KEY", api_key), timeout=60)
        if r.status_code == 401:
            sys.exit("API key non valida (errore 401).")
        r.raise_for_status()
        return r.json()
    return get


def e_bici(a):
    t = (a.get("type") or "")
    return "Ride" in t and "EBike" not in t


def analizza(nome, inizio, fine, get):
    d0 = dt.date.fromisoformat(inizio)
    d1 = dt.date.fromisoformat(fine)
    giorni = (d1 - d0).days + 1
    settimane = math.ceil(giorni / 7)

    attivita = [a for a in get(f"/athlete/{ATHLETE_ID}/activities",
                               {"oldest": inizio, "newest": fine}) if e_bici(a)]
    wellness = get(f"/athlete/{ATHLETE_ID}/wellness", {"oldest": inizio, "newest": fine})

    ore_sett = [0.0] * settimane
    tss_sett = [0.0] * settimane
    zone_pot, zone_fc = defaultdict(float), defaultdict(float)
    ef, dec = [], []
    tot = {"uscite": 0, "ore": 0.0, "km": 0.0, "tss": 0.0}

    for a in attivita:
        giorno = (dt.date.fromisoformat(a["start_date_local"][:10]) - d0).days
        if not 0 <= giorno < giorni:
            continue
        sec = a.get("moving_time") or 0
        ore, tss = sec / 3600, a.get("icu_training_load") or 0
        ore_sett[giorno // 7] += ore
        tss_sett[giorno // 7] += tss
        tot["uscite"] += 1
        tot["ore"] += ore
        tot["km"] += (a.get("distance") or 0) / 1000
        tot["tss"] += tss

        for z in a.get("icu_zone_times") or []:           # zone di potenza
            if isinstance(z, dict):
                zid = str(z.get("id", ""))
                if zid[:1] == "Z" and zid[1:].isdigit():
                    zone_pot[zid] += z.get("secs") or 0
        for i, s in enumerate(a.get("icu_hr_zone_times") or []):   # zone di FC
            if isinstance(s, (int, float)):
                zone_fc[f"Z{i + 1}"] += s

        if sec >= USCITA_LUNGA_EF and a.get("icu_efficiency_factor"):
            ef.append({"x": giorno, "y": round(a["icu_efficiency_factor"], 3)})
        if sec >= USCITA_LUNGA_DEC and a.get("decoupling") is not None:
            dec.append({"x": giorno, "y": round(a["decoupling"], 1)})

    ctl = []
    for w in wellness:
        if w.get("ctl") is not None:
            ctl.append({"x": (dt.date.fromisoformat(w["id"][:10]) - d0).days,
                        "y": round(w["ctl"], 1)})
    ctl.sort(key=lambda p: p["x"])

    media = lambda l: round(sum(p["y"] for p in l) / len(l), 2) if l else None
    pct = lambda zone: {k: round(100 * v / (sum(zone.values()) or 1), 1)
                        for k, v in sorted(zone.items(), key=lambda kv: int(kv[0][1:]))}
    return {
        "nome": nome, "inizio": inizio, "fine": fine, "giorni": giorni,
        "ore_sett": [round(x, 1) for x in ore_sett],
        "tss_sett": [round(x) for x in tss_sett],
        "ctl": ctl, "ef": ef, "dec": dec,
        "zone_pot": pct(zone_pot), "zone_fc": pct(zone_fc),
        "riepilogo": {
            "Uscite": tot["uscite"],
            "Ore totali": round(tot["ore"], 1),
            "Ore / settimana": round(tot["ore"] / (giorni / 7), 1),
            "Km totali": round(tot["km"]),
            "TSS totale": round(tot["tss"]),
            "TSS / settimana": round(tot["tss"] / (giorni / 7)),
            "CTL a fine periodo": ctl[-1]["y"] if ctl else None,
            "EF medio (uscite >= 1h)": media(ef),
            "Decoupling medio % (>= 1h30')": media(dec),
        },
    }


def scegli_zone(risultati):
    """Usa le zone di potenza solo se TUTTI i periodi le hanno, altrimenti
    quelle di FC: così non si confrontano mai potenza e FC tra loro."""
    tipo = "pot" if all(r["zone_pot"] for r in risultati) else "fc"
    for r in risultati:
        pot, fc = r.pop("zone_pot"), r.pop("zone_fc")
        r["zone"] = pot if tipo == "pot" else fc
        r["zone_tipo"] = "potenza" if tipo == "pot" else "frequenza cardiaca"


def taglia_periodi(periodi, oggi=None):
    oggi = oggi or dt.date.today()
    s_ult, e_ult = (dt.date.fromisoformat(x) for x in periodi[-1][1:])
    if not (FINO_A_OGGI and s_ult <= oggi < e_ult):
        return periodi
    n = (oggi - s_ult).days
    out = []
    for nome, s, e in periodi:
        s_d = dt.date.fromisoformat(s)
        nuova_fine = min(dt.date.fromisoformat(e), s_d + dt.timedelta(days=n))
        out.append((nome, s, nuova_fine.isoformat()))
    return out


PAGINA = """<!DOCTYPE html>
<html lang="it"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Confronto stagioni</title>
<script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js"></script>
<style>
 body{font-family:system-ui,sans-serif;margin:0;padding:16px;background:#f6f7f9;color:#1d2433}
 h1{font-size:1.3rem;margin:0 0 4px} p.sub{margin:0 0 16px;color:#5b6475}
 .card{background:#fff;border-radius:12px;padding:14px;margin-bottom:14px;box-shadow:0 1px 3px rgba(0,0,0,.08)}
 h2{font-size:1rem;margin:0 0 4px} .nota{font-size:.82rem;color:#5b6475;margin:0 0 8px}
 table{width:100%;border-collapse:collapse;font-size:.9rem}
 th,td{padding:6px 4px;border-bottom:1px solid #eceef2;text-align:right} th:first-child,td:first-child{text-align:left}
 canvas{max-height:280px}
</style></head><body>
<h1>Confronto stagioni in bici</h1>
<p class="sub" id="sub"></p>
<div class="card"><h2>Riepilogo</h2><table id="tab"></table></div>
<div class="card"><h2>Ore a settimana</h2><canvas id="ore"></canvas></div>
<div class="card"><h2>TSS a settimana</h2><canvas id="tss"></canvas></div>
<div class="card"><h2>Fitness (CTL)</h2><p class="nota">Asse X: giorni dall'inizio del periodo</p><canvas id="ctl"></canvas></div>
<div class="card"><h2>Tempo nelle zone (%)</h2><p class="nota" id="zn"></p><canvas id="zone"></canvas></div>
<div class="card"><h2>Efficienza aerobica (EF)</h2><p class="nota">Watt normalizzati / FC media. Più alto = più watt a parità di battiti</p><canvas id="ef"></canvas></div>
<div class="card"><h2>Decoupling sulle uscite lunghe (%)</h2><p class="nota">Deriva della FC rispetto ai watt. Sotto il 5% = base aerobica solida</p><canvas id="dec"></canvas></div>
<script>
const P = __DATI__;
const COL = ["#9aa3b2", "#2563eb", "#f59e0b", "#10b981"];
document.getElementById("sub").textContent = P.map(p => p.nome + " (" + p.inizio + " → " + p.fine + ")").join("  vs  ");
const chiavi = Object.keys(P[0].riepilogo);
let h = "<tr><th></th>" + P.map(p => "<th>" + p.nome + "</th>").join("") + "</tr>";
for (const k of chiavi) h += "<tr><td>" + k + "</td>" + P.map(p => "<td>" + (p.riepilogo[k] ?? "–") + "</td>").join("") + "</tr>";
document.getElementById("tab").innerHTML = h;
const nSett = Math.max(...P.map(p => p.ore_sett.length));
const sett = Array.from({length: nSett}, (_, i) => "Sett " + (i + 1));
const barre = (id, campo) => new Chart(document.getElementById(id), {type: "bar",
  data: {labels: sett, datasets: P.map((p, i) => ({label: p.nome, data: p[campo], backgroundColor: COL[i]}))}});
barre("ore", "ore_sett"); barre("tss", "tss_sett");
const linea = (id, campo, punti) => new Chart(document.getElementById(id), {type: punti ? "scatter" : "line",
  data: {datasets: P.map((p, i) => ({label: p.nome, data: p[campo], borderColor: COL[i], backgroundColor: COL[i], pointRadius: punti ? 4 : 0, tension: .2}))},
  options: {scales: {x: {type: "linear", title: {display: true, text: "giorno"}}}}});
linea("ctl", "ctl", false); linea("ef", "ef", true); linea("dec", "dec", true);
document.getElementById("zn").textContent = "Zone di " + P[0].zone_tipo;
const zl = [...new Set(P.flatMap(p => Object.keys(p.zone)))].sort((a, b) => +a.slice(1) - +b.slice(1));
new Chart(document.getElementById("zone"), {type: "bar",
  data: {labels: zl, datasets: P.map((p, i) => ({label: p.nome, data: zl.map(z => p.zone[z] || 0), backgroundColor: COL[i]}))}});
</script></body></html>"""


def main():
    api_key = os.environ.get("INTERVALS_API_KEY") or getpass.getpass("API key di intervals.icu: ").strip()
    get = crea_get(api_key)
    periodi = taglia_periodi(PERIODI)
    risultati = []
    for nome, s, e in periodi:
        print(f"Scarico {nome} ({s} → {e})...")
        risultati.append(analizza(nome, s, e, get))
    scegli_zone(risultati)

    larghezza = 32
    print("\n" + "".ljust(larghezza) + "".join(r["nome"].rjust(16) for r in risultati))
    for k in risultati[0]["riepilogo"]:
        print(k.ljust(larghezza) + "".join(str(r["riepilogo"][k] if r["riepilogo"][k] is not None else "–").rjust(16) for r in risultati))

    uscita = "confronto_stagioni.html"
    dati = json.dumps(risultati, ensure_ascii=False).replace("</", "<\\/")
    with open(uscita, "w", encoding="utf-8") as f:
        f.write(PAGINA.replace("__DATI__", dati))
    print(f"\nPagina creata: {os.path.abspath(uscita)}  (aprila nel browser)")


if __name__ == "__main__":
    main()
