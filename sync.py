"""Explicit, one-way HTML outbox for Pageshelf. Python 3.10+, standard library only."""

import argparse
import hashlib
import html
import http.client
import json
import os
import re
import secrets
import sqlite3
import sys
import tempfile
from contextlib import closing
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path.home() / ".local/share/pageshelf"
INBOX = ROOT / "inbox"
CONFIG = Path.home() / ".config/pageshelf/sync.env"
LIMIT = 16 * 1024 * 1024
BLOCK = re.compile(
    r"-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----|\b(?:gh[pousr]_|sk-)[\w-]{28,}"
    r'|\b(?:api[_-]?key|password|passwd|secret|access[_-]?token)["\']?\s*[:=]\s*["\'][^"\'\s]{6,}'
    r"|\bhttps?://[^\s/:<>]+:[^\s/<>@]+@",
    re.IGNORECASE,
)


def valid_name(name, limit):
    return (
        name
        and name == name.strip()
        and not name.startswith(".")
        and not re.search(r"[\\/\x00-\x1f\x7f]", name)
        and len(name.encode("utf-16-le")) <= 2 * limit
    )


def inspect(path):
    if (
        not valid_name(path.name, 255)
        or path.suffix.lower() not in {".htm", ".html"}
        or path.is_symlink()
        or not path.is_file()
    ):
        raise ValueError("Use a regular, non-hidden .html or .htm file, not a symlink.")
    with path.open("rb") as f:
        raw = f.read(LIMIT + 1)
    if len(raw) > LIMIT:
        raise ValueError("Over 16 MiB.")
    text = raw.decode("utf-8")
    if "\x00" in text or not text.strip() or BLOCK.search(text):
        raise ValueError("Empty, binary or possible embedded secret; review locally.")
    return raw, hashlib.sha256(raw).hexdigest()


def queue(category, source):
    if not valid_name(category, 64):
        raise ValueError("Choose a single category name, up to 64 characters.")
    raw, digest = inspect(source)
    folder = INBOX / category
    if folder.is_symlink():
        raise ValueError("Symlinked category refused.")
    folder.mkdir(mode=0o700, exist_ok=True)
    dest = folder / source.name
    if dest.exists() and (dest.is_symlink() or inspect(dest)[1] != digest):
        dest = folder / (source.stem[:40] + "-" + digest[:16] + source.suffix)
    with tempfile.NamedTemporaryFile(dir=folder, prefix=".queued-") as tmp:
        tmp.write(raw)
        tmp.flush()
        os.fsync(tmp.fileno())
        try:
            os.link(tmp.name, dest)
        except FileExistsError:
            if inspect(dest)[1] != digest:
                raise ValueError("Queue collision; use another filename.")
    return dest, raw, digest


def configuration(path=CONFIG, field="INGEST_KEY"):
    if path.is_symlink() or not path.is_file():
        raise ValueError(f"Configure {path} first.")
    if path.stat().st_mode & 0o077 or path.stat().st_uid != os.getuid():
        raise ValueError(f"Use a private {path.name} owned by this user, mode 0600.")
    settings = {}
    for line in path.read_text().splitlines():
        if line.strip() and not line.lstrip().startswith("#"):
            k, _, v = line.partition("=")
            settings[k.strip()] = v.strip()
    url = settings.get("PAGESHELF_URL", "").rstrip("/")
    u = urlsplit(url)
    if not u.hostname or u.username is not None or u.path or u.query or u.fragment:
        raise ValueError("Specify only an origin, without credentials or a path.")
    if u.scheme != "https" and not (
        u.scheme == "http" and u.hostname in {"127.0.0.1", "::1"}
    ):
        raise ValueError("Use HTTPS or an HTTP loopback tunnel.")
    key = settings.get(field, "")
    if not re.fullmatch(r"[a-zA-Z0-9_-]{32,128}", key):
        raise ValueError(f"Invalid {field} format.")
    return url, key


def request(url, key, path, body=None, *, method=None):
    u = urlsplit(url)
    connection = (
        http.client.HTTPSConnection
        if u.scheme == "https"
        else http.client.HTTPConnection
    )
    with closing(connection(u.hostname, u.port, timeout=60)) as conn:
        data = None if body is None else json.dumps(body, ensure_ascii=False).encode()
        conn.request(
            method or ("GET" if data is None else "POST"),
            "/api/v1/" + path,
            body=data,
            headers={
                "Content-Type": "application/json",
                "Authorization": "Bearer " + key,
            },
        )
        response = conn.getresponse()
        if response.status not in (200, 201):
            raise ValueError(f"API returned HTTP {response.status}.")
        reply = json.loads(response.read(4096))
        if not isinstance(reply, dict):
            raise http.client.HTTPException("Invalid API response.")
        return reply


def current_digest(url, key, ident):
    row = request(url, key, f"pages/{ident}/receipt")
    digest = row.get("sha256")
    if (
        row.get("id") != ident
        or not isinstance(digest, str)
        or not re.fullmatch("[0-9a-f]{64}", digest)
    ):
        raise ValueError("Unexpected receipt.")
    return digest


def refresh(ident, source):
    if not re.fullmatch("[0-9a-f]{32}", ident):
        raise ValueError("Expected a page ID.")
    config = CONFIG.with_name("refresh.env")
    if source is None:
        url, ingest = configuration()
        current_digest(url, ingest, ident)  # Confirm an existing page before pairing.
        key = secrets.token_hex(32)
        with config.open("x", encoding="utf-8") as f:
            f.write(f"PAGESHELF_URL={url}\nREFRESH_KEY={key}\n")
        # Only the verifier goes to the server. Never print the bearer credential.
        return ident + ":" + hashlib.sha256(key.encode()).hexdigest()

    url, key = configuration(config, "REFRESH_KEY")
    previous = current_digest(url, key, ident)
    raw, digest = inspect(source)
    if previous != digest:
        result = request(
            url,
            key,
            f"pages/{ident}/content",
            {"previous": previous, "html": raw.decode("utf-8")},
            method="PUT",
        )
        if result != {"id": ident, "sha256": digest}:
            raise ValueError("Unexpected update response.")
    if current_digest(url, key, ident) != digest:
        raise ValueError("Remote verification failed.")
    return f"{url}/?page={ident}"


def deliver(url, key, path, raw, digest):
    text = raw.decode("utf-8")
    match = re.search(r"<title\b[^>]*>([^<]*)</title>", text[:131072], re.IGNORECASE)
    title = " ".join(html.unescape(match[1]).split()) if match else ""
    title = (title or path.stem).encode("utf-16-le")[:320].decode("utf-16-le", "ignore")
    payload = {
        "filename": path.name,
        "category": path.parent.name,
        "title": title,
        "html": text,
    }
    receipt = request(url, key, "pages", payload)
    ident = receipt.get("id")
    if (
        not isinstance(ident, str)
        or not re.fullmatch("[0-9a-f]{32}", ident)
        or receipt.get("sha256") != digest
    ):
        raise ValueError("Invalid receipt.")
    if request(url, key, f"pages/{ident}/receipt") != {"id": ident, "sha256": digest}:
        raise ValueError("Remote verification failed.")
    return ident


ERRORS = (ValueError, OSError, sqlite3.Error, http.client.HTTPException)


def check_endpoint(url, key):
    if request(url, key, "ingest") != {"ready": True}:
        raise ValueError("Not a Pageshelf ingestion endpoint.")


def send_file(db, url, key, path, raw, digest):
    ident = deliver(url, key, path, raw, digest)
    with db:
        db.execute("INSERT OR REPLACE INTO sent VALUES (?,?,?)", (url, digest, ident))
    return ident


def process(db, send, replay):
    url, key = configuration() if send or CONFIG.exists() else ("", "")
    pending = verified = failed = 0
    checked = False
    seen = set()
    for folder in sorted(INBOX.iterdir()):
        if (
            folder.is_symlink()
            or not folder.is_dir()
            or not valid_name(folder.name, 64)
        ):
            continue
        for path in sorted(folder.iterdir()):
            if path.name.startswith(".") or path.suffix.lower() not in {
                ".htm",
                ".html",
            }:
                continue
            try:
                raw, digest = inspect(path)
                if digest in seen:
                    continue
                seen.add(digest)
                if (
                    not replay
                    and db.execute(
                        "SELECT 1 FROM sent WHERE origin=? AND digest=?", (url, digest)
                    ).fetchone()
                ):
                    continue
                pending += 1
                if not send:
                    print(path.relative_to(INBOX))
                    continue
                if not checked:
                    check_endpoint(url, key)
                    checked = True
                send_file(db, url, key, path, raw, digest)
                verified += 1
            except ERRORS as exc:
                failed += 1
                print("Failed:", path.relative_to(INBOX), str(exc), file=sys.stderr)
                if send and pending and not checked:
                    break
        if send and pending and not checked:
            break
    print(f"{pending - verified} pending in scan, {verified} verified, {failed} errors")
    return int(failed > 0)


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    subs = parser.add_subparsers(dest="command", required=True)
    for command, help_text in [
        ("queue", "Copy one finished file into a private category"),
        ("publish", "Queue one file, send it now and print its verified reader URL"),
    ]:
        enqueue = subs.add_parser(command, help=help_text)
        enqueue.add_argument("category")
        enqueue.add_argument("source", type=Path)
    link = subs.add_parser(
        "prepare-refresh",
        help="Generate a private refresh key and print its server binding",
    )
    link.add_argument("id")
    update = subs.add_parser(
        "refresh",
        help="Replace and verify one explicitly paired document without queuing it",
    )
    update.add_argument("id")
    update.add_argument("source", type=Path)
    subs.add_parser("plan", help="List pending files without network access")
    submit = subs.add_parser("sync", help="Send pending files and verify receipts")
    submit.add_argument(
        "--replay",
        action="store_true",
        help="Re-send even previously verified pages, including deleted ones",
    )
    try:
        args = parser.parse_args()
        if args.command in {"prepare-refresh", "refresh"}:
            print(refresh(args.id, getattr(args, "source", None)))
            return 0
        if INBOX.is_symlink() or ROOT.is_symlink():
            raise ValueError("Outbox must not be a symlink.")
        INBOX.mkdir(parents=True, mode=0o700, exist_ok=True)
        if args.command in {"queue", "publish"}:
            path, raw, digest = queue(args.category, args.source)
            if args.command == "queue":
                print("Queued", path.relative_to(INBOX))
                return 0
        with closing(sqlite3.connect(ROOT / "receipts.sqlite")) as db:
            db.execute(
                "CREATE TABLE IF NOT EXISTS sent (origin TEXT, digest TEXT, id TEXT, PRIMARY KEY(origin,digest))"
            )
            if args.command == "publish":
                url, key = configuration()
                check_endpoint(url, key)
                ident = send_file(db, url, key, path, raw, digest)
                print(f"{url}/?page={ident}")
                return 0
            return process(db, args.command == "sync", getattr(args, "replay", False))
    except ERRORS as exc:
        print("Pageshelf:", exc, file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
