"""Fabrique data.json, la version allégée du plan lue par le widget Android.

Usage : python3 tools/widget_plan.py training-plan.json data.json
data.json se publie dans le widget privé, jamais dans ce dépôt.
"""
import datetime
import json
import re
import sys

PACE = re.compile(r"\d:\d\d(?:\s*[–-]\s*\d:\d\d)?\s*/km")
HR = re.compile(r"FC\s*(?:[<≤]\s*)?\d{3}(?:\s*[–-]\s*\d{3})?")
WATT = re.compile(r"\d{2,3}(?:\s*[–-]\s*\d{2,3})?\s*W\b")
SKIP = ("POURQUOI", "OÙ", "AVANT", "À M'ENVOYER", "À NOTER", "CALCUL", "BILAN", "TALON",
        "NUTRITION", "MATÉRIEL", "OBJECTIF", "RÈGLE", "SI ", "RÉCUP", "ATTENTION", "RAPPEL", "LA PHRASE")
RANK = ["rest", "easy", "bike", "strength", "hard"]


def clean(text):
    return re.sub(r"\s+", " ", text).strip(" .,;:–-•")


def first(pattern, text):
    found = pattern.search(text)
    return clean(found.group(0)) if found else ""


def sections(text):
    """Découpe la consigne : (titre, suite de la ligne, lignes dessous)."""
    out = []
    for line in text.replace("’", "'").split("\n"):
        line = line.strip()
        head, colon, rest = line.partition(" :")
        bare = re.sub(r"\(.*?\)", "", head)
        if colon and re.search(r"[A-ZÀ-Ý]{3}|^OÙ", bare) and not re.search(r"[a-zà-ÿ]", bare):
            out.append([head, clean(rest), []])
        elif out:
            out[-1][2].append(line)
    return out


def steps(text):
    out = []
    for head, value, body in sections(text):
        if head.startswith(SKIP):
            continue
        inside = re.search(r"\((\d[^)]*)\)", head)
        name, _, tail = clean(re.sub(r"\(.*?\)", "", head)).partition(" – ")
        name = "VO2" + name[3:].lower() if name.startswith("VO2") else name.capitalize()
        tail = clean(tail.split(",")[0].lower())
        value = clean(re.split(r"\.\s|\s\(", value)[0])
        if not value:
            value = inside.group(1) if inside else ""
        if not value:
            value = ", ".join(x for x in (tail, first(WATT, "\n".join(body[:3]))) if x)
        if name == "Échauffement" and any(x[0] == name for x in out):
            continue  # celui de la muscu : inutile en un coup d'œil
        out.append([name[:40], value[:70]])
    return out[:8]


def target(text, hard):
    """Le repère à garder en tête : l'allure de la séance dure, sinon la FC."""
    if hard:
        core = [s for s in sections(text) if s[0].startswith(("CORPS", "SEUIL", "CÔTES", "BLOC"))]
        zone = "\n".join(s[1] + "\n" + "\n".join(s[2]) for s in core)
        for pattern in (PACE, HR, WATT):
            if first(pattern, zone):
                return first(pattern, zone)
        if len(set(WATT.findall(text))) > 1:
            return ""
    return first(HR, text) or first(PACE, text)


def kind(s):
    move = s["run_min"] + s["bike_min"]
    if s["duration_min"] == 0:
        return "rest"
    if s["intensity_min"] > 0 or is_long(s) or s["rpe"] >= 6 or re.search(r"\btest\b", s["title"], re.I):
        return "hard"
    if s["strength_min"] > 0 and s["strength_min"] >= move:
        return "strength"
    return "bike" if s["bike_min"] > s["run_min"] else "easy"


def is_long(s):
    return s["long_run_min"] > 0 or s["title"].lower().startswith("sortie longue")


def main(source, dest):
    with open(source, encoding="utf-8") as f:
        plan = json.load(f)
    oldest = (datetime.date.today() - datetime.timedelta(days=10)).isoformat()
    days = {}
    for s in plan["sessions"]:
        if s["scheduled_date"] >= oldest:
            days.setdefault(s["scheduled_date"], []).append(s)
    out = []
    for date, group in sorted(days.items()):
        group.sort(key=lambda s: s["slot"])
        active = [s for s in group if s["duration_min"] > 0] or group[:1]
        k = max((kind(s) for s in active), key=RANK.index)
        lead = next(s for s in active if kind(s) == k)
        out.append({
            "d": date,
            "t": clean(" + ".join(s["title"] for s in active)),
            "m": round(sum(s["duration_min"] for s in active)),
            "k": k,
            "l": any(is_long(s) for s in active),
            "up": round(sum(s["elevation_m"] or 0 for s in active)),
            "z": target(lead["instructions"], k == "hard"),
            "s": [x for s in active for x in steps(s["instructions"])][:8] if k != "rest" else [],
        })
    with open(dest, "w", encoding="utf-8") as f:
        json.dump({"at": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), "days": out}, f, ensure_ascii=False, separators=(",", ":"))


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
