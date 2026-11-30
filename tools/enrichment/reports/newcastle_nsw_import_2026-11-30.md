# Newcastle NSW Apify import — verification (30 Nov 2026)

**Source files** (scraped 18 Nov 2026):
- "pub" and "bar": 739 records.
- "bowling club" and "RSL club": 80 records.

That is 819 records, or **774 unique `placeId`s**. 45 venues appeared under more than one search term. The full per-venue classification is in `newcastle_nsw_classification_2026-11-30.md`.

## Buckets

| Bucket | Classification | n |
|---|---|---|
| KEEP | pub | 302 |
| REVIEW | review | 69 |
| EXCLUDE | non_pub (+ `rejected_not_eligible`) | 403 |

## Newcastle rows, before → after

| Table | Before | After |
|---|---|---|
| venue_details | 75 (app cache rows) | 774 (+699 seeded with `fetched_at` = epoch; 75 patched, enrichment-owned columns only) |
| venue_enrichment | 0 | 774 |
| venue_attributes | 0 | 1,644 |

- **Outdoor seating:**
  - 167 KEEP venues have `outdoor_seating = true`. Of those, 63 are confirmed by both Google and tags, 89 have the Google attribute only, and 15 have tag evidence only.
  - The other 135 KEEP venues stay **null (unknown)**.
  - No Newcastle row has `outdoor_seating = false`.
- **Attributes on non-pub rows:** none.
- **The 75 existing rows:** they kept their name, hours, photos and `fetched_at`.

## Dublin / London unchanged

| | Before | After |
|---|---|---|
| venue_enrichment IE / GB / no country | 496 / 796 / 8 | 496 / 796 / 8 (byte-identical) |
| venue_attributes IE / GB | 2,230 / 3,153 | 2,230 / 3,153 (byte-identical) |
| venue_details enrichment columns | — | 0 rows changed |

`verify-history` still reproduces all 1,300 historical rows exactly.

## Coverage
- **No search-term cap was hit for pubs and bars:** "pub" returned 349 and "bar" returned 390. The crawler tiled the area into about 10 map cells.
- **The club terms were capped:** both returned exactly 40, because of `maxCrawledPlacesPerSearch`. Clubs are therefore undercounted, and a re-run is logged as a follow-up.
- **KEEP venues span 59 suburbs.** The biggest are Newcastle 52, Hamilton 21, Charlestown 13, Cooks Hill 12, Merewether 11 and Newcastle West 11.
- **Thin areas (one KEEP venue each, or none):**
  - Western and northern fringe: Fletcher, Cameron Park, Maryland, Minmi, Elermore Vale, North Lambton.
  - Eastern Lake Macquarie shore: Blacksmiths, Pelican, Valentine, Windale; Swansea and Redhead are also low.
  - Belmont North and Floraville: none.

## Spot check and follow-up changes (30 Nov 2026)
Ten venues were checked end to end:
- The Islington Barracks
- Shout Brewing
- Club Charlestown
- The Prince of Merewether
- The Beaches
- The Lot
- The Maryville Tavern
- Bar Beach Bowling Club
- The Lucky Hotel
- Lambton Park Hotel

Each was traced through venue_details, venue_enrichment and venue_attributes, then the app's own search query and `SearchCore.isListedVenueRow`. Map pins and card labels come from live Google calls, so they were not exercised.

Changes agreed and applied (same scrape, re-run of the loader):
- **Night clubs are out.** A new explicit `night_club` rule covers them; a bar that also lists Night club is still kept. This affects:
  - "The Islington Barracks" (Inn; Night club): stays excluded. Its "Islington Barracks Hotel" listing at the same address is the one kept.
  - King Street: stays excluded.
- **"Club &lt;suburb&gt;" passes the drinks test.** Six venues match: Club Stockton, Club Charlestown, Club Redhead, Club Kotara, Club Lambton and Club Merewether. They still need outdoor evidence, and `serves_*` stays as Google reported it.
  - Club Charlestown is now `confirmed`, because it has outdoor tags.
  - The other five have no outdoor evidence, so they're unchanged.
- **Shout Brewing has outdoor seating (editorial).**
  - `venue_attributes.outdoor_seating` is now `confirmed` with source `editorial`.
  - `outdoor_seating` is true and qualification is `confirmed`.

Rows changed: 2 venue_details, 1 new attribute row, and 9 venue_enrichment rows with their `_sunny` rule label refreshed. No bucket changed. Dublin and London are unchanged.

Not in the scrape: **The Beaches** (Merewether). Add it with the club re-run.
- **Club Macquarie (Argenton) and Club Catalina RMBC (Rathmines)** were approved by hand as passing the drinks test (`presume_alcohol_place_ids`).
  - Club Catalina is now `confirmed`, because it has outdoor tags.
  - Club Macquarie stays unconfirmed until it has outdoor evidence.
- **The Beaches** is a pub (not a club). Include it in the club re-run with pub terms.
