"""Shared class taxonomy for data centre inventory.

The canonical taxonomy lives in ``taxonomy.json`` at the repository root so
the static web UI and this package read exactly the same class list.
"""
from __future__ import annotations

import json
import os
from pathlib import Path


def _candidate_paths() -> list[Path]:
    paths = []
    env = os.environ.get("DCIA_TAXONOMY")
    if env:
        paths.append(Path(env))
    pkg_dir = Path(__file__).resolve().parent
    paths += [
        Path.cwd() / "taxonomy.json",
        pkg_dir.parent / "taxonomy.json",
        pkg_dir / "taxonomy.json",
    ]
    return paths


def load_taxonomy() -> dict:
    for path in _candidate_paths():
        if path.is_file():
            with path.open(encoding="utf-8") as fh:
                return json.load(fh)
    raise FileNotFoundError(
        "taxonomy.json not found. Run from the repository root or set "
        "DCIA_TAXONOMY to its path."
    )


class Taxonomy:
    """Maps raw model labels to canonical classes with active/passive category."""

    def __init__(self, data: dict | None = None):
        data = data if data is not None else load_taxonomy()
        self.classes: list[dict] = data["classes"]
        self._by_key: dict[str, dict] = {}
        for entry in self.classes:
            self._by_key[entry["name"].strip().lower()] = entry
            for alias in entry.get("aliases", []):
                self._by_key[alias.strip().lower()] = entry

    def lookup(self, raw_label: str) -> dict:
        """Return taxonomy entry for a raw label; unknown labels pass through."""
        entry = self._by_key.get(str(raw_label).strip().lower())
        if entry is not None:
            return entry
        return {
            "name": str(raw_label),
            "category": "unknown",
            "rack_mounted": False,
            "aliases": [],
        }

    def canonical_name(self, raw_label: str) -> str:
        return self.lookup(raw_label)["name"]

    def category(self, raw_label: str) -> str:
        return self.lookup(raw_label)["category"]
