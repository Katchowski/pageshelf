"""Create private server settings and an optional, upload-only client file."""

import argparse
import os
import secrets
from pathlib import Path
from urllib.parse import urlsplit

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("origin", nargs="?", help="HTTPS origin for the optional sync client")
args = parser.parse_args()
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
    print("Client settings saved to sync.env. Transfer this file privately, never .env.")
