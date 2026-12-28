"""Create private server settings and an optional, upload-only client file."""

import argparse
import os
import re
import secrets
import tempfile
from pathlib import Path
from urllib.parse import urlsplit

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument(
    "origin", nargs="?", help="HTTPS origin for the optional sync client"
)
parser.add_argument(
    "--allow-refresh",
    metavar="ID:SHA256",
    help="Enable a single client binding on an existing server",
)
args = parser.parse_args()
if args.allow_refresh is not None:
    if args.origin or not re.fullmatch("[a-f0-9]{32}:[a-f0-9]{64}", args.allow_refresh):
        parser.error("Pass only the ID:SHA256 binding from prepare-refresh.")
    path = Path(".env")
    if path.is_symlink() or not path.is_file() or path.stat().st_uid != os.getuid():
        parser.error("Run as the owner of the existing .env in the project directory.")
    original = path.read_text(encoding="utf-8")
    if not all(
        re.search(rf"(?m)^\s*(?:export\s+)?{k}\s*=", original)
        for k in ("ADMIN_KEY", "INGEST_KEY")
    ):
        parser.error("Expected an initialized Pageshelf .env.")
    setting = "REFRESH_TARGET=" + args.allow_refresh
    existing = re.findall(r"(?m)^[ \t]*(?:export[ \t]+)?REFRESH_TARGET\b.*$", original)
    if existing and existing != [setting]:
        parser.error(
            "A different refresh target already exists. Review .env before rotating."
        )
    if not existing:
        with tempfile.NamedTemporaryFile(
            dir=path.parent, mode="w", encoding="utf-8", delete=False
        ) as f:
            f.write(
                original + ("" if original.endswith("\n") else "\n") + setting + "\n"
            )
            f.flush()
            os.fsync(f.fileno())
        os.replace(f.name, path)
    print("Refresh target configured. Recreate the server to apply it.")
    raise SystemExit(0)
if args.origin:
    url = urlsplit(args.origin)
    if (
        url.scheme != "https"
        or not url.hostname
        or url.username is not None
        or url.path not in ("", "/")
        or url.fragment
        or url.query
        or any(c.isspace() for c in args.origin)
    ):
        parser.error("Provide an HTTPS origin without credentials, path or whitespace.")
os.umask(0o077)
if Path(".env").exists() or Path("sync.env").exists():
    parser.error("Existing settings found. Refusing to replace keys.")
ingest = secrets.token_hex(32)
with Path(".env").open("x") as f:
    f.write(f"ADMIN_KEY={secrets.token_hex(32)}\nINGEST_KEY={ingest}\n")
print("Server settings saved to .env (use ADMIN_KEY to sign in).")
if args.origin:
    with Path("sync.env").open("x") as f:
        f.write(f"PAGESHELF_URL={args.origin.rstrip('/')}\nINGEST_KEY={ingest}\n")
    print(
        "Client settings saved to sync.env. Transfer this file privately, never .env."
    )
