"""Settings read from the environment, file locations and fixed limits."""

import hashlib
import hmac
import os
import re
from pathlib import Path


def _env(name, default=""):
    return os.environ.get(name, default).strip()


APP_DIR = Path(__file__).parent
STATIC = APP_DIR / "static"
try:
    VERSION = (APP_DIR / "VERSION").read_text().strip()
except OSError:
    VERSION = "dev"

BIND = _env("BIND", "0.0.0.0")
PORT = int(_env("PORT", "8095"))
LOG_LEVEL = _env("LOG_LEVEL", "INFO").upper()
TOKEN = _env("REMOTE_TOKEN")
ENV_TV_ID = _env("TV_ID") or None
ENV_TV_HOST = _env("TV_HOST") or None

DATA = Path.home()
PYATV_CONF = DATA / ".pyatv.conf"             # pyatv FileStorage: pairing credentials
SETTINGS_FILE = DATA / "couchwand.json"

# App icons: Apple TV does not expose them, so look them up on the App Store by bundle ID.
APP_ICONS = _env("APP_ICONS", "on").lower() not in ("off", "0", "false", "no")
ICON_COUNTRIES = list(dict.fromkeys(c for c in (_env("APP_ICONS_COUNTRY", "us").lower(), "us") if c))
ICON_DIR = DATA / "icons"
ICON_MISS_TTL = 7 * 86400          # retry apps without an icon after a week

BUNDLE_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$")

COOKIE = "couchwand_session"
# The cookie holds a value derived from the token, not the token itself.
SESSION = hmac.new(TOKEN.encode(), b"couchwand-session", hashlib.sha256).hexdigest() if TOKEN else ""
PUBLIC_PATHS = {"/healthz", "/manifest.webmanifest", "/static/icon.svg", "/sw.js", "/static/offline.html"}

MAX_RECENTS = 8
MAX_FAVORITES = 24
PAIRING_TTL = 300                  # seconds before an abandoned pairing is cancelled
COMMAND_TIMEOUT = 15
SETUP_TIMEOUT = 60
