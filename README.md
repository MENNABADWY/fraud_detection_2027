# FraudGuard AI - Backend

Node.js + Express + MongoDB (Mongoose).

## Run the application

From the repository root, start MongoDB and the API. Open `http://localhost:4000/` for the frontend. The UI and API share the same origin.

```bash
docker compose up --build
```

Compose starts the bundled Python model service and uses trained scoring by default. If you previously copied `.env.example`, update `MODEL_SERVICE_MODE=http` and remove any `MODEL_SERVICE_URL=http://localhost:8000` override before starting Compose. Inside Compose the API uses `http://model-service:8000`. Open `http://localhost:4000/api/models` to verify `mode: "http"`, `serviceReachable: true` and the available trained model variants. Set `MODEL_SERVICE_MODE=mock` only for development runs.

The upload screen takes `transactions.csv` (`transaction_id`, `time_step`, `feature_1` through `feature_165` for trained inference), `edges.csv` (`source_id`, `target_id`) and `classes.csv` (`transaction_id`, `class`). Class values are `licit`, `illicit` and `unknown`. The original Elliptic features (headerless), edge list (`txId1,txId2`), and classes (`txId,class` with `1`, `2`, `unknown`) are also accepted and normalized on upload. Create a dataset, upload the files, then validate it before starting an analysis.

The frontend uses same-origin `/api` requests for uploads, validation, inference, results, network exploration and evaluations. The per-file upload limit is **1024 MB (1 GiB)**. The **×** beside an uploaded filename deletes the server copy and resets validation; the source file on the user's computer is preserved. Files cannot be changed while validation or analysis is running. After a completed analysis, uploading files creates a new dataset so historical results remain tied to their original inputs. In real-model mode, server validation requires all 165 unique feature columns. Insufficient server storage returns `507 STORAGE_FULL`.

### Integration verification — 11 December 2026

`npm test` and `npm run test:api` passed. The API suite uses an isolated database and mock scores to verify validation, file deletion and replacement, analysis locking, filters, pagination, exports, network queries, evaluation, retry and cleanup. A separate Chromium run used the real Python service and a subset of the original local Elliptic files: **1,960 transactions, 1,090 edges, all 49 time steps**. All six Logistic Regression / Random Forest / XGBoost local and local-graph runs completed with real scores; evaluation, all eight screen URLs, file removal/reupload, styled dropdowns and CSV export passed without browser JavaScript errors or failed API responses. This subset is a functional integration check, not a representative accuracy benchmark or proof of training provenance.

**Remaining environment blockers:** Docker Desktop returned `Docker Desktop is unable to start`, so the Compose deployment was not verified. Tests instead used native Windows MongoDB 9.0, Node 24.19, Python 3.11, scikit-learn 1.6.1, pandas 2.2.3, networkx 3.6.1, joblib 1.5.3 and XGBoost 3.2.0. These are not all the versions pinned in the Docker model requirements; XGBoost emitted a serialized-model version warning, although both variants completed inference. The disk had approximately 0.4 GB free at the final check, less than the **689,683,771-byte** full features CSV. Full-file upload, normalization and full-dataset inference therefore remain unverified. Normalization stages an additional copy and needs space for both files plus database growth. The upload limit alone cannot resolve insufficient disk space. Model binaries, the training notebook and Docker configuration were preserved.

## Run locally
    cp .env.example .env
    npm install
    npm run dev            # needs MongoDB and the Python service running
    npm run test:validation   # validation engine tests (no DB needed)

## Increment 1 API
| Method | Route | Purpose |
|---|---|---|
| POST | /api/datasets | Create a dataset `{name}` |
| GET | /api/datasets | List datasets |
| GET | /api/datasets/:id | Dataset, previews, summary, wizard `readiness` |
| POST | /api/datasets/:id/files | Upload one CSV (multipart `file`). Type auto-detected from headers; `?kind=` optional. Re-uploading a kind replaces it |
| DELETE | /api/datasets/:id/files/:kind | Remove a file |
| POST | /api/datasets/:id/validate | Start validation (202), poll the next route |
| GET | /api/datasets/:id/validation | The 8 checks, counts, row-level details |
| DELETE | /api/datasets/:id | Delete dataset and files |

## Try it
    ID=$(curl -s -X POST localhost:4000/api/datasets -H 'content-type: application/json' -d '{"name":"October"}' | jq -r ._id)
    curl -F file=@transactions.csv localhost:4000/api/datasets/$ID/files
    curl -F file=@edges.csv        localhost:4000/api/datasets/$ID/files
    curl -F file=@classes.csv      localhost:4000/api/datasets/$ID/files
    curl -X POST localhost:4000/api/datasets/$ID/validate
    curl localhost:4000/api/datasets/$ID/validation

---
# Increment 2 - Analysis (scoring + graph)

Flow: dataset `ready` -> `POST /api/analyses` -> background job ->
load labels -> build graph -> PageRank / degrees / Louvain communities -> score in batches via the model service -> save.

| Method | Route | Purpose |
|---|---|---|
| GET | /api/models | Model cards for "Select model", feature sets, default settings, service reachability |
| POST | /api/analyses | Start: `{datasetId, model, featureSet, threshold?, riskBands?{high,medium}, minCommunitySize?}` -> 202 |
| GET | /api/analyses/:id | Poll: `status`, `stage`, `progress` (0-100), `message`, `summary`, `byTimeStep`, `modelInfo` |
| GET | /api/analyses | Recent analyses (`?datasetId=&status=&limit=`) for the dashboard table |
| POST | /api/analyses/:id/retry | Retry a failed analysis |
| DELETE | /api/analyses/:id | Delete analysis and its results |

`model`: logistic_regression, random_forest, xgboost.
`featureSet`: local, local_graph, all_reference (when the selected model supports it).
`stage`: queued, loading_data, building_graph, graph_metrics, scoring, completed, failed.

Two separate concepts, as in the Risk alerts screen:
- `threshold` (default 0.5): score >= threshold => predicted **illicit**
- `riskBands` (default high >= 0.90, medium >= 0.75, else low): risk **level**

## Model service contract (Python, REST)
- `GET /models` lists models and their available feature sets.
- `POST /prepare` accepts `analysisId`, `transactionsPath` and `edgesPath`, then computes graph metrics from the mounted CSVs.
- `POST /predict` accepts `analysisId`, `model`, `featureSet` and `instances` (each with `id`, `timeStep` and `features`). It returns one score and graph metrics per transaction.
- `DELETE /graph/:analysisId` releases the prepared graph.

For local development without Docker, install `model-service-stub/requirements.txt` in a Python virtual environment. From the repository root, set `UPLOAD_DIR` to the absolute path of the Node upload folder, then start `python -m uvicorn main:app --app-dir model-service-stub --port 8000` in one terminal and `npm run dev` with MongoDB running in another. Both services must use the same upload directory. The Node defaults are `MODEL_SERVICE_MODE=http` and `MODEL_SERVICE_URL=http://127.0.0.1:8000`.

## Tests
    npm test                     # validation + analysis core (no MongoDB needed)
    BIG=1 npm run test:core      # full size: 203,769 tx / 234,355 edges

---
# Increment 3 - Dashboard + Risk alerts

## Dashboard
`GET /api/dashboard[?datasetId=&analysisId=]` - one call for both dashboard screens.
- `state: "no_dataset"` -> empty "Upload your data" screen
- `state: "no_analysis"` -> dataset exists, nothing completed (includes `activeAnalysis` with stage/progress/error)
- `state: "analyzed"` -> overview: `cards` (total tx, edges, illicit/unknown with %), `classDistribution`, `transactionsOverTime` (`[{timeStep,total,flagged}]`), `riskOverview`, `recentAnalyses`, `sidebar.riskAlerts` (the sidebar badge), `footer`, plus `datasets` for the dropdown.

## Risk alerts (all need a completed analysis, else 409)
| Method | Route | Purpose |
|---|---|---|
| GET | /api/analyses/:id/alerts/summary | 4 summary cards + "Model Information" panel |
| GET | /api/analyses/:id/alerts/filters | Options for the filter bar (time steps, communities, ...) |
| GET | /api/analyses/:id/transactions | Results table (filters, sort, paging) |
| GET | /api/analyses/:id/transactions/export | **CSV of the current filtered view** |
| GET | /api/analyses/:id/transactions/:transactionId | "Selected transaction" panel |

Filter / sort / paging params (shared by the table and the export):
`search` (id contains, case-insensitive), `timeStep`, `prediction` (illicit|licit), `riskLevel` (high|medium|low),
`communityId` (`C-018` or `none`), `sort` (score|timeStep|transactionId|pagerank|degree), `order` (asc|desc, default desc for score), `page`, `pageSize` (1-100, default 10).

The default view in your design is *Risk level = High*; the API applies no filter unless asked, so send `riskLevel=high` on first load.

**Export Result**: call the export route with the *same query string as the table*. `page`/`pageSize` are ignored, every matching row is exported in the current sort order.
Response is `text/csv` (UTF-8 with BOM for Excel) with `X-Total-Rows`. Fields starting with `= + - @` are prefixed with `'` to prevent spreadsheet formula injection.
Columns: transaction_id, time_step, prediction, risk_score, risk_level, community_id, pagerank, in_degree, out_degree, total_degree, known_label.

## End-to-end test
    MONGO_URI=mongodb://127.0.0.1:27017 npm run test:api
Uploads, validates, analyses, queries, exports, fails/retries and cleans up against a throw-away database.

---
# Increment 4 - Network explorer

All routes need a completed analysis (else 409) and live under `/api/analyses/:id/network`.

| Method | Route | Purpose |
|---|---|---|
| GET | `/overview` | Dataset name, last analysis time, the 4 cards (nodes, edges, communities, flagged) and the filter-bar options + defaults |
| GET | `/suggestions?search=&limit=` | "Recent Transaction ID" box: top flagged transactions, or an id-prefix search |
| GET | `/graph` | The "Transaction network" panel: nodes + edges + legend + caption (see below) |
| GET | `/transactions/:transactionId` | "Selected Transaction" panel: prediction, risk score (0-1), PageRank, in/out/total degree, community id + size |
| GET | `/transactions/:transactionId/neighbors` | "Transaction neighborhood" table (`direction=all|incoming|outgoing`, `sort=score|timeStep|transactionId`, `order`, `page`, `pageSize`) |
| GET | `/communities` | Communities list (`sort=flagged|size|avgScore|maxScore|id`, `minFlagged`, paging) |
| GET | `/communities/:communityId` | Community details: size, flagged count/%, avg/max score, risk mix, known labels, time-step range, most central member |
| GET | `/communities/:communityId/members` | Members table (`selected=<txId>` marks the selected row, `riskLevel`, `sort`, paging) |
| GET | `/export` | **Export Network** - the current view as JSON, or CSV (`format=csv&part=nodes|edges`) |

## Graph view
`GET /graph` params (the export route takes the same ones):

- `transactionId` - centre of a neighborhood view. Omitted -> the highest-scoring flagged transaction that has connections.
- `communityId` - show a whole community instead (use either this or `transactionId`).
- `hops` 1 or 2 (default 1), `timeStep` (neighbors are limited to that step), `maxNodes` (default 60, max 300; export default 500, max 5000).
- `nodeSize` = `pagerank|degree|score|fixed`, `nodeColor` = `prediction|riskLevel|community|knownLabel`.

Each node has `status` (`flagged|not_flagged|not_scored`, the legend), `size` (0-1, scale it to pixels), `colorKey`, `isCenter`, and the score/PageRank/degree/community fields.
Edges are `{source, target}` (directed). When a view has more nodes than `maxNodes`, the highest-scoring ones are kept, the selected transaction is always kept, and `truncated: true` is returned so the UI can show a notice.

## Notes
- **"Accounts" vs transactions:** the Community accounts mock-up lists ACC-ids. The dataset has transactions only (no account entity), so members are transactions. Rename the table in the UI, or add an accounts file in a later increment.
- Risk level shown in tables is the configured score band (High/Medium/Low), not a fraud probability.
- Export CSV neutralises ids that start with `= + - @`. The export is of the *current view*, not the whole graph.

## Tests
`npm run test:api` now covers increment 4. The graph, degrees and neighborhoods are checked against the uploaded edge list, not against the API's own output.

---
# Increment 5 - Model performance

Metrics are computed from analyses you already ran: each analysis stores a score per transaction, and the dataset's `classes.csv` gives the true label. An **evaluation** scores one model on a **test split of time steps** (labeled `licit`/`illicit` only; `unknown` is excluded and counted).

- **Baseline** = latest completed analysis with `local` features. **Graph-enhanced** = latest completed `local_graph` analysis. Run both for the same model to compare. Pass `baselineAnalysisId` / `graphAnalysisId` to pick specific ones.
- Positive class = illicit; higher score = more illicit. Predicted illicit = `score >= threshold` (the evaluation's own threshold, the same for both variants).
- A metric that is undefined (e.g. precision when nothing is predicted illicit) is `null`, not 0. A test range without illicit rows gives `warning` and no curves.
- **Training/test leakage is not verified by this API.** The model service must be trained on time steps before `testFromTimeStep`. The evaluation stores the split so the UI can show it.

## Evaluations
| Method | Route | Purpose |
|---|---|---|
| GET | `/api/evaluations/config-options?datasetId=` | "Configure evaluation" form: time-step range, defaults (test from step 35 of 49, threshold 0.5), per model which analyses are available and whether a comparison is possible |
| POST | `/api/evaluations` | `{datasetId, model, testFromTimeStep?, testToTimeStep?, threshold?, target?, baselineAnalysisId?, graphAnalysisId?}` -> 202. 409 `NO_ANALYSIS` when the model has no completed analysis |
| GET | `/api/evaluations/:id` | Poll: `status` queued/running/completed/failed, `config`, `results.baseline` / `results.graph` (counts, metrics, confusion, `roc[]`, `pr[]`) |
| GET | `/api/evaluations?datasetId=&model=&status=` | List (curves left out) |
| GET | `/api/evaluations/:id/export?format=json\|csv` | **Export Results** (CSV = one row per variant) |
| DELETE | `/api/evaluations/:id` | Remove |

Curves hold at most 200 points. ROC points are `{fpr, tpr, threshold}`, PR points `{recall, precision, threshold}` (PR starts at recall 0 / precision 1, as in scikit-learn). `prAuc` is average precision.
Deleting an analysis deletes the evaluations built on it. `analysis.evaluationStatus` becomes `completed` once an evaluation covers it (shown in the dashboard's Recent Analysis table).

## Screens
- `GET /api/performance?datasetId=&model=&variant=baseline|graph` - **Performance overview**: `models[]` (model cards with `evaluationStatus`), `selected.metrics` (precision, recall, f1, prAuc, accuracy, rocAuc), `comparison[]` (model comparison table), `diagnostics` (confusion matrix, PR curve, ROC curve, comparison chart). `state: "not_configured"` + `banner` drives the "Evaluation not configured" empty state. `model` defaults to the most recently evaluated one.
- `GET /api/performance/comparison?datasetId=&model=` - **Baseline vs Graph-Enhanced**: both cards with status, `featureSetPerformance.rows` (baseline, graph, `delta` = graph - baseline), `impact` (`improved` / `declined` / `no_meaningful_change` / `not_evaluated`, decided on PR-AUC with a ±0.005 band), `configuration` (train/test steps, split, target, threshold, feature sets, date) and `fairComparison` checks, each computed from the real evaluation (`met` / `not_met` / `not_evaluated`; graph features being label-free is `by_design`).

## Tests
`npm test` now includes `test:metrics`: hand-checked cases plus a cross-check against scikit-learn (set `SKLEARN_CASES=/path/cases.json` to also cross-check against scikit-learn; not needed for normal runs). `test:api` covers increment 5 and checks the evaluation's confusion counts against an independent count from the exported scores.

**Mock model service:** its scores depend only on the transaction id, so every model and feature set gives identical, label-independent scores (expect precision/recall near the prevalence and no graph improvement). Real metrics need your Python service.

---
# Increment 6 - Rate limiting, API docs, Docker

**There is no authentication** (not part of this project). The API is open, including the delete endpoints: run it on a trusted network or behind your own gateway, and set `CORS_ORIGIN` to your front-end origin.

## API docs (Swagger)
- UI: `GET /api/docs` - raw spec: `GET /api/openapi.json` (OpenAPI 3.0, source in `src/docs/openapi.js`).
- `npm run test:docs` fails if a route exists in Express but not in the spec (or the reverse), so the docs cannot silently drift.

## Rate limiting
Per client IP, fixed window (default 60 s), via `express-rate-limit`. Exceeding a limit returns **429** `{ "error": { "code": "RATE_LIMITED", "details": { "retryAfterSeconds" } } }` with `Retry-After` and `RateLimit-*` headers.

| Limit | Applies to | Default / window | Env var |
|---|---|---|---|
| general | everything under `/api` except `/api/health` and the docs | 600 | `RATE_LIMIT_MAX` |
| heavy | `POST /analyses`, `POST /analyses/:id/retry`, `POST /evaluations` | 20 | `RATE_LIMIT_HEAVY_MAX` |
| upload | `POST /datasets/:id/files` | 60 | `RATE_LIMIT_UPLOAD_MAX` |
| export | any `GET .../export` | 30 | `RATE_LIMIT_EXPORT_MAX` |

Heavy, upload and export requests count against both their own limit and the general one. The general limit is high on purpose because the UI polls analysis progress. `RATE_LIMIT_WINDOW_MS` sets the window; `RATE_LIMIT_ENABLED=false` turns everything off (also off when `NODE_ENV=test`).
**Behind nginx or a load balancer set `TRUST_PROXY=1`**, otherwise every client shares the proxy's IP and one budget.
Limits are kept in memory per process: with several API instances each has its own counters.

## Docker
```bash
docker compose up --build  # API (port 4000), MongoDB and trained Python inference
```
- Uploaded CSVs are in the `uploads` volume and MongoDB data in `mongo-data`; both survive restarts. `docker compose down -v` deletes them.
- MongoDB is **not published to the host** and has no password; only the API container can reach it. Do not publish its port without enabling authentication.
- Settings (`PORT`, `CORS_ORIGIN`, `MODEL_SERVICE_MODE`, `RATE_LIMIT_*`, `TRUST_PROXY`) can be put in a `.env` file next to `docker-compose.yml`.
- The image runs as the non-root `node` user and has a health check on `/api/health`.
- **Not tested here:** the sandbox this was built in has no Docker. The compose file parses and the production-only dependency install (`npm ci --omit=dev`) starts the app, but I have not run `docker compose up`.
