# Pageshelf

A private shelf for standalone HTML pages. Drop in a file, pick or type a category, then search by title, filename or category. Press `/` to search. Choose **Category** to group the grid or list, star frequently used pages, and open a page to run it or download the original. The illustrations are generated locally; browsing a shelf never runs uploaded code.

The server starts empty. There are no sample libraries, external fonts, analytics or runtime package installs. SQLite holds both metadata and the original UTF-8 bytes. A separate, optional upload-only client can backfill a collection and submit future files.

## Host with Docker Compose

Run from a checkout with current Docker Compose and Python 3.10+. Use a dedicated HTTPS hostname. Replace the example origin **before** generating settings.

```sh
python3 init.py https://shelf.example.org
docker compose up -d --build --wait
curl -fsS http://127.0.0.1:8080/healthz
```

`init.py` creates two mode-0600 files without printing secrets or replacing existing settings:

- `.env` stays on the host. Put its generated `ADMIN_KEY` in your password manager and use that key to sign in. `INGEST_KEY` is a separate random key.
- `sync.env` contains only `PAGESHELF_URL` and `INGEST_KEY`. Transfer it privately to the machine producing your pages. Omit the origin to skip creating this file.

Proxy the root of the HTTPS host to `http://127.0.0.1:8080`. Forward `Authorization` unmodified and allow 36 MiB request bodies. Do not cache or rewrite the HTML, strip security headers, or log request bodies or authorization headers. For a proxy on another machine, use an encrypted tunnel to loopback, or bind `SHELF_BIND` to a VPN interface restricted to the proxy. `SHELF_PORT` changes the published port. Secure cookies are on by default. Only for a local HTTP test, run `SECURE_COOKIE=false docker compose up -d --build --wait` on loopback. Never use plaintext HTTP across the network.

The container runs as a non-root user with a read-only root filesystem. The named volume `library` is mounted at `/data`. For a consistent backup, stop the service, snapshot the entire volume including any SQLite sidecars, then start it again. Keep a private backup of `.env` separately. Restore with the service stopped. `docker compose down` preserves the volume; **`down -v` destroys it**. Upgrade with `docker compose up -d --build --wait`. Rotate keys in `.env` and recreate the container, updating the client's file too. Restarting invalidates all browser sessions.

Without Docker, use current Node 24 LTS or later: `node --env-file=.env server.mjs`. It defaults to `127.0.0.1:8080` and `./data`; override `HOST`, `PORT`, `DATA_DIR` as needed. Run one instance on a local filesystem.

## Backfill and ongoing sync

The optional Python client uses only the standard library. It never crawls your home directory. Queue approved, finished files by category or place complete files in `~/.local/share/pageshelf/inbox/<category>/`. Use atomic moves for direct drops. No secrets are required to queue or plan.

```sh
python3 sync.py queue Guides /path/to/guide.html
python3 sync.py plan
```

On the **client**, copy the server-generated `sync.env` over a trusted channel. Before installing it, check that its origin is your own private instance. The timer, if already enabled, will start sending pending files once this file exists.

```sh
install -d -m 700 ~/.config/pageshelf ~/.local/lib/pageshelf
install -m 600 /secure/path/to/sync.env ~/.config/pageshelf/sync.env
install -m 700 sync.py ~/.local/lib/pageshelf/sync.py
python3 ~/.local/lib/pageshelf/sync.py sync
```

The URL must be an HTTPS origin (literal HTTP loopback is allowed for tunnels). Redirects are not followed. The client checks the ingest key before sending any document, then verifies each returned ID and SHA-256 with a second request. It extracts the title from `<title>` or uses the filename. It skips hidden paths and refuses symlinked files. A pattern check rejects some common embedded secrets; **review your files yourself**. This is not a secret scanner or sanitizer. Keep the outbox private.

For automatic retries and new arrivals on Linux:

```sh
mkdir -p ~/.config/systemd/user
install -m 644 systemd/pageshelf-sync.* ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now pageshelf-sync.timer
systemctl --user list-timers pageshelf-sync.timer
```

The timer checks every five minutes while the user manager runs. Use a persistent user manager on a headless host. Check `journalctl --user -u pageshelf-sync.service` for results. To pause, `systemctl --user disable --now pageshelf-sync.timer`. On other systems schedule `python3 sync.py sync` with the account that owns the outbox.

- `queue` copies a snapshot, not a live link. Queue a new build again when it changes. For an agent, add that step **after** successful verification, or export final artifacts into a category folder. Never watch a whole source tree.
- Identical content is deduplicated globally without changing the first item's metadata. Changed bytes are a new entry; originals are never overwritten. Editing a title or category on the server does not trigger uploads.
- `~/.local/share/pageshelf/receipts.sqlite` tracks successful sends by origin and digest. Deleting a page in the UI does not remove the local copy or automatically re-import it. After restoring a server, `sync --replay` deliberately resends everything, **including deleted pages**. Remove unwanted copies from the inbox first.
- Plan lists local pending files, not server state. Only completed uploads with verified receipts count as sent. A nonzero exit means attention is needed. Reload the library to see external uploads.

## HTTP API

Send `Authorization: Bearer <key>` and `Content-Type: application/json` for writes. Keep keys out of URLs. All routes below are relative to `/api/v1`. Browser sessions use a strict HttpOnly cookie for up to 12 hours and `X-Pageshelf: 1` on writes.

| Method and path | Key | Result |
| --- | --- | --- |
| `GET /ingest` | ingest | Authenticated readiness check |
| `POST /pages` | either | JSON fields `title`, `filename`, `category`, `html` (strings). Returns `{id, sha256}`; 201 new or 200 identical bytes. |
| `GET /pages/:id/receipt` | either | `{id, sha256}` only |
| `GET /pages?q=map&category=Guides&sort=category` | admin | Array of metadata. All filters optional. Sort: `recent`, `oldest`, `title`, `category`. |
| `GET /pages/:id/view` | admin | Sandboxed HTML |
| `GET /pages/:id/download` | admin | Original bytes as an attachment |
| `PATCH /pages/:id` | admin | Change `title`, `category` or boolean `starred`; returns metadata |
| `DELETE /pages/:id` | admin | Permanently delete; 204 |

IDs are 32 hexadecimal characters. Metadata includes `id`, `title`, `category`, `filename`, `starred` (0/1), `created` (Unix milliseconds), `size` (bytes) and `sha256`. Errors are JSON with an `error` message. The ingest key cannot list, open, download, edit or delete pages. A holder **can** add content, consume disk and test for known content. Treat it as a secret.

## Trust and compatibility

Private, single-owner software. Keep it on a trusted network or behind an access gateway with TLS, rate limits and storage monitoring. The root app shell and `/healthz` are public; library data is not. Do not enable anonymous uploads. Uploaded HTML is active code. The viewer uses an opaque sandbox and a restrictive response CSP: inline scripts and downloads are allowed, but same-origin access, local storage, network resources, external dependencies, popups and form submissions are restricted. This is not a malware sandbox. Only open trusted documents. Downloading and running a file outside the viewer loses those restrictions.

Use self-contained `.html` or `.htm` in UTF-8, up to 16 MiB per file (36 MiB JSON request limit). Bundle sidecar assets first. Files needing their own backend are not standalone. Title and category limits are 160 and 64 UTF-16 code units. Apply the same privacy policy to backups, client queues and the database. Keep all private data **outside** this checkout. Both Git and the image build use explicit allowlists; deliberately update them when adding source files.

## Develop and test

```sh
node --test
python3 test/sync_test.py
# Optional: install Playwright and Chromium in a development environment.
python3 test/browser.py
node build.mjs
```

`preview.html` is a self-contained, **session-only** local trial of the UI. Opening it never connects to a server or persists uploads. The server builds the dashboard from the same sources at startup. Tests use disposable libraries and generated keys. `src/catalog.js` is shared by the server and browser.
