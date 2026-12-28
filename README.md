# Pageshelf

A private launcher for standalone HTML pages. Upload a file and choose or create a category. Star pages to pin them above the rest. Press `/` to search titles, filenames and categories, then **Enter** to open the first match or **↓** to browse. Filter by favorites or category, or choose **Category** in the sort menu to group the list or grid. Browsing the library never runs uploaded code.

The server starts empty. There are no sample libraries, external fonts, analytics or runtime package installs. SQLite holds both metadata and the original UTF-8 bytes. A separate, optional upload-only client can backfill a collection and submit future files.

## Links and saved progress

**Copy link** in the reader gives you a stable URL like `https://shelf.example.org/?page=<id>`. It opens the page after sign-in, even if you rename or refile it. It grants no access by itself. **Download original** always returns the uploaded bytes, without saved progress or injected scripts.

In the hosted reader, each page has its own server-side save, shared across the owner's devices. There is no separate account per device. Open a page again to load the latest save. The toolbar reports pending or failed saves. Use **Library** to flush changes before leaving. If another tab saved first, the stale tab cannot overwrite it. Reopen to use the newer version. **Reset progress** clears the save across devices after confirmation; deleting the page also deletes its save.

- The reader supplies a per-page `localStorage` substitute before the page's own scripts run. For custom apps, save meaningful app state with `localStorage.setItem()` and restore with `getItem()` on startup. Save only non-sensitive data. The document cannot access the library's actual browser storage.
- The reader also remembers document scroll, static disclosures (`<details>`), and ordinary user-edited native controls such as checkboxes, text, numbers and selections. Prefer stable, unique control IDs. Restoration may dispatch `input` and `change`. Use `data-pageshelf-ignore` on a control or container to exclude automatic control capture. Password, file and hidden fields are excluded. Name-based sensitive field checks are best effort; **do not enter secrets**. Page scripts can store their own data regardless of field exclusions.
- This is not a full browser snapshot. Arbitrary JavaScript variables, canvas contents, IndexedDB, dynamic views and nested scroll regions need explicit support from the page. Normal uploads of changed HTML get their own ID and save. An explicitly paired refresh retains both. The JSON save request is capped at 1 MiB. Wait for **Saved** before closing a tab; offline or abrupt closes can lose recent changes.
- Upgrading an existing installation adds the save table on startup. No re-upload or key regeneration is needed. Data from before the upgrade cannot be retroactively recovered.

## Host with Docker Compose

Compose starts **only Pageshelf**, serving HTTP on `127.0.0.1:8080`. It does not install a reverse proxy, manage certificates or bind ports 80 and 443. Use Docker Compose and Python 3.10+ from the project directory.

```sh
python3 init.py
docker compose up -d --build --wait
curl -fsS http://127.0.0.1:8080/healthz
```

`init.py` writes `.env` with mode 0600. Keep it on the server. Save `ADMIN_KEY` in your password manager for sign-in. `INGEST_KEY` is a separate upload-only key.

**For automated uploads**, use `python3 init.py https://shelf.example.org` **instead of** the first command, substituting your existing HTTPS origin. This also creates a private `sync.env` for the client. The URL only tells the client where to send files; it does not change the server listener. If you already initialized the server, create the mode-0600 client file with `PAGESHELF_URL` and the existing `INGEST_KEY` rather than regenerating keys.

**HTTP endpoint:** Leave the default binding for a same-host upstream. For a separate host, set `SHELF_BIND` in `.env` to the server's private tunnel address and restrict access to the upstream caller. `SHELF_PORT` changes the published port. Use the resulting address for the health check. The app expects `/` at the hostname root, intact `Authorization` and security headers, and support for request bodies up to 36 MiB. Keep responses uncached and credentials out of logs.

Browser sessions use secure cookies by default. Keep HTTPS on the browser-facing side. Only for a loopback HTTP test, run `SECURE_COOKIE=false docker compose up -d --build --wait`.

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

To deliver one finished page immediately and get its link on stdout:

```sh
python3 ~/.local/lib/pageshelf/sync.py publish Guides /path/to/guide.html
```

`publish` queues a private copy, sends only that file and verifies the ID and digest before printing the URL. Run it after testing each finished artifact. Repeating it returns the same link for identical bytes, or recreates a deleted page if explicitly published again. A failed delivery leaves the queued copy available for `sync`. Only the upgraded UI understands reader links.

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
- Identical content is deduplicated globally without changing the first item's metadata. Changed bytes uploaded this way are a new entry; normal uploads never overwrite originals. Editing a title or category on the server does not trigger uploads.
- `~/.local/share/pageshelf/receipts.sqlite` tracks successful sends by origin and digest. Deleting a page in the UI does not remove the local copy or automatically re-import it. After restoring a server, `sync --replay` deliberately resends everything, **including deleted pages**. Remove unwanted copies from the inbox first.
- Plan lists local pending files, not server state. Only completed uploads with verified receipts count as sent. A nonzero exit means attention is needed. Reload the library to see external uploads.

## Optional: keep one report link current

For a trusted, periodically regenerated report, first `publish` it normally. Then run these steps once:

1. On the client, run `python3 sync.py prepare-refresh PAGE_ID` using the ID from the reader link. This checks the receipt, creates a private `~/.config/pageshelf/refresh.env` and prints an `ID:SHA256` binding. Only the binding goes to the server. Never paste the client key into the shell or a URL.
2. On the server, from the project directory, run `python3 init.py --allow-refresh ID:SHA256` with that binding, then `docker compose up -d --build --wait`. Existing keys and library data stay in place. Recreating the server signs out browser sessions.
3. On the client, regenerate the file and run `python3 sync.py refresh PAGE_ID /path/to/report.html`. This checks the current receipt, conditionally replaces the content and verifies the resulting digest. It prints the same link and adds **no** outbox copies. Schedule that command after each successful build. Reopen the link to see changes; already open tabs keep their loaded version.

Refresh is disabled by default. Only one page is paired at a time. The dedicated bearer can check that page’s receipt and replace its HTML, not read the library, create pages, delete anything or edit metadata. A trusted writer can change executable content and access the page’s saved state through that content. Keep the key as private as the original document. The upload key does not gain edit rights. To revoke, remove `REFRESH_TARGET` from the server `.env` and recreate the service. To rotate, also retire the private client file and pair again.

The operation preserves ID, title, filename, category, creation time, star and reader save. Use compatible HTML and stable control IDs. The previous bytes are **not** versioned on the server; keep a private backup if needed. Publishing uses ordinary snapshot semantics even after pairing. The outbox retains the initial snapshot and historical send receipt; `sync --replay` could re-add that older snapshot as a separate page. A deleted target is never recreated by `refresh`. A concurrent change or duplicate of another page fails without overwriting either document. Regenerate before retrying.

## HTTP API

Send `Authorization: Bearer <key>` and `Content-Type: application/json` for writes. Keep keys out of URLs. All routes below are relative to `/api/v1`. Browser sessions use a strict HttpOnly cookie for up to 12 hours and `X-Pageshelf: 1` on writes.

| Method and path | Key | Result |
| --- | --- | --- |
| `GET /ingest` | ingest | Authenticated readiness check |
| `POST /pages` | admin or ingest | JSON fields `title`, `filename`, `category`, `html` (strings). Returns `{id, sha256}`; 201 new or 200 identical bytes. |
| `GET /pages/:id/receipt` | admin, ingest or paired refresh | `{id, sha256}` only |
| `PUT /pages/:id/content` | paired refresh only | `{previous, html}` with current lowercase SHA-256. Returns `{id, sha256}`; stale digest or duplicate: 409. |
| `GET /pages?q=map&category=Guides&sort=category` | admin | Array of metadata. All filters optional. Sort: `recent`, `oldest`, `title`, `category`. |
| `GET /pages/:id/view` | admin | Sandboxed HTML. The reader adds `?memory=1` for the progress bridge. |
| `GET /pages/:id/state` | admin | `{revision, state}`; initially `{"revision":0,"state":{}}` |
| `PUT /pages/:id/state` | admin | Replace the state object with `{revision, state}` using the current revision. Returns `{revision}`. Send an empty state to reset. Stale revision: 409. |
| `GET /pages/:id/download` | admin | Original bytes as an attachment |
| `PATCH /pages/:id` | admin | Change `title`, `category` or boolean `starred`; returns metadata |
| `DELETE /pages/:id` | admin | Permanently delete; 204 |

IDs are 32 hexadecimal characters. Metadata includes `id`, `title`, `category`, `filename`, `starred` (0/1), `created` (Unix milliseconds), `size` (bytes) and `sha256`. Errors are JSON with an `error` message. The ingest key cannot list, open, download, edit or delete pages. A holder **can** add content, consume disk and test for known content. Treat it as a secret.

## Trust and compatibility

Private, single-owner software. Keep it on a trusted network or behind an access gateway with TLS, rate limits and storage monitoring. The root app shell and `/healthz` are public; library data is not. Do not enable anonymous uploads. Uploaded HTML is active code. The viewer uses an opaque sandbox and a restrictive response CSP: inline scripts and downloads are allowed, but same-origin access, native local storage, network resources, external dependencies, popups and form submissions are restricted. This is not a malware sandbox. Only open trusted documents. Downloading and running a file outside the viewer loses those restrictions.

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