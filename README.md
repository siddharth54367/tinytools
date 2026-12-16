# TINYTOOLS PRO

**Small Tools. Big Solutions.** TinyTools Pro is a free, responsive collection of 21 everyday tools built with Node.js, Express, vanilla JavaScript, and a private JSON file store. No account, paid API, or external service is required.

## Requirements

- Node.js 22.12 or newer
- npm

## Run locally

```bash
git clone <your-repository-url>
cd tinytools-pro
npm ci
cp .env.example .env
```

For local development, the default development configuration works as-is. The app creates `instance/tinytools.json` on first startup and seeds the catalog. Set a local `ADMIN_SECRET` of at least 32 characters in `.env` if you want to enable `/admin`. The `.env` file and local data are ignored by Git.

```bash
npm run dev
```

Open <http://localhost:8000>. The API reference is available at <http://localhost:8000/docs>, the OpenAPI document at <http://localhost:8000/openapi.json>, and readiness at <http://localhost:8000/healthz>. Run `npm start` for a non-watch server.

Create a secret locally when needed:

```bash
node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"
```

Keep generated values out of source control. Use separate values for `SECRET_KEY` and `ADMIN_SECRET`.

## Production and hosting

Run the app as a long-lived Node.js web service or Docker container. Production requires:

| Variable | Required | Purpose |
|---|---:|---|
| `APP_ENV` | Yes | Set to `production`; turns on secure cookies and production checks. |
| `SECRET_KEY` | Yes | Unique, stable signing secret at least 32 characters long. |
| `JSON_DATA_PATH` | Yes | Absolute `.json` path on a persistent mounted disk. |
| `ALLOWED_HOSTS` | Yes | Comma-separated public hostname(s), without a scheme or path. |
| `PORT` | Host-provided | Listening port; the server binds to `0.0.0.0`. |
| `ADMIN_SECRET` | Optional | Separate secret (at least 32 characters) that enables `/admin`. |
| `CORS_ORIGINS` | Optional | Comma-separated exact HTTP(S) origins; leave blank for same-origin use. |
| `TRUST_PROXY` | Optional | Set to `0` to disable proxy trust; production defaults to one trusted proxy hop. |

Set secrets in your hosting provider's environment/secrets manager. Never commit `.env` or put secrets in a Docker image. Configure HTTPS at the hosting provider or trusted reverse proxy.

### Deploy to Netlify

The root `netlify.toml` configures the correct build, published assets, serverless function, and route rewrite. To deploy:

1. In Netlify, choose **Add new project → Import an existing project** and select this GitHub repository and the `main` branch.
2. Keep the repository root as the base directory. Netlify reads the build command (`npm run build:netlify`), publish directory (`dist`), and functions directory (`netlify/functions`) from `netlify.toml`.
3. In **Project configuration → Environment variables**, add `SECRET_KEY` with a unique random value of at least 32 characters and make sure its scope includes **Functions**. Optionally add a separate `ADMIN_SECRET` (also at least 32 characters) to enable `/admin`. Do not add secrets to `netlify.toml` or commit them.
4. Trigger a deploy. Netlify Blobs stores the JSON document durably across function invocations and deployments; no database or separate storage credential is needed. The function uses conditional writes and retries on concurrent updates.
5. If using a custom domain, add it to `ALLOWED_HOSTS` in the Netlify environment variables, for example `tinytools.example,www.tinytools.example`. The checked-in default allows `*.netlify.app`.

The Netlify Functions request-body limit is lower than the regular server's image upload limit, so Netlify deployment caps an image upload at 4 MB to stay within the platform's request envelope. Other deployments retain the 10 MB limit. Netlify's Functions runtime and Blobs service are required for all dynamic pages and APIs; publishing the repository as static files alone will not run the application.

To preview the Netlify routing locally, set a disposable local `SECRET_KEY` and run `npx netlify-cli dev`; do not use a production secret for local development.

### JSON persistence

For long-running Node hosts, the app writes JSON atomically with private file permissions and is intentionally designed for one process and one instance. A local JSON file is not shared between instances and is lost on hosts with ephemeral filesystems after a restart or redeploy. Mount persistent storage, set `JSON_DATA_PATH` to a file on that disk, and run exactly one app instance. Do not mount the same JSON file into multiple workers.

On Netlify, the function stores the same JSON document as one site-wide Netlify Blobs object. Netlify Blobs persists across deployments and is not a relational database. Its conditional writes prevent silent overwrites for overlapping requests; sustained high write volume or complex queries call for a database instead.

If a neighboring legacy `tinytools.db` exists and the configured JSON file does not, the app performs a **read-only, one-time import** using Node's built-in SQLite support. Existing SQLite files are never modified or deleted. If the JSON file already exists, it remains the source of truth and receives only newly seeded catalog entries.

### Docker

Build the production image:

```bash
docker build -t tinytools-pro .
```

Before running, create a local `.env` and set `APP_ENV=production`, `SECRET_KEY`, `JSON_DATA_PATH=/data/tinytools.json`, and `ALLOWED_HOSTS=localhost,127.0.0.1`. Then run:

```bash
docker run --rm --env-file .env -p 8000:8000 \
  -v tinytools-data:/data \
  tinytools-pro
```

The image uses Node 22, runs as a non-root user, and listens on port 8000 by default. Change `ALLOWED_HOSTS` to include the public hostname when deploying. The mounted volume keeps JSON records across container replacements.

## Tools

- **Text:** word/character counts, case conversion, duplicate line removal, text cleaning, and whitespace cleanup.
- **Images:** image information, resizing, and compression for JPEG, PNG, and WebP (10 MB maximum; uploads are processed in memory).
- **Developer:** JSON formatting/validation, Base64 encoding/decoding, and URL component encoding/decoding.
- **Productivity:** configurable Pomodoro timer, browser-local task planner, and secure local password generator.
- **Math:** percentage/change calculations and length, weight, and temperature conversion.
- **Design:** random HEX palettes and a live CSS gradient generator.
- **Identifiers:** UUID v4 generation using the browser's secure random-number generator.
- **Discovery:** search, category filtering, featured/recent tools, and browser-scoped favorites.
- **Admin:** optional server-secret-protected usage dashboard, feedback overview, and tool catalog editing.

Tasks, recent tools, URL conversions, UUIDs, and generated passwords are handled in the browser. The app does not store text or generated passwords. Image uploads are held in memory only and are not written to disk.

## Tests and checks

```bash
npm test
npm run check
npm audit --omit=dev
```

The Node test suite covers all tool routes, page rendering, API validation and persistence, legacy SQLite import, admin sessions and CSRF protection, security headers/CORS, image metadata/resizing/compression, and upload limits.

## Project structure

```text
tinytools-pro/
├── app.js                 # Express routes, HTML rendering, image processing, admin
├── server.js              # Node.js production entry point
├── config.js              # Environment validation and configuration
├── store.js               # Atomic JSON persistence and read-only SQLite import
├── validation.js          # Request schemas
├── package.json           # Node.js scripts and runtime dependencies
├── package-lock.json      # Reproducible dependency lock
├── Dockerfile             # Portable production container
├── Procfile               # Node web process command
├── templates/             # Nunjucks HTML pages
├── static/                # CSS, browser-side JavaScript, icons
├── instance/              # Local JSON data (ignored by Git)
└── tests/                 # Node built-in test runner suite
```

## Privacy

No registration is collected. Task and recent-tool history stay in the browser. Favorites use a random browser identifier. Usage is logged by tool name; feedback is stored only when voluntarily submitted. Image data is processed in memory. Passwords and UUIDs are generated locally.

## License

No license is currently provided. All rights are reserved unless a license is added by the project owner.
