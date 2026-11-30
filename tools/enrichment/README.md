# Apify enrichment loader

This loader imports Apify Google Maps Scraper exports (`compass/crawler-google-places`) into Sunny's tables:

| Table | What gets written |
|---|---|
| `venue_details` | A seed row for each new venue, because the other two tables have a foreign key to it. On rows that already exist, only the enrichment-owned columns are filled in. |
| `venue_enrichment` | One row per venue: the raw record plus Sunny's outdoor evidence score, its tags and the classification (`pub` / `review` / `non_pub`). |
| `venue_attributes` | Derived candidate attributes, written for `pub` rows only. |

The original Dublin/London loader (25 Aug 2026) was never committed. This is a rebuild, and `verify-history` proves that it reproduces every stored Dublin and London row exactly.

## What is shared and what is per market

The following are shared code in `apify_import.py`, identical for every market:
- the outdoor tag whitelist and caps;
- the `additionalInfo` → attribute mapping;
- the derived `venue_details` fields.

Each market config in `markets/<market>.json` holds:
- the category rules, applied in order, where the first match wins;
- the word lists those rules use;
- overrides by `place_id`;
- the `qualification_status` given to excluded venues;
- `write_enabled`.

`dublin` and `london` share one historical rule set (`rules_from`) and are not write-enabled.

## Guarantees
- **Missing outdoor seating stays unknown.** Google's `Outdoor seating` attribute is only ever true or missing, so the loader writes `outdoor_seating` as true or leaves it null. It is never set to false.
- **The app's cache is left alone.** On existing rows the loader never touches `name`, hours, photos or `fetched_at`, which belong to the app's hours/photo cache. A Places API answer (for example `outdoor_seating=false`, `rejected_*` or `confirmed`) is never overwritten.
- **New seed rows don't block the cache.** New rows get `fetched_at` set to the epoch, so the venue card still fetches hours and photos. `last_enriched_at` is the scrape time.
- **Excluded venues are kept, not deleted.** Newcastle excluded venues get `qualification_status='rejected_not_eligible'`, which keeps them out of search.
- **No Google Places API calls.**
- **Writes go through REST.** They use `SUPABASE_SERVICE_KEY`, sent as the `apikey` header. In the Sunny cloud environment the proxy injects the key, so the variable can be any placeholder there.

## Run (Newcastle NSW, Nov 2026)

Run the unit tests:

```bash
python3 -m unittest tools/enrichment/test_apify_import.py
```

Classify and write a report; this makes no database calls:

```bash
python3 tools/enrichment/apify_import.py classify --market newcastle_nsw --input pubbar.json clubs.json --report tools/enrichment/reports/newcastle_nsw_classification_2026-11-30.md
```

Dry-run the write. This reads the database and reports what would be written:

```bash
SUPABASE_SERVICE_KEY=proxy-injected python3 tools/enrichment/apify_import.py write --market newcastle_nsw --input pubbar.json clubs.json
```

Write:

```bash
SUPABASE_SERVICE_KEY=proxy-injected python3 tools/enrichment/apify_import.py write --market newcastle_nsw --input pubbar.json clubs.json --execute
```

Prove that Dublin and London are unchanged and still reproduce:

```bash
SUPABASE_SERVICE_KEY=proxy-injected python3 tools/enrichment/apify_import.py dump --out /tmp/sunny-dump
```

```bash
python3 tools/enrichment/apify_import.py verify-history --market dublin --dump /tmp/sunny-dump
```

```bash
python3 tools/enrichment/apify_import.py verify-history --market london --dump /tmp/sunny-dump
```

Re-running the write is safe:
- `venue_details` inserts skip existing rows.
- `venue_enrichment` is unique on `(place_id, source, scraped_at)`.
- `venue_attributes` upserts on `(place_id, attribute)` and skips rows from user or editorial sources, and rows that have votes.

## Adding a market
1. Copy `markets/newcastle_nsw.json`, set `country_codes` and `bbox`, and adjust the rules.
2. Run `classify` and review the report with the venue owner.
3. Record the manual decisions as `overrides`, keyed by `place_id`.
4. Set `write_enabled: true`, then run the dry run followed by `--execute`.
