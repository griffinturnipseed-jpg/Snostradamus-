# Ski Conditions — backend

Personal tool that tells Griffin which mornings to skip work to ski Vail / Beaver Creek, with a **Powder ★** and **Groomer ★** rating, confidence, go/maybe/wait, an evening look-ahead, a 6 am morning report, and a forecast-vs-actual scorecard.

This repo is the **backend** (Firebase: Cloud Scheduler + Functions + Firestore). The mobile-first site (Vercel) reads the `views/*` documents directly and is designed separately.

## How it works

```
 Open-Meteo (6 models) ─┐
 NWS gridpoint + alerts ─┼─► pull (4×/day) ─► normalize ─► ratings ─► views/* ─► site
 SNOTEL (3 stations) ────┘          │                          ▲
                                    ├─► actuals (liquid) ──────┤
                                    └─► ledger ─► verification ─► scorecard
 Journal (owner writes) ─► trigger ─► context (predicted vs observed) ─► calibration
```

| Pull (America/Denver) | Why then | Publishes |
|---|---|---|
| **5:30 am** | 00z + 06z runs are in (ECMWF 00z lands ~12:40 am MST), overnight snow is on the ground; ready ~5:45, retries before 6 | **morning report**, outlook, trends; finalizes + scores yesterday |
| 5:45–8:45 am, every 15 min | resorts post their morning snow report ~5:30–5:40 | **resort report watch**: stores each resort's own report the moment the community feed has it (no-op once both are in); Today shows it |
| 12:45 pm | 12z runs (ECMWF ~11:40 am–12:20 pm MST) | outlook (lunchtime look at tomorrow) |
| **6:45 pm** | 18z runs; tomorrow's call | **evening briefing**, outlook |

Three scheduled jobs = within Cloud Scheduler's free allowance (3 per billing account).

## Key design decisions

- **Verification is in liquid water.** Forecast and observed snow are compared as inches of water with the *same* precip-type rule (counted only when ≤ 34 °F). The snow ratio only turns liquid into the inches we *display*: it comes from the storm's temperature (about 7:1 near freezing to 19:1 when cold, 10:1 at 28 °F; `SNOW.defaultRatio` anchors the curve). A suggested local ratio is tracked (`config/ratioSuggestion`) but never auto-applied; override with `config/app.ratio`.
- **Observed snow is a range, not a number.** SNOTEL SWE + precip are reconciled, noise-filtered (ratchet with a 0.15" deadband; spikes and rain-on-snow excluded), then shown as `~7" (6–9")` with the observed depth/SWE ratio.
- **Ratings are transparent.** Every star rating returns the factors that moved it. Powder: effective new snow × snow-quality (storm temp) × wind × rain, capped by base depth. Groomer: overnight freeze, a little fresh snow on top, sun, wind, thaw risk.
- **Confidence** = lead time × model agreement × number of models. Short-horizon models (HRRR, 48 h) never vote on days they don't cover.
- **Failure isolation.** Each source/model fails alone; the run publishes what it has and lists `degraded` sources. If *no* model is available it publishes observations, then throws so Cloud Scheduler retries.
- **Journal calibrates the tool.** Entries (0–5 ★ in half steps for powder and groomer, tags, notes) get a server-written context doc (what we predicted, what fell). After ≥ 8 rated days, rating offsets (±1★, shrunk) are applied automatically.

## Firestore layout

| Collection | Access | Contents |
|---|---|---|
| `views/{morning,evening,outlook,trends}` | public read | everything the site renders |
| `scorecard/{season}`, `meta/status` | public read | accuracy table + freshness |
| `config/{calibration,ratioSuggestion,modelBias,referenceGap}` | public read | learned offsets, ratio suggestion, per-model corrections, station-vs-resort check |
| `reference/{date}` | server-only | each resort's own morning report (from the community ski-run-scraper feed; optional, reference only) |
| `journal/{id}` | owner only | Griffin's entries (validated in rules) |
| `journalContext`, `actuals`, `ledger`, `verification`, `forecastRuns`, `obs`, `obsArchive`, `viewsArchive` | server only | raw archive and scoring |

## Develop

```bash
cd functions
npm ci
npm run check      # typecheck + 74 tests (fixtures, DST, jitter, failure modes)
npm run build
```

Tests run against an in-memory store that **enforces Firestore's constraints** (no nested arrays, doc size, field names).

See `docs/SETUP.md` for first deploy and the first-live-run checklist.
