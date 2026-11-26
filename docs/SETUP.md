# Setup

## One-time
1. Create a Firebase project and upgrade to **Blaze** (pay-as-you-go; required for Functions/Scheduler). With 3 scheduled jobs and this volume, expect $0/month (free quotas). **Immediately set a budget alert** (Google Cloud Console → Billing → Budgets & alerts → e.g. $1/month with email alerts) so any surprise is caught early.
2. Enable Firestore (production mode) in a region near Colorado (e.g. `us-central1` / `nam5`).
3. `cp .firebaserc.example .firebaserc` and set the project id. `cp functions/.env.example functions/.env` and set `NWS_CONTACT` (NWS asks for a contact in the User-Agent).
4. In `firestore.rules` replace `OWNER_EMAIL` with Griffin's Google account (CI substitutes it from the `OWNER_EMAIL` repo variable).
5. GitHub repo variables: `FIREBASE_PROJECT_ID`, `OWNER_EMAIL`, `NWS_CONTACT`. Secret: `FIREBASE_SERVICE_ACCOUNT` (service-account JSON with Firebase Admin + Cloud Functions Admin + Cloud Scheduler Admin + Service Account User).
6. Push to `main` → `deploy.yml` deploys functions + rules + indexes.

## First live run — verify these (they could not be tested from the build sandbox)
The build environment could reach neither Open-Meteo, NWS nor NRCS, so only the SNOTEL (AWDB) response shape was confirmed against a live response. Everything else was built from documented formats and fixtures.
- [ ] Open-Meteo accepts each id in `MODELS` (`functions/src/config.ts`). A wrong id fails alone and shows as `degraded: openmeteo:<id>` in `views/*`/`meta/status`. Check the Functions logs after the first run and fix ids.
- [ ] Open-Meteo multi-location response: array in request order (parser also accepts a single object and model-suffixed keys).
- [ ] NWS gridpoint layers (`quantitativePrecipitation`, `temperature`, `windSpeed`…) parse and `nws` appears in `modelsOk`.
- [ ] Firestore `list()` prefix queries (used for stale-run fallback) work against real Firestore (tested only against the in-memory store).
- [ ] Trigger one run manually: Cloud Scheduler console → *Force run* on `firebase-schedule-pullMorning-us-central1`, then inspect `views/morning`.
- [ ] After ~1 week, check `meta/status` + Logs for GFS/NBM arrival lag; shift the 12:45 pm / 6:45 pm pulls if a model is routinely missing.
- [ ] Refine approximate resort coordinates in `config.ts` if desired (models are 3–25 km grids, so low impact).

## Costs / limits
Open-Meteo free tier (non-commercial, attribution required, 10k calls/day): we use ~24 calls/day. SNOTEL and NWS are free/public. Firestore: a few hundred writes/day, well within the free quota; hourly arrays are excluded from indexing (`firestore.indexes.json`).

## Not done yet (deliberately)
- No Vail website scraping (per Griffin). Lift/terrain status and official snow reports are therefore not included.
- Site/front end (Vercel) — next, after the design conversation.
- NBM/HRRR direct from AWS open data; Open-Meteo's copies are used for now.
