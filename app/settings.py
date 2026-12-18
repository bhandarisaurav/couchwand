"""The app's own settings file (couchwand.json): chosen TV, MAC, pinned and recent apps, scenes."""

import json

from config import BUNDLE_RE, MAX_FAVORITES, MAX_RECENTS


class Settings:
    def __init__(self, path):
        self.path = path
        self.data = {}
        self.reload()

    def reload(self):
        try:
            self.data = json.loads(self.path.read_text())
        except (OSError, ValueError):
            self.data = {}

    def save(self):
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps(self.data, indent=2) + "\n")
        tmp.replace(self.path)

    def get(self, key, default=None):
        return self.data.get(key, default)

    def update(self, **values):
        """Set keys (None removes one) and save."""
        for key, value in values.items():
            if value is None:
                self.data.pop(key, None)
            else:
                self.data[key] = value
        self.save()

    def clear(self):
        self.data = {}
        self.save()

    def add_recent(self, bundle):
        recents = self.data.get("recents", [])
        if recents and recents[0] == bundle:
            return
        self.update(recents=([bundle] + [r for r in recents if r != bundle])[:MAX_RECENTS])

    def set_favorite(self, bundle, name, on):
        if not BUNDLE_RE.match(bundle):
            raise ValueError("Bad app id")
        favs = [f for f in self.data.get("favorites", []) if f["id"] != bundle]
        if on:
            favs.append({"id": bundle, "name": name[:60] or bundle})
        self.update(favorites=favs[:MAX_FAVORITES])
