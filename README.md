# TINYTOOLS PRO

**Small Tools. Big Solutions.** TinyTools Pro is a free, responsive collection of 18 focused tools built with FastAPI, SQLite/SQLAlchemy, vanilla JavaScript, and Pillow. Alembic manages schema revisions, and Uvicorn serves the production ASGI application. No accounts, paid APIs, or external services are required.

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

Set `APP_ENV=development` in `.env`. On first startup, development mode applies the Alembic migration and initializes/seeds the SQLite database. Start using the virtual environment interpreter (plain `python app.py` may select a system Python that does not have the project dependencies installed):

```bash
.venv/bin/python app.py
```

The equivalent direct ASGI command is `.venv/bin/uvicorn main:app --reload --host 127.0.0.1 --port 8000`. Browse to <http://127.0.0.1:8000>. The API reference is at <http://127.0.0.1:8000/docs>, and readiness is at <http://127.0.0.1:8000/healthz>. Uploaded images are validated and processed in memory; they are not saved to disk.

## Production deployment

The root `Procfile` runs the ASGI entry point (`asgi:app`) with Uvicorn. A compatible hosting platform should:

1. Install dependencies with `pip install -r requirements.txt`.
2. Provide a persistent local/block disk and set `DATABASE_PATH` to a file on that mounted disk.
3. Configure the environment variables below.
4. Back up the existing database before migrating, then run `.venv/bin/alembic upgrade head` as a release/deploy step with the production environment variables available.
5. Start the `Procfile` web command, or run `.venv/bin/uvicorn asgi:app --host 0.0.0.0 --port "$PORT" --workers 1 --proxy-headers`.
6. Terminate HTTPS at a trusted reverse proxy.

The migration baseline creates ORM-managed tables and indexes if missing, adds an Alembic version marker, and seeds missing tool records without replacing existing rows. It deliberately refuses to rebuild a legacy table whose expected columns are absent. Keep a verified backup before the first production migration. Production startup fails if Alembic has not been applied.

### SQLite persistence is a hosting requirement

SQLite is a local file database. Many app hosts use ephemeral filesystems, where database writes disappear on restart or deployment. Before deploying, confirm that your chosen host offers a persistent disk mounted into the web process. For example, with a persistent volume mounted at `/var/data`, set:

```text
DATABASE_PATH=/var/data/tinytools.db
```

Keep the app to one host/instance using that disk. SQLite supports concurrent requests on the same host, but database files should not be shared between multiple app instances or placed on a network filesystem. If the chosen host cannot provide durable local disk, do not deploy this SQLite configuration expecting persistent data; select a host with persistent disk storage or plan and test a deliberate database migration separately. This project does not silently substitute another database.

### Production environment variables

| Variable | Required | Purpose |
|---|---:|---|
| `APP_ENV` | Yes | Set to `production`; requires a persistent secret, secure cookies, and disables debug/reload mode. |
| `SECRET_KEY` | Yes | Unique random value of at least 32 characters, stable across restarts. |
| `DATABASE_PATH` | Yes for production | Absolute path to the SQLite file on the persistent disk. `DATABASE_URL=sqlite:////...` is also supported. |
| `PORT` | Host-provided | Listening port; Uvicorn binds to `0.0.0.0`. |
| `ADMIN_SECRET` | Optional | Separate random secret (at least 32 characters) to enable `/admin`. |
| `CORS_ORIGINS` | Optional | Comma-separated exact browser origins allowed to make cross-origin API calls. Empty disables CORS. |
| `ALLOWED_HOSTS` | Yes in production | Comma-separated allowed hostnames for Host-header validation, for example `tinytools.example,www.tinytools.example`. |

Use the platform's secret/environment settings, not a committed `.env` file. Do not expose the database path under the static directory. The app sets HTTP-only, SameSite cookies, security headers, Content Security Policy, admin CSRF checks, limited CORS, and generic server error responses. Configure TLS and backups at the hosting layer. Swagger docs and OpenAPI are available at `/docs` and `/openapi.json`.

### Health check

Configure the host health check as `GET /healthz`. It returns HTTP 200 with a minimal status and schema version when SQLite is reachable, and HTTP 503 when the database check fails.

## Tests and checks

```bash
.venv/bin/python -m pytest -q
node --check static/js/app.js
node --check static/js/tools.js
```

The HTTPX-backed suite covers page rendering and all 18 tool routes, database migration/data preservation, health/readiness, API catalog/search/categories/favorites/usage/feedback/statistics, image info/resizing/compression for JPEG/PNG/WebP, upload restrictions and limits, admin access/CSRF, API docs, and security headers.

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
├── database.py            # SQLAlchemy engine/session and tool catalog
├── models.py              # SQLAlchemy ORM models
├── schemas.py             # Pydantic request validation models
├── alembic.ini            # Migration configuration
├── migrations/            # Versioned, data-preserving schema baseline
├── Procfile               # Production Uvicorn command
├── requirements.txt       # Pinned dependencies
├── templates/             # Jinja HTML pages
├── static/                # CSS, JavaScript, icons
├── instance/              # Local SQLite database (ignored by Git)
├── uploads/               # Reserved; uploaded images are not persisted
└── tests/                 # Pytest + HTTPX suite
```

## Privacy

No registration is collected. Task and recent-tool history stay in the browser. Favorites use a random browser identifier. Usage is logged by tool name; feedback is stored only when voluntarily submitted. Image data is processed in memory and returned as a download.

## License

No license is currently provided. All rights are reserved unless a license is added by the project owner.
