#!/usr/bin/env python3
"""Sunny Apify import: Google Maps Scraper (compass/crawler-google-places) exports
into venue_details (seed rows), venue_enrichment (raw + Sunny's own scoring) and
venue_attributes (derived candidates).

This is a rebuild of the loader used for Dublin and London on 25 Aug 2026; that
script was never committed. Its behaviour was reconstructed from the rows it wrote,
and `verify-history` proves the rebuild reproduces them.

What is shared by every market (code below, not config):
  * outdoor evidence scoring of reviewsTags (fixed whitelist, per-tag caps)
  * the additionalInfo -> venue_attributes mapping and statuses
  * derived venue_details fields for 'pub' rows
What is per market (markets/<market>.json):
  * the ordered category rules (first match wins) and their word lists
  * manual / historical overrides by place_id
  * the qualification_status given to excluded venues
  * whether the market may be written at all

Provenance rules this loader keeps:
  * Google's "Outdoor seating" attribute is only ever true or missing. Missing
    means unknown, so outdoor_seating is written as true or left null, never false.
  * Sunny's score/attributes are derived from the scrape; Google fields are kept
    only inside venue_enrichment.raw (which never leaves the server).
  * last_enriched_at is the scrape time; fetched_at belongs to the app's
    hours/photos cache and is never touched on existing rows.
  * No Google Places API calls.

Usage:
  apify_import.py classify --market newcastle_nsw --input a.json b.json [--report out.md]
  apify_import.py verify-history --market dublin --dump DIR   (DIR from `dump`)
  apify_import.py dump --out DIR                              (read-only REST export)
  apify_import.py write --market newcastle_nsw --input a.json b.json [--execute]

REST access uses SUPABASE_URL and SUPABASE_SERVICE_KEY (sent as the `apikey`
header). In the Sunny cloud environment the proxy injects the key, so
SUPABASE_SERVICE_KEY can be any placeholder there.
"""
import argparse
import collections
import datetime as dt
import json
import math
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
MARKETS_DIR = os.path.join(HERE, "markets")
LOADER_VERSION = "2026-11-30"
SOURCE = "apify_google_maps"
BUCKET_TO_CLASSIFICATION = {"KEEP": "pub", "REVIEW": "review", "EXCLUDE": "non_pub"}

# ---------------------------------------------------------------------------
# Shared scoring (identical for every market; reproduces the Aug 2026 import)
# ---------------------------------------------------------------------------
# reviewsTags titles counted as outdoor evidence, with each tag's cap. Exact
# (lower-case) title match only: "outdoor garden" or "balcony" did not count in
# Dublin/London, so they don't count here either.
OUTDOOR_TAG_CAPS = {
    "outdoor seating": 60, "beer garden": 60, "smoking area": 60, "outdoor area": 60,
    "terrace": 60, "roof terrace": 60, "courtyard": 60, "outdoor space": 60,
    "back garden": 60, "outdoor dining": 60, "outdoor terrace": 60,
    "funky outdoor area": 60, "outdoor heaters": 60, "heated garden": 60,
    "heated roof terrace": 60, "outdoor heating": 60,
    # Generic garden words are weaker evidence, so capped lower.
    "garden": 15, "gardens": 15, "sky garden": 15,
}

# additionalInfo (group, key) == true  ->  venue_attributes.attribute
ATTRIBUTE_MAP = {
    ("Atmosphere", "Casual"): "atmosphere_casual",
    ("Atmosphere", "Cozy"): "atmosphere_cozy",
    ("Atmosphere", "Historic"): "atmosphere_historic",
    ("Atmosphere", "Quiet"): "atmosphere_quiet",
    ("Atmosphere", "Romantic"): "atmosphere_romantic",
    ("Atmosphere", "Trending"): "atmosphere_trending",
    ("Atmosphere", "Trendy"): "atmosphere_trendy",
    ("Atmosphere", "Upscale"): "atmosphere_upscale",
    ("Crowd", "College students"): "crowd_college_students",
    ("Crowd", "Family-friendly"): "crowd_family_friendly",
    ("Crowd", "Groups"): "crowd_groups",
    ("Crowd", "LGBTQ+ friendly"): "crowd_lgbtq_friendly",
    ("Crowd", "Tourists"): "crowd_tourists",
    ("Crowd", "Transgender safespace"): "crowd_transgender_safespace",
    ("Pets", "Dogs allowed"): "dogs_allowed",
    ("Children", "Good for kids"): "good_for_kids",
    ("Highlights", "Bar games"): "bar_games",
    ("Highlights", "Fireplace"): "fireplace",
    ("Highlights", "Live music"): "live_music",
    ("Highlights", "Rooftop seating"): "rooftop_seating",
    ("Highlights", "Sports"): "sports",
    ("Highlights", "Trivia night"): "trivia_night",
}
SERVES_MAP = {"serves_beer": "Beer", "serves_wine": "Wine", "serves_cocktails": "Cocktails"}
ALCOHOL_OFFERINGS = ("Alcohol", "Beer", "Wine", "Cocktails", "Hard liquor")


def lower_list(xs):
    return [str(x).lower() for x in (xs or [])]


def categories(r):
    cats = lower_list(r.get("categories"))
    prim = (r.get("categoryName") or "").lower()
    if prim and prim not in cats:
        cats.append(prim)
    return cats


def tag_titles(r):
    return {str(t.get("title", "")).lower() for t in (r.get("reviewsTags") or [])}


def info_flags(r):
    """Set of (group, key) pairs that are true in additionalInfo."""
    out = set()
    for group, items in (r.get("additionalInfo") or {}).items():
        for item in items or []:
            for k, v in (item or {}).items():
                if v is True:
                    out.add((group, k))
    return out


def google_outdoor(r):
    return any(k == "Outdoor seating" for _, k in info_flags(r))


def offering(r, key):
    return ("Offerings", key) in info_flags(r)


def alcohol_offerings(r):
    return any(offering(r, k) for k in ALCOHOL_OFFERINGS)


def outdoor_tags(r):
    """[{title, capped, raw_count}] in reviewsTags order, and the summed score."""
    tags = []
    for t in r.get("reviewsTags") or []:
        title = str(t.get("title", ""))
        cap = OUTDOOR_TAG_CAPS.get(title.lower())
        if cap is None:
            continue
        n = int(t.get("count") or 0)
        tags.append({"title": title, "capped": min(n, cap), "raw_count": n})
    return tags, sum(t["capped"] for t in tags)


def derive(r, classification, presume_alcohol=None, editorial=None):
    """Everything Sunny derives from one scraped record.

    presume_alcohol: name of a market presumption that counts as passing the drinks
      test for qualification (serves_* stay as Google reported them).
    editorial: Sunny's own knowledge for this venue, e.g. {"outdoor_seating": True};
      written as an 'editorial' attribute, never mixed up with Google's.
    """
    editorial = editorial or {}
    tags, score = outdoor_tags(r)
    gos = google_outdoor(r)
    d = {
        "outdoor_evidence_tags": tags or None,
        "outdoor_evidence_score": score,
        "popular_times": r.get("popularTimesHistogram") or None,
        "rating": r.get("totalScore"),
        "review_count": r.get("reviewsCount"),
        "details": {},
        "attributes": [],
    }
    if classification != "pub":
        return d
    ed_outdoor = editorial.get("outdoor_seating") is True
    outdoor = True if (gos or score > 0 or ed_outdoor) else None   # never False: missing = unknown
    det = {"outdoor_seating": outdoor}
    for col, key in SERVES_MAP.items():
        det[col] = True if offering(r, key) else None
    alcohol = any(det[c] for c in SERVES_MAP) or bool(presume_alcohol)
    # Same rule as qualifyVenueFromEnrichment() in app.js, which never sees false here.
    det["qualification_status"] = "confirmed" if (outdoor and alcohol) else "unknown_after_enrichment"
    d["details"] = det
    attrs = []
    if ed_outdoor:
        # Sunny's own knowledge outranks the scrape; keep the scrape's score as evidence.
        attrs.append(("outdoor_seating", "confirmed", "editorial", score))
    elif gos and score > 0:
        attrs.append(("outdoor_seating", "confirmed", "google_attribute", score))
    elif gos:
        attrs.append(("outdoor_seating", "candidate", "google_attribute", score))
    elif score > 0:
        attrs.append(("outdoor_seating", "candidate", "review_tags", score))
    for gk in sorted(info_flags(r)):
        name = ATTRIBUTE_MAP.get(gk)
        if name:
            attrs.append((name, "candidate", "google_attribute", 0))
    d["attributes"] = [
        {"attribute": a, "value": True, "status": s, "source": src, "evidence_score": sc}
        for a, s, src, sc in attrs
    ]
    return d


# ---------------------------------------------------------------------------
# Market config and the rule engine
# ---------------------------------------------------------------------------
def load_market(name):
    path = os.path.join(MARKETS_DIR, f"{name}.json")
    if not os.path.exists(path):
        sys.exit(f"Unknown market '{name}' (no {path})")
    with open(path) as f:
        cfg = json.load(f)
    if "rules_from" in cfg:   # share one rule set between markets (Dublin/London)
        base = load_market(cfg["rules_from"])
        for k in ("lists", "rules", "evidence"):
            cfg.setdefault(k, base.get(k))
    cfg["name"] = name
    return cfg


def resolve(value, lists):
    """A list in a rule can be inline or "@name" referring to cfg['lists']."""
    if isinstance(value, str) and value.startswith("@"):
        return lists[value[1:]]
    if isinstance(value, list):
        out = []
        for v in value:
            out.extend(resolve(v, lists) if isinstance(v, str) and v.startswith("@") else [v])
        return out
    return value


def metres(a, b):
    la, lb = a.get("location") or {}, b.get("location") or {}
    if not all(isinstance(x.get(k), (int, float)) for x in (la, lb) for k in ("lat", "lng")):
        return float("inf")
    dy = (la["lat"] - lb["lat"]) * 111_000
    dx = (la["lng"] - lb["lng"]) * 111_000 * math.cos(math.radians(la["lat"]))
    return math.hypot(dx, dy)


def norm_street(s):
    return re.sub(r"\s+", " ", (s or "").lower()).strip()


class Ctx:
    """Per-run context for rules that look at other records (e.g. club bistros)."""

    def __init__(self, records, cfg):
        self.records = records
        self.cfg = cfg


def check(cond, r, cfg, ctx):
    lists = cfg.get("lists", {})
    cats = categories(r)
    catset = set(cats)
    prim = (r.get("categoryName") or "").lower()
    name = (r.get("title") or "").lower()
    for key, val in cond.items():
        # JSON objects can't repeat a key, so "any_2", "not_2"... are further any/not groups.
        if key == "any" or key.startswith("any_"):
            if not any(check(c, r, cfg, ctx) for c in val):
                return False
        elif key == "not" or key.startswith("not_"):
            if check(val, r, cfg, ctx):
                return False
        elif key == "permanently_closed":
            if bool(r.get("permanentlyClosed")) != val:
                return False
        elif key == "primary_in":
            if prim not in set(resolve(val, lists)):
                return False
        elif key == "primary_contains":
            if not any(s in prim for s in resolve(val, lists)):
                return False
        elif key == "categories_any":
            if not catset & set(resolve(val, lists)):
                return False
        elif key == "categories_contains_any":
            subs, ignore = resolve(val["substrings"], lists), set(resolve(val.get("ignore", []), lists))
            if not any(any(s in c for s in subs) for c in cats if c not in ignore):
                return False
        elif key == "categories_subset_of":
            if not cats or not catset <= set(resolve(val, lists)):
                return False
        elif key == "categories_all_contain":
            subs = resolve(val, lists)
            if not cats or not all(any(s in c for s in subs) for c in cats):
                return False
        elif key == "name_regex":
            if not re.search(val, name):
                return False
        elif key == "address_regex":
            if not re.search(val, (r.get("address") or "").lower()):
                return False
        elif key == "tags_any":
            if not tag_titles(r) & set(resolve(val, lists)):
                return False
        elif key == "alcohol_offerings":
            if alcohol_offerings(r) != val:
                return False
        elif key == "outdoor_evidence":
            if (google_outdoor(r) or outdoor_tags(r)[1] > 0) != val:
                return False
        elif key == "near_category":
            targets = set(resolve(val["categories"], lists))
            limit = val.get("metres", 60)
            same = val.get("same_street", True)
            hit = False
            # Records with no address carry placeholder coordinates shared by many
            # unrelated listings, so they are never "near" anything.
            for o in ([] if not r.get("address") else ctx.records):
                if o is r or not o.get("address") or not set(categories(o)) & targets:
                    continue
                if metres(r, o) <= limit or (same and norm_street(r.get("street")) and
                                             norm_street(r.get("street")) == norm_street(o.get("street"))):
                    hit = True
                    break
            if not hit:
                return False
        else:
            raise ValueError(f"Unknown rule condition '{key}'")
    return True


def classify(r, cfg, ctx):
    """Return (bucket, rule_name). Overrides win, then rules in order."""
    ov = (cfg.get("overrides") or {}).get(r.get("placeId"))
    if ov:
        return ov["bucket"], ov.get("rule", "manual_override")
    for rule in cfg["rules"]:
        if check(rule.get("when", {}), r, cfg, ctx):
            return rule["bucket"], rule["name"]
    return cfg.get("default_bucket", "EXCLUDE"), "default"


# ---------------------------------------------------------------------------
# Input
# ---------------------------------------------------------------------------
def load_inputs(paths):
    """De-duplicate on placeId; keep the first record and note every search term."""
    recs, terms = {}, collections.defaultdict(list)
    total = 0
    for p in paths:
        with open(p) as f:
            data = json.load(f)
        for r in data:
            total += 1
            pid = r.get("placeId")
            if not pid:
                continue
            if r.get("searchString") and r["searchString"] not in terms[pid]:
                terms[pid].append(r["searchString"])
            recs.setdefault(pid, r)
    return recs, terms, total


def run_classify(cfg, recs):
    ctx = Ctx(list(recs.values()), cfg)
    return {pid: classify(r, cfg, ctx) for pid, r in recs.items()}


def presumptions(cfg, recs):
    """place_id -> name of the drinks-test presumption that applies, per market config.

    club_suburb_name: a venue named exactly "Club <suburb>" (e.g. Club Charlestown),
    the usual branding of a licensed RSL/bowls club. The suburb list is every `city`
    in the input, so it works for any market.
    """
    out = {}
    # Clubs approved by hand as passing the drinks test (still need outdoor evidence).
    for pid in (cfg.get("presume_alcohol_place_ids") or {}):
        if pid in recs:
            out[pid] = "manual_approve_drinks"
    if cfg.get("presume_alcohol_club_suburb"):
        suburbs = {(r.get("city") or "").strip().lower() for r in recs.values() if r.get("city")}
        for pid, r in recs.items():
            mm = re.match(r"^club\s+(.+?)\s*$", (r.get("title") or "").strip().lower())
            if mm and mm.group(1) in suburbs:
                out[pid] = "club_suburb_name"
    return out


# ---------------------------------------------------------------------------
# Supabase REST (service key; never used from the browser)
# ---------------------------------------------------------------------------
class Rest:
    def __init__(self):
        self.base = os.environ.get("SUPABASE_URL", "https://ivylljoqjswkuyrpevmg.supabase.co").rstrip("/") + "/rest/v1"
        key = os.environ.get("SUPABASE_SERVICE_KEY")
        if not key:
            sys.exit("Set SUPABASE_SERVICE_KEY (any placeholder where the proxy injects it).")
        self.headers = {"apikey": key, "Content-Type": "application/json"}

    def req(self, method, path, body=None, prefer=None):
        h = dict(self.headers)
        if prefer:
            h["Prefer"] = prefer
        data = json.dumps(body).encode() if body is not None else None
        rq = urllib.request.Request(self.base + path, data=data, method=method, headers=h)
        try:
            with urllib.request.urlopen(rq, timeout=120) as resp:
                txt = resp.read().decode()
                return json.loads(txt) if txt else None
        except urllib.error.HTTPError as e:
            sys.exit(f"{method} {path[:120]} failed: {e.code} {e.read().decode()[:500]}")

    def select_all(self, table, select, filt=""):
        out, off = [], 0
        while True:
            q = f"/{table}?select={select}{filt}&order=place_id&offset={off}&limit=1000"
            page = self.req("GET", q)
            out.extend(page)
            if len(page) < 1000:
                return out
            off += 1000

    def select_in(self, table, select, ids):
        out = []
        ids = sorted(ids)
        for i in range(0, len(ids), 100):
            chunk = ",".join(f'"{x}"' for x in ids[i:i + 100])
            out.extend(self.req("GET", f"/{table}?select={select}&place_id=in.({urllib.parse.quote(chunk)})"))
        return out


# ---------------------------------------------------------------------------
# Building the writes
# ---------------------------------------------------------------------------
EPOCH = "1970-01-01T00:00:00+00:00"


def same_instant(a, b):
    """True when two ISO timestamps ('...Z' from Apify, '+00:00' from Postgres) match."""
    try:
        p = lambda s: dt.datetime.fromisoformat(s.replace("Z", "+00:00"))
        return abs((p(a) - p(b)).total_seconds()) < 0.001
    except (TypeError, ValueError):
        return a == b


def build_plan(cfg, recs, terms, out, existing_details, existing_attrs):
    """Rows to write, without touching anything an existing row already owns."""
    excluded_q = cfg["excluded_qualification_status"]
    presumed = presumptions(cfg, recs)
    editorial_all = cfg.get("editorial") or {}
    new_details, patches, enrich, attrs, skipped_attrs = [], [], [], [], []
    for pid, r in recs.items():
        bucket, rule = out[pid]
        cls = BUCKET_TO_CLASSIFICATION[bucket]
        ed = {k: v for k, v in (editorial_all.get(pid) or {}).items() if k != "note"}
        d = derive(r, cls, presume_alcohol=presumed.get(pid), editorial=ed)
        raw = dict(r)
        raw["_sunny"] = {"market": cfg["name"], "bucket": bucket, "rule": rule,
                         "search_strings": terms.get(pid, []), "loader_version": LOADER_VERSION}
        if presumed.get(pid):
            raw["_sunny"]["alcohol_presumed"] = presumed[pid]
        if ed:
            raw["_sunny"]["editorial"] = editorial_all[pid]
        enrich.append({
            "place_id": pid, "source": SOURCE, "scraped_at": r["scrapedAt"], "raw": raw,
            "popular_times": d["popular_times"], "outdoor_evidence_score": d["outdoor_evidence_score"],
            "outdoor_evidence_tags": d["outdoor_evidence_tags"], "rating": d["rating"],
            "review_count": d["review_count"], "classification": cls,
        })
        # Enrichment-owned venue_details columns. True or a status only; never null/false.
        owned = {"city": r.get("city"), "last_enriched_at": r["scrapedAt"], "enrichment_source": SOURCE}
        if cls == "pub":
            for k, v in d["details"].items():
                if v is not None:
                    owned[k] = v
            owned.setdefault("qualification_status", "unknown_after_enrichment")
        elif cls == "review":
            owned["qualification_status"] = "unknown_after_enrichment"
        else:
            owned["qualification_status"] = excluded_q
        ex = existing_details.get(pid)
        if ex is None:
            row = {"place_id": pid, "name": r.get("title"), "fetched_at": EPOCH}
            row.update({k: v for k, v in owned.items() if v is not None})
            new_details.append(row)
        else:
            patch = {}
            for k, v in owned.items():
                if v is None:
                    continue
                cur = ex.get(k)
                if k == "qualification_status":
                    # Don't overrule a Places API verdict or a confirmation from elsewhere.
                    # Values this loader set itself (unknown, or the market's excluded
                    # status on an Apify-enriched row) may be updated by a re-run.
                    ours = cur in (None, "", "unknown_after_enrichment") or (
                        cur in (excluded_q, "confirmed") and ex.get("enrichment_source") == SOURCE)
                    if not ours:
                        continue
                elif k in ("outdoor_seating",) + tuple(SERVES_MAP):
                    if cur is not None:          # keep Google's own answer, incl. false
                        continue
                elif k == "city" and cur:
                    continue
                elif k == "last_enriched_at" and cur and same_instant(cur, v):
                    continue
                if cur != v:
                    patch[k] = v
            if patch:
                patches.append({"place_id": pid, **patch})
        for a in d["attributes"]:
            cur = existing_attrs.get((pid, a["attribute"]))
            # Never overwrite user/editorial rows or rows with votes (unless this run
            # is itself writing the editorial value from the market config).
            if cur and ((cur["source"] in ("user", "editorial") and a["source"] != "editorial")
                        or cur["confirm_count"] or cur["reject_count"]):
                skipped_attrs.append((pid, a["attribute"], cur["source"]))
                continue
            attrs.append({"place_id": pid, **a})
    return new_details, patches, enrich, attrs, skipped_attrs


def post_batches(rest, table, rows, on_conflict, resolution, batch):
    # PostgREST bulk inserts need the same keys in every object of one request.
    groups = collections.defaultdict(list)
    for row in rows:
        groups[tuple(sorted(row))].append(row)
    n = 0
    for keys, grp in groups.items():
        for i in range(0, len(grp), batch):
            chunk = grp[i:i + batch]
            rest.req("POST", f"/{table}?on_conflict={on_conflict}&columns={','.join(keys)}", chunk,
                     prefer=f"resolution={resolution},return=minimal")
            n += len(chunk)
    return n


# ---------------------------------------------------------------------------
# Commands
# ---------------------------------------------------------------------------
def summary_lines(cfg, recs, out, terms, total):
    by_bucket = collections.Counter(b for b, _ in out.values())
    by_rule = collections.Counter(out.values())
    lines = [f"# {cfg.get('label', cfg['name'])} — Apify classification ({LOADER_VERSION})", "",
             f"Input records: {total}; unique placeId: {len(recs)}", "",
             "| Bucket | Classification | n |", "|---|---|---|"]
    for b in ("KEEP", "REVIEW", "EXCLUDE"):
        lines.append(f"| {b} | {BUCKET_TO_CLASSIFICATION[b]} | {by_bucket[b]} |")
    lines += ["", "| Bucket | Rule | n |", "|---|---|---|"]
    for (b, rule), n in sorted(by_rule.items()):
        lines.append(f"| {b} | {rule} | {n} |")
    for b in ("KEEP", "REVIEW", "EXCLUDE"):
        lines += ["", f"## {b}", "", "| Name | Rule | Categories | Suburb | Outdoor evidence |", "|---|---|---|---|---|"]
        for pid, (bb, rule) in sorted(out.items(), key=lambda kv: (kv[1][1], recs[kv[0]].get("title") or "")):
            if bb != b:
                continue
            r = recs[pid]
            _, sc = outdoor_tags(r)
            ev = ("Google" if google_outdoor(r) else "") + (f" tags {sc}" if sc else "")
            cats = "; ".join((r.get("categories") or [])[:3]).replace("|", "/")
            lines.append(f"| {(r.get('title') or '').replace('|', '/')} | {rule} | {cats} | {r.get('city') or ''} | {ev.strip() or '—'} |")
    return lines


def cmd_classify(a):
    cfg = load_market(a.market)
    recs, terms, total = load_inputs(a.input)
    out = run_classify(cfg, recs)
    lines = summary_lines(cfg, recs, out, terms, total)
    if a.report:
        with open(a.report, "w") as f:
            f.write("\n".join(lines) + "\n")
        print(f"Report written to {a.report}")
    print("\n".join(lines[:4 + 3 + 3 + len(set(out.values())) + 3]))


def market_of(raw, markets):
    loc = raw.get("location") or {}
    for m in markets:
        cc = raw.get("countryCode")
        if cc and cc in m.get("country_codes", []):
            return m["name"]
    for m in markets:
        s, w, n, e = m["bbox"]
        if s <= loc.get("lat", 999) <= n and w <= loc.get("lng", 999) <= e:
            return m["name"]
    return None


def cmd_verify_history(a):
    """Re-derive every stored row for a market from its stored raw; report differences."""
    cfg = load_market(a.market)
    rd = lambda n: [json.loads(l) for l in open(os.path.join(a.dump, n))]
    enr = [e for e in rd("enrichment.jsonl") if e["source"] == SOURCE]
    others = [load_market(m) for m in cfg.get("verify_alongside", [])]
    enr = [e for e in enr if market_of(e["raw"], [cfg] + others) == cfg["name"]]
    ids = {e["place_id"] for e in enr}
    attrs = collections.defaultdict(dict)
    for x in rd("attributes.jsonl"):
        if x["place_id"] in ids:
            attrs[x["place_id"]][x["attribute"]] = x
    det = {x["place_id"]: x for x in rd("details.jsonl") if x["place_id"] in ids}
    recs = {e["place_id"]: e["raw"] for e in enr}
    out = run_classify(cfg, recs)
    # Venues whose attribute rows the Aug 2026 import never wrote ("*" = none at all).
    missing = cfg.get("historical_missing_attributes", {})
    diffs = collections.defaultdict(list)
    for e in enr:
        pid, r = e["place_id"], e["raw"]
        cls = BUCKET_TO_CLASSIFICATION[out[pid][0]]
        if cls != e["classification"]:
            diffs["classification"].append((r.get("title"), e["classification"], cls, out[pid][1]))
        d = derive(r, cls)
        for k in ("outdoor_evidence_score", "outdoor_evidence_tags", "popular_times", "review_count"):
            if d[k] != e[k]:
                diffs[k].append((r.get("title"), e[k], d[k]))
        if (d["rating"] is None) != (e["rating"] is None) or (d["rating"] is not None and abs(float(e["rating"]) - d["rating"]) > 0.051):
            diffs["rating"].append((r.get("title"), e["rating"], d["rating"]))
        if e["scraped_at"][:19] != r["scrapedAt"][:19]:
            diffs["scraped_at"].append((r.get("title"), e["scraped_at"], r["scrapedAt"]))
        gone = missing.get(pid, [])
        want = {x["attribute"]: x for x in d["attributes"] if "*" not in gone and x["attribute"] not in gone}
        have = attrs.get(pid, {})
        for name in set(want) | set(have):
            w, h = want.get(name), have.get(name)
            if not w or not h or (w["status"], w["source"], w["evidence_score"]) != (h["status"], h["source"], h["evidence_score"]):
                diffs["attributes"].append((r.get("title"), name, w and (w["status"], w["source"], w["evidence_score"]),
                                            h and (h["status"], h["source"], h["evidence_score"])))
        row = det.get(pid)
        if row is None:
            diffs["venue_details_missing"].append(r.get("title"))
        elif cls == "pub":
            for k, v in d["details"].items():
                if row.get(k) != v:
                    diffs[f"venue_details.{k}"].append((r.get("title"), row.get(k), v))
    print(f"{cfg['name']}: {len(enr)} stored rows checked; overrides {len(cfg.get('overrides') or {})}; "
          f"historical missing-attribute venues {len(missing)}")
    if not diffs:
        print("REPRODUCED EXACTLY: classification, score, tags, popular_times, rating, review_count, "
              "scraped_at, attributes and pub-derived venue_details fields.")
        return 0
    for k, v in diffs.items():
        print(f"  {k}: {len(v)} differences, e.g. {v[:5]}")
    return 1


def cmd_dump(a):
    rest = Rest()
    os.makedirs(a.out, exist_ok=True)
    for table, sel in (("venue_enrichment", "*"), ("venue_attributes", "*"),
                       ("venue_details", "place_id,name,city,qualification_status,outdoor_seating,serves_beer,"
                                         "serves_wine,serves_cocktails,last_enriched_at,enrichment_source,fetched_at")):
        rows = rest.select_all(table, sel)
        with open(os.path.join(a.out, {"venue_enrichment": "enrichment.jsonl", "venue_attributes": "attributes.jsonl",
                                       "venue_details": "details.jsonl"}[table]), "w") as f:
            for row in rows:
                f.write(json.dumps(row) + "\n")
        print(table, len(rows))


def cmd_write(a):
    cfg = load_market(a.market)
    if not cfg.get("write_enabled"):
        sys.exit(f"Market '{cfg['name']}' is not write-enabled (its rows are historical). Nothing written.")
    recs, terms, total = load_inputs(a.input)
    out = run_classify(cfg, recs)
    rest = Rest()
    ids = list(recs)
    ex_det = {x["place_id"]: x for x in rest.select_in(
        "venue_details", "place_id,name,city,qualification_status,outdoor_seating,serves_beer,serves_wine,"
                         "serves_cocktails,last_enriched_at,enrichment_source,fetched_at", ids)}
    ex_attr = {(x["place_id"], x["attribute"]): x for x in rest.select_in("venue_attributes", "*", ids)}
    ex_enr = {(x["place_id"], x["scraped_at"][:19]): x for x in
              rest.select_in("venue_enrichment", "place_id,scraped_at,classification,raw->_sunny", ids)}
    new_details, patches, enrich, attrs, skipped = build_plan(cfg, recs, terms, out, ex_det, ex_attr)
    enrich_new = [e for e in enrich if (e["place_id"], e["scraped_at"][:19]) not in ex_enr]
    # Re-runs refresh this market's own rows for the same scrape (rules/editorial may
    # have changed). Rows written by anything else are never touched.
    enrich_upd = []
    for e in enrich:
        old = ex_enr.get((e["place_id"], e["scraped_at"][:19]))
        if old is None:
            continue
        if (old.get("_sunny") or {}).get("market") != cfg["name"]:
            sys.exit(f"{e['place_id']} has a venue_enrichment row from another loader; refusing to overwrite.")
        if old["classification"] == "pub" and e["classification"] != "pub":
            sys.exit(f"{recs[e['place_id']].get('title')} would drop from pub to {e['classification']}; "
                     "that needs its outdoor/attribute rows unwound by hand. Nothing written.")
        if old["classification"] != e["classification"] or old.get("_sunny") != e["raw"]["_sunny"]:
            enrich_upd.append(e)
    print(f"Market {cfg['name']}: {total} input records, {len(recs)} unique")
    print("Buckets:", dict(collections.Counter(b for b, _ in out.values())))
    print(f"venue_details: {len(new_details)} new seed rows (fetched_at epoch), {len(patches)} existing rows patched "
          f"(enrichment-owned columns only), {len(ex_det)} already present")
    print(f"venue_enrichment: {len(enrich_new)} new rows, {len(enrich_upd)} refreshed "
          f"({len(enrich) - len(enrich_new) - len(enrich_upd)} unchanged)")
    for e in enrich_upd:
        print(f"   refresh: {recs[e['place_id']].get('title')} -> {e['classification']} / {e['raw']['_sunny']['rule']}"
              + (f" / alcohol presumed ({e['raw']['_sunny']['alcohol_presumed']})" if e['raw']['_sunny'].get('alcohol_presumed') else "")
              + (" / editorial" if e['raw']['_sunny'].get('editorial') else ""))
    for p in patches:
        print(f"   patch venue_details: {recs[p['place_id']].get('title')}: "
              f"{ {k: v for k, v in p.items() if k not in ('place_id', 'city', 'last_enriched_at', 'enrichment_source')} }")
    print(f"venue_attributes: {len(attrs)} upserts, {len(skipped)} skipped (user/editorial/voted)")
    if not a.execute:
        print("Dry run: nothing written. Re-run with --execute to write.")
        return
    n1 = post_batches(rest, "venue_details", new_details, "place_id", "ignore-duplicates", 200)
    for p in patches:
        pid = p.pop("place_id")
        rest.req("PATCH", f"/venue_details?place_id=eq.{urllib.parse.quote(pid)}", p, prefer="return=minimal")
    n2 = post_batches(rest, "venue_enrichment", enrich_new, "place_id,source,scraped_at", "ignore-duplicates", 25)
    post_batches(rest, "venue_enrichment", enrich_upd, "place_id,source,scraped_at", "merge-duplicates", 25)
    n3 = post_batches(rest, "venue_attributes", attrs, "place_id,attribute", "merge-duplicates", 500)
    print(f"Written: venue_details +{n1} (patched {len(patches)}), venue_enrichment +{n2} "
          f"(refreshed {len(enrich_upd)}), venue_attributes {n3} upserted")


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    c = sub.add_parser("classify"); c.add_argument("--market", required=True); c.add_argument("--input", nargs="+", required=True); c.add_argument("--report")
    v = sub.add_parser("verify-history"); v.add_argument("--market", required=True); v.add_argument("--dump", required=True)
    d = sub.add_parser("dump"); d.add_argument("--out", required=True)
    w = sub.add_parser("write"); w.add_argument("--market", required=True); w.add_argument("--input", nargs="+", required=True); w.add_argument("--execute", action="store_true")
    a = p.parse_args(argv)
    return {"classify": cmd_classify, "verify-history": cmd_verify_history, "dump": cmd_dump, "write": cmd_write}[a.cmd](a) or 0


if __name__ == "__main__":
    sys.exit(main())
