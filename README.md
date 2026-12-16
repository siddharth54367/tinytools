---
title: TinyTools Pro
emoji: 🧰
colorFrom: purple
colorTo: blue
sdk: docker
app_port: 7860
---

# TINYTOOLS PRO

**Small Tools. Big Solutions.** TinyTools Pro is a free, responsive collection of 18 focused tools built with FastAPI, a local JSON file store, vanilla JavaScript, and Pillow. Uvicorn serves the production ASGI application. No database server, accounts, paid APIs, or external services are required.

## Requirements

- Python 3.10 or newer (3.14 supported)
- pip
- macOS or Linux (Windows can run the app with an appropriate shell)

## Local development on macOS

From Terminal:

```bash
cd /path/to/tinytools-pro
python3 -m venv .venv
source .venv/bin/activate
.venv/bin/python -m pip install -r requirements.txt
cp .env.example .env
```

Generate a signing secret:

```bash
.venv/bin/python -c 'import secrets; print(secrets.token_urlsafe(48))'
```

Put the generated value in the `SECRET_KEY` field in `.env`. To enable the admin dashboard, generate a different value and set `ADMIN_SECRET`. Leave that variable blank to keep admin pages disabled. `.env` is ignored by Git.

Set `APP_ENV=development` in `.env`. On first startup, the app initializes `instance/tinytools.json` and seeds the tool records. If a legacy `instance/tinytools.db` exists and the JSON file does not, its records are imported into JSON; the SQLite file is left unchanged. Start using the virtual environment interpreter (plain `python app.py` may select a system Python that does not have the project dependencies installed):

```bash
.venv/bin/python app.py
```

The equivalent direct ASGI command is `.venv/bin/uvicorn main:app --reload --host 127.0.0.1 --port 8000`. Browse to <http://127.0.0.1:8000>. The API reference is at <http://127.0.0.1:8000/docs>, and readiness is at <http://127.0.0.1:8000/healthz>. Uploaded images are validated and processed in memory; they are not saved to disk.

## Production deployment

The root `Procfile` runs the ASGI entry point (`asgi:app`) with Uvicorn. A compatible hosting platform should:

1. Install dependencies with `pip install -r requirements.txt`.
2. Provide persistent local storage and set `JSON_DATA_PATH` to a `.json` file on that mounted disk.
3. Configure the environment variables below.
4. Do not configure an Alembic/SQLite pre-deploy migration command; this version initializes JSON storage on app startup.
5. Start the `Procfile` web command, or run `.venv/bin/uvicorn asgi:app --host 0.0.0.0 --port "$PORT" --workers 1 --proxy-headers`.
6. Terminate HTTPS at a trusted reverse proxy.

The JSON store imports a neighboring legacy `tinytools.db` once when the configured JSON file does not yet exist; it does not alter or delete that SQLite file. Keep a verified backup before first startup after changing storage formats.

### JSON file persistence is a hosting requirement

The app stores records in one JSON file. Ephemeral filesystems lose edits after a restart or redeploy. Use a persistent disk and keep a single app instance with one worker: JSON file updates are atomic and synchronized within that process, but are not a multi-process or multi-instance database. Do not mount the same JSON file into multiple workers or instances. If you need horizontal scaling or concurrent multi-process writes, use a database instead of a shared JSON file.

For example, with persistent storage mounted at `/var/data`, set:

```text
JSON_DATA_PATH=/var/data/tinytools.json
```

The JSON file is created with private file permissions and is not served from the public static directory.

## Hugging Face Spaces (Docker)

This repository is configured as a Docker Space. `Dockerfile` starts the existing `asgi:app` FastAPI application with one Uvicorn worker on `0.0.0.0:7860`; it installs the pinned dependencies from `requirements.txt` and includes the existing `templates/` and `static/` directories. The Space metadata at the top of this README declares the Docker SDK and port.

### Create and deploy with the Hugging Face CLI and Git

Run these commands from the project directory. Replace `YOUR_HF_USERNAME` with your Hugging Face username. The first command opens Hugging Face authentication; do not put an access token in a shell command or commit it.

```bash
hf auth login --add-to-git-credential
hf repos create YOUR_HF_USERNAME/tinytools-pro --type space --sdk docker
```

In the Hugging Face Space **Settings → Variables and secrets**, configure:

| Name | Type | Value |
|---|---|---|
| `APP_ENV` | Variable | `production` |
| `JSON_DATA_PATH` | Variable | `/tmp/tinytools.json` for temporary storage, or `/data/tinytools.json` after attaching a read-write Storage Bucket mounted at `/data`. |
| `ALLOWED_HOSTS` | Variable | `*.hf.space` (add your custom hostname if you use one). |
| `SECRET_KEY` | Secret | A unique generated value with at least 32 characters. |
| `ADMIN_SECRET` | Secret, optional | A different generated value with at least 32 characters to enable `/admin`; leave unset to disable admin access. |

Generate secret values locally with `python3 -c 'import secrets; print(secrets.token_urlsafe(48))'`, then enter them directly in the Space's Secrets settings. Do not commit the values or add a `.env` file. The Docker image defaults to `JSON_DATA_PATH=/tmp/tinytools.json` and `ALLOWED_HOSTS=*.hf.space,localhost,127.0.0.1`; set `SECRET_KEY` before starting the Space because production startup correctly refuses to run without it.

The same configuration can be applied with the CLI. This generates the session secret in the current shell, sends it as a Space secret without placing its value in shell history, and then removes it from the shell:

```bash
export SECRET_KEY="$(python3 -c 'import secrets; print(secrets.token_urlsafe(48))')"
hf spaces secrets add YOUR_HF_USERNAME/tinytools-pro --secrets SECRET_KEY
unset SECRET_KEY
hf spaces variables add YOUR_HF_USERNAME/tinytools-pro \
  --env APP_ENV=production \
  --env JSON_DATA_PATH=/tmp/tinytools.json \
  --env 'ALLOWED_HOSTS=*.hf.space'
```

If you attach a Storage Bucket, set the `JSON_DATA_PATH` variable to `/data/tinytools.json` instead. Set an optional `ADMIN_SECRET` separately through Space Secrets if you want to enable admin access.

Add the Space as a second Git remote (the existing GitHub `origin` remote is preserved), then push the current branch:

```bash
git remote -v
git remote add hf https://huggingface.co/spaces/YOUR_HF_USERNAME/tinytools-pro
git push hf main
```

Only run `git remote add hf` once. If an `hf` remote already exists, inspect it with `git remote get-url hf` and update it only if it points to the wrong Space. After the push, monitor the Space's **Logs** tab for the Docker build and application startup status.

The Space can also be created as private by adding `--private` to `hf repos create`; choose visibility intentionally. Docker Spaces on Hugging Face may require an eligible plan to run even on basic CPU hardware; check the current Spaces plan requirements before creating it. No hardware upgrade or purchase is required by these project files.

### Hugging Face storage limitation

By default, the Space filesystem is ephemeral: JSON records can be lost whenever the Space stops or restarts. The app does not use SQLite as its runtime database; it uses the configured JSON file. SQLite is imported read-only only if a neighboring legacy `.db` file exists, and the local `instance/` folder and database files are intentionally excluded from the Docker build and Git. Local records are therefore not automatically uploaded or migrated.

For records that must survive restarts, attach a Hugging Face Storage Bucket as a read-write volume (for example, mounted at `/data`) and set `JSON_DATA_PATH=/data/tinytools.json`. Verify the store works with the attached volume before relying on it; the JSON store uses atomic file replacement and a single-process lock, and is not designed for multiple application workers or concurrent instances. For multi-instance writes, use an appropriate shared database instead of changing this app's storage implicitly.

### Production environment variables

| Variable | Required | Purpose |
|---|---:|---|
| `APP_ENV` | Yes | Set to `production`; requires a persistent secret, secure cookies, and disables debug/reload mode. |
| `SECRET_KEY` | Yes | Unique random value of at least 32 characters, stable across restarts. |
| `JSON_DATA_PATH` | Yes in production | Absolute path ending in `.json` on persistent storage. |
| `PORT` | Host-provided | Listening port; Uvicorn binds to `0.0.0.0`. |
| `ADMIN_SECRET` | Optional | Separate random secret (at least 32 characters) to enable `/admin`. |
| `CORS_ORIGINS` | Optional | Comma-separated exact browser origins allowed to make cross-origin API calls. Empty disables CORS. |
| `ALLOWED_HOSTS` | Yes in production | Comma-separated allowed hostnames for Host-header validation, for example `tinytools.example,www.tinytools.example`. |

Use the platform's secret/environment settings, not a committed `.env` file. Do not expose the JSON data file under the static directory. The app sets HTTP-only, SameSite cookies, security headers, Content Security Policy, admin CSRF checks, limited CORS, and generic server error responses. Configure TLS and backups at the hosting layer. Swagger docs and OpenAPI are available at `/docs` and `/openapi.json`.

## Deploying to Vercel

The repository includes Vercel's Python runtime configuration. Vercel loads the FastAPI application from `main:app`, bundles the Jinja templates and static assets, and uses the Python version in `.python-version`. No Node.js runtime, custom build command, or database service is required to deploy the site.

1. Import this GitHub repository into Vercel and keep the project root set to the repository root.
2. Leave the Build Command and Output Directory at their defaults; Vercel detects FastAPI from `requirements.txt`.
3. Add these environment variables for **Production** (and Preview if you want preview deployments):

   | Variable | Value |
   |---|---|
   | `APP_ENV` | `production` |
   | `SECRET_KEY` | A new, randomly generated secret with at least 32 characters; keep it stable between deployments. |
   | `JSON_DATA_PATH` | `/tmp/tinytools.json` |
   | `ALLOWED_HOSTS` | `*.vercel.app` and any custom hostname, comma-separated (for example `*.vercel.app,tinytools.example`). |

   `ADMIN_SECRET` is optional and enables the admin area when set to a separate random value of at least 32 characters. `CORS_ORIGINS` is unnecessary for the same-origin site and should remain unset unless a separate browser origin needs API access.
4. Deploy the `main` branch. Vercel supplies the runtime and URL; the `Procfile` is for non-Vercel hosts.

Generate secrets locally with `python -c "import secrets; print(secrets.token_urlsafe(48))"` and paste the output into Vercel's environment settings. Do not commit the values or upload a `.env` file.

### Important: Vercel does not persist this app's JSON data

`/tmp` is writable by the function but is temporary and local to an individual function instance. Vercel can replace instances, and separate instances do not share files. Therefore the site and tools can run, but favorites, usage counts, feedback, and admin edits stored in JSON are **not durable or consistent** on Vercel and may disappear between requests or deployments. The ignored local `instance/tinytools.json` and legacy SQLite file are not uploaded or migrated. This Vercel setup is suitable for a stateless demo; it is **not production-ready for preserving user data** while the project uses a local JSON file. For durable production data, use a host with a persistent disk and one app process, or explicitly migrate storage to a durable service before deploying there.

Vercel Functions also impose request-body limits that can be lower than the app's 10 MB image-upload limit, so large image uploads may be rejected by the platform before the application can process them.

### Health check

Configure the host health check as `GET /healthz`. It returns HTTP 200 with a minimal status and store version when the JSON file is readable, and HTTP 503 when the data store is unavailable.

## Tests and checks

```bash
.venv/bin/python -m pytest -q
node --check static/js/app.js
node --check static/js/tools.js
```

The HTTPX-backed suite covers page rendering and all 18 tool routes, JSON initialization/CRUD/restart persistence, legacy SQLite import without source modification, health/readiness, API catalog/search/categories/favorites/usage/feedback/statistics, image info/resizing/compression for JPEG/PNG/WebP, upload restrictions and limits, admin access/CSRF, API docs, and security headers.

## Features

- **Text:** word/character counts, case conversion, duplicate line removal, text cleaning, and whitespace cleanup.
- **Images:** format/dimension inspection, resizing, and quality-based compression (10 MB max). PNG compression outputs transparent WebP.
- **Developer:** JSON validation/formatting and Base64 encode/decode.
- **Productivity:** configurable Pomodoro timer and browser-local task planner.
- **Math:** percentage/percentage-change calculations and length, weight, and temperature conversion.
- **Design:** random HEX palettes and a live CSS gradient generator.
- **Discovery:** global search, category filters, featured/recent tools, and browser-scoped favorites.
- **Admin:** optional secret-protected usage dashboard, feedback overview, and tool catalog editing.

## Structure

```text
tinytools-pro/
├── main.py                # FastAPI app, routes, APIs, image processing, admin
├── asgi.py                # Production ASGI entry point
├── config.py              # Environment-based settings
├── data_store.py          # Atomic single-process JSON persistence and legacy SQLite import
├── schemas.py             # Pydantic request validation models
├── Procfile               # Production Uvicorn command
├── requirements.txt       # Pinned dependencies
├── templates/             # Jinja HTML pages
├── static/                # CSS, JavaScript, icons
├── instance/              # Local JSON data file (ignored by Git)
├── uploads/               # Reserved; uploaded images are not persisted
└── tests/                 # Pytest + HTTPX suite
```

## Privacy

No registration is collected. Task and recent-tool history stay in the browser. Favorites use a random browser identifier. Usage is logged by tool name; feedback is stored only when voluntarily submitted. Image data is processed in memory and returned as a download.

## License

No license is currently provided. All rights are reserved unless a license is added by the project owner.
