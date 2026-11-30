"""Unit tests for the Apify loader. Run: python3 -m unittest tools/enrichment/test_apify_import.py"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import apify_import as m  # noqa: E402


def rec(pid="p1", title="Test", cats=("Pub",), tags=(), info=None, **kw):
    r = {"placeId": pid, "title": title, "categories": list(cats), "categoryName": cats[0] if cats else None,
         "reviewsTags": [{"title": t, "count": n} for t, n in tags], "additionalInfo": info or {},
         "scrapedAt": "2026-11-18T17:00:00.000Z", "address": "1 Test St, Newcastle NSW 2300",
         "street": "1 Test St", "location": {"lat": -32.93, "lng": 151.78}, "city": "Newcastle"}
    r.update(kw)
    return r


OUTDOOR = {"Service options": [{"Outdoor seating": True}]}
BEER = {"Offerings": [{"Beer": True}]}


class Scoring(unittest.TestCase):
    def test_caps_and_order(self):
        tags, score = m.outdoor_tags(rec(tags=[("garden", 79), ("friendly staff", 40), ("beer garden", 151)]))
        self.assertEqual([t["title"] for t in tags], ["garden", "beer garden"])
        self.assertEqual(score, 15 + 60)

    def test_missing_outdoor_is_null_never_false(self):
        d = m.derive(rec(info=BEER), "pub")
        self.assertIsNone(d["details"]["outdoor_seating"])
        self.assertEqual(d["details"]["qualification_status"], "unknown_after_enrichment")
        self.assertFalse(any(a["attribute"] == "outdoor_seating" for a in d["attributes"]))

    def test_outdoor_statuses(self):
        both = m.derive(rec(info={**OUTDOOR, **BEER}, tags=[("terrace", 4)]), "pub")
        self.assertEqual(both["details"]["qualification_status"], "confirmed")
        self.assertIn(("outdoor_seating", "confirmed", "google_attribute", 4),
                      [(a["attribute"], a["status"], a["source"], a["evidence_score"]) for a in both["attributes"]])
        tags_only = m.derive(rec(tags=[("courtyard", 3)]), "pub")
        self.assertEqual(tags_only["attributes"][0]["source"], "review_tags")
        self.assertTrue(tags_only["details"]["outdoor_seating"])

    def test_non_pub_gets_no_derived_writes(self):
        d = m.derive(rec(info={**OUTDOOR, **BEER}), "review")
        self.assertEqual(d["details"], {})
        self.assertEqual(d["attributes"], [])


class NewcastleRules(unittest.TestCase):
    def setUp(self):
        self.cfg = m.load_market("newcastle_nsw")
        self.cfg["overrides"] = {}

    def cls(self, *records):
        out = m.run_classify(self.cfg, {r["placeId"]: r for r in records})
        return {pid: v for pid, v in out.items()}

    def test_first_match_wins(self):
        out = self.cls(rec("a", "Bottle Shop", cats=("Liquor store", "Pub")),
                       rec("b", "Hamilton Station Hotel", cats=("Pub", "Hotel")),
                       rec("c", "Dan Murphy's", cats=("Liquor store",)))
        self.assertEqual(out["a"], ("REVIEW", "bar_category_but_primary_liquor_motel_wedding"))
        self.assertEqual(out["b"], ("KEEP", "pub_bar_category"))
        self.assertEqual(out["c"], ("EXCLUDE", "liquor_store_no_bar"))

    def test_clubs(self):
        out = self.cls(rec("a", "Stockton RSL Club, Douglas St", cats=("Bus stop",)),
                       rec("b", "Toronto RSL Sub-branch", cats=("Association / Organization",)),
                       rec("c", "Valentine Bowling Club", cats=("Lawn bowls club",)),
                       rec("d", "Wallsend Ladies Probus Club", cats=("Social club",)))
        self.assertEqual(out["a"][0], "EXCLUDE")
        self.assertEqual(out["b"], ("REVIEW", "rsl_sub_branch_or_org"))
        self.assertEqual(out["c"][0], "KEEP")
        self.assertEqual(out["d"], ("EXCLUDE", "non_licensed_club"))

    def test_restaurant_needs_alcohol_and_outdoor(self):
        out = self.cls(rec("a", "Signal Box", cats=("Restaurant",), info={**OUTDOOR, **BEER}, location={"lat": -32.9, "lng": 151.7}),
                       rec("b", "Scratchleys", cats=("Seafood restaurant",), info=BEER, location={"lat": -32.91, "lng": 151.71}),
                       rec("c", "Pie Shop", cats=("Pie shop", "Cafe"), location={"lat": -32.92, "lng": 151.72}))
        self.assertEqual(out["a"], ("KEEP", "restaurant_cafe_alcohol_and_outdoor"))
        self.assertEqual(out["b"], ("REVIEW", "restaurant_cafe_alcohol_no_outdoor"))
        self.assertEqual(out["c"], ("EXCLUDE", "food_venue_no_alcohol_evidence"))

    def test_club_bistro_held_for_review(self):
        club = rec("club", "Kahibah Sports Club", cats=("Sports club", "Bar"), street="63 Kenibea Ave")
        bistro = rec("bis", "Urban Bistro", cats=("Bistro",), info={**OUTDOOR, **BEER}, street="63 Kenibea Ave",
                     location={"lat": -32.931, "lng": 151.781})
        far = rec("far", "Urban Bistro 2", cats=("Bistro",), info={**OUTDOOR, **BEER}, street="9 Other St",
                  location={"lat": -32.95, "lng": 151.80})
        out = self.cls(club, bistro, far)
        self.assertEqual(out["bis"], ("REVIEW", "club_bistro_separate_listing"))
        self.assertEqual(out["far"], ("KEEP", "restaurant_cafe_alcohol_and_outdoor"))


class Plan(unittest.TestCase):
    def test_existing_rows_keep_cache_and_google_answers(self):
        cfg = m.load_market("newcastle_nsw")
        r = rec("x", "The Lot", cats=("Bar",), info={**OUTDOOR, **BEER})
        existing = {"x": {"place_id": "x", "name": "The Lot - Smokehouse", "city": None, "qualification_status": "rejected_no_outdoor",
                          "outdoor_seating": False, "serves_beer": None, "fetched_at": "2026-10-09T00:00:00Z"}}
        new, patches, *_ = m.build_plan(cfg, {"x": r}, {}, {"x": ("KEEP", "pub_bar_category")}, existing, {})
        self.assertEqual(new, [])
        p = patches[0]
        self.assertNotIn("outdoor_seating", p)           # Google's false wins
        self.assertNotIn("qualification_status", p)      # Places API verdict kept
        self.assertNotIn("name", p)
        self.assertNotIn("fetched_at", p)
        self.assertTrue(p["serves_beer"])

    def test_new_rows(self):
        cfg = m.load_market("newcastle_nsw")
        rs = {"k": rec("k", "Pub A", cats=("Pub",)), "e": rec("e", "Motel", cats=("Motel",))}
        new, *_ = m.build_plan(cfg, rs, {}, {"k": ("KEEP", "r"), "e": ("EXCLUDE", "r")}, {}, {})
        by = {n["place_id"]: n for n in new}
        self.assertEqual(by["k"]["fetched_at"], m.EPOCH)
        self.assertNotIn("outdoor_seating", by["k"])     # unknown stays null
        self.assertEqual(by["e"]["qualification_status"], "rejected_not_eligible")

    def test_club_suburb_passes_drinks_test_but_still_needs_outdoor(self):
        cfg = m.load_market("newcastle_nsw")
        rs = {"a": rec("a", "Club Charlestown", cats=("Bowling club",), tags=[("courtyard", 4)], city="Charlestown"),
              "b": rec("b", "Club Redhead", cats=("Lawn bowls club",), city="Redhead"),
              "c": rec("c", "Club Catalina RMBC", cats=("Lawn bowls club",), tags=[("courtyard", 4)], city="Rathmines")}
        self.assertEqual(m.presumptions(cfg, rs), {"a": "club_suburb_name", "b": "club_suburb_name"})
        new, *_ = m.build_plan(cfg, rs, {}, {k: ("KEEP", "r") for k in rs}, {}, {})
        by = {n["place_id"]: n for n in new}
        self.assertEqual(by["a"]["qualification_status"], "confirmed")
        self.assertNotIn("serves_beer", by["a"])                      # Google's data not invented
        self.assertEqual(by["b"]["qualification_status"], "unknown_after_enrichment")  # no outdoor evidence
        self.assertEqual(by["c"]["qualification_status"], "unknown_after_enrichment")  # not "Club <suburb>"

    def test_night_club_excluded_unless_bar(self):
        cfg = m.load_market("newcastle_nsw")
        cfg["overrides"] = {}
        out = m.run_classify(cfg, {"a": rec("a", "King Street", cats=("Live music venue", "Night club")),
                                   "b": rec("b", "The Underground", cats=("Bar", "Night club"))})
        self.assertEqual(out["a"], ("EXCLUDE", "night_club"))
        self.assertEqual(out["b"], ("KEEP", "pub_bar_category"))

    def test_editorial_outdoor(self):
        d = m.derive(rec(cats=("Brewery",), info=BEER), "pub", editorial={"outdoor_seating": True})
        self.assertTrue(d["details"]["outdoor_seating"])
        self.assertEqual(d["details"]["qualification_status"], "confirmed")
        self.assertEqual([(a["attribute"], a["status"], a["source"]) for a in d["attributes"]],
                         [("outdoor_seating", "confirmed", "editorial")])

    def test_historical_markets_not_writable(self):
        for name in ("dublin", "london"):
            self.assertFalse(m.load_market(name).get("write_enabled"))


if __name__ == "__main__":
    unittest.main()
