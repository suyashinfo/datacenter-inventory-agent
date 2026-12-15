"""SQLite inventory database: site > room > row > rack > asset."""
from __future__ import annotations

import csv
import io
import json
import sqlite3
from datetime import datetime, timezone
from pathlib import Path

SCHEMA = """
CREATE TABLE IF NOT EXISTS sites (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS rooms (
    id INTEGER PRIMARY KEY,
    site_id INTEGER NOT NULL REFERENCES sites(id),
    name TEXT NOT NULL,
    UNIQUE(site_id, name)
);
CREATE TABLE IF NOT EXISTS rows_ (
    id INTEGER PRIMARY KEY,
    room_id INTEGER NOT NULL REFERENCES rooms(id),
    name TEXT NOT NULL,
    UNIQUE(room_id, name)
);
CREATE TABLE IF NOT EXISTS racks (
    id INTEGER PRIMARY KEY,
    row_id INTEGER NOT NULL REFERENCES rows_(id),
    name TEXT NOT NULL,
    total_u INTEGER NOT NULL DEFAULT 42,
    UNIQUE(row_id, name)
);
CREATE TABLE IF NOT EXISTS captures (
    id INTEGER PRIMARY KEY,
    rack_id INTEGER REFERENCES racks(id),
    site TEXT, room TEXT, row_name TEXT, rack TEXT,
    view TEXT NOT NULL DEFAULT 'front',
    source_image TEXT,
    image_width INTEGER, image_height INTEGER,
    captured_at TEXT NOT NULL,
    raw_response TEXT
);
CREATE TABLE IF NOT EXISTS assets (
    id INTEGER PRIMARY KEY,
    capture_id INTEGER NOT NULL REFERENCES captures(id),
    rack_id INTEGER REFERENCES racks(id),
    class TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'unknown',
    view TEXT NOT NULL DEFAULT 'front',
    confidence REAL,
    bbox_x REAL, bbox_y REAL, bbox_width REAL, bbox_height REAL,
    u_position INTEGER,
    u_height INTEGER,
    serial_text TEXT,
    source_image TEXT,
    review_status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_assets_class ON assets(class);
CREATE INDEX IF NOT EXISTS idx_assets_rack ON assets(rack_id);
"""

EXPORT_COLUMNS = [
    "site", "room", "row_name", "rack", "view", "class", "category",
    "confidence", "u_position", "u_height", "serial_text",
    "bbox_x", "bbox_y", "bbox_width", "bbox_height",
    "source_image", "review_status", "created_at",
]


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


class InventoryDB:
    def __init__(self, path: str | Path = "inventory.db"):
        self.path = str(path)
        self.conn = sqlite3.connect(self.path)
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("PRAGMA foreign_keys = ON")
        self.conn.executescript(SCHEMA)
        self.conn.commit()

    def close(self) -> None:
        self.conn.close()

    def __enter__(self) -> "InventoryDB":
        return self

    def __exit__(self, *exc) -> None:
        self.close()

    # -- hierarchy ---------------------------------------------------------
    def _get_or_create(self, table: str, where: dict) -> int:
        cols = " AND ".join(f"{k} = ?" for k in where)
        row = self.conn.execute(
            f"SELECT id FROM {table} WHERE {cols}", tuple(where.values())
        ).fetchone()
        if row:
            return row["id"]
        keys = ", ".join(where)
        marks = ", ".join("?" for _ in where)
        cur = self.conn.execute(
            f"INSERT INTO {table} ({keys}) VALUES ({marks})", tuple(where.values())
        )
        return cur.lastrowid

    def ensure_rack(self, site: str, room: str, row_name: str, rack: str,
                    total_u: int = 42) -> int:
        site_id = self._get_or_create("sites", {"name": site})
        room_id = self._get_or_create("rooms", {"site_id": site_id, "name": room})
        row_id = self._get_or_create("rows_", {"room_id": room_id, "name": row_name})
        rack_id = self._get_or_create("racks", {"row_id": row_id, "name": rack})
        self.conn.execute(
            "UPDATE racks SET total_u = ? WHERE id = ?", (total_u, rack_id)
        )
        self.conn.commit()
        return rack_id

    # -- writes ------------------------------------------------------------
    def add_capture(self, *, site, room, row_name, rack, view, source_image,
                    image_width=None, image_height=None, raw_response=None,
                    total_u: int = 42) -> int:
        rack_id = None
        if rack:
            rack_id = self.ensure_rack(site or "", room or "", row_name or "",
                                       rack, total_u)
        cur = self.conn.execute(
            """INSERT INTO captures
               (rack_id, site, room, row_name, rack, view, source_image,
                image_width, image_height, captured_at, raw_response)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (rack_id, site, room, row_name, rack, view, source_image,
             image_width, image_height, _now(),
             json.dumps(raw_response) if raw_response is not None else None),
        )
        self.conn.commit()
        return cur.lastrowid

    def add_asset(self, *, capture_id, rack_id, class_name, category, view,
                  confidence, bbox, u_position, u_height, serial_text,
                  source_image, review_status) -> int:
        cur = self.conn.execute(
            """INSERT INTO assets
               (capture_id, rack_id, class, category, view, confidence,
                bbox_x, bbox_y, bbox_width, bbox_height,
                u_position, u_height, serial_text, source_image,
                review_status, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (capture_id, rack_id, class_name, category, view, confidence,
             bbox.get("x"), bbox.get("y"), bbox.get("width"), bbox.get("height"),
             u_position, u_height, serial_text, source_image,
             review_status, _now()),
        )
        self.conn.commit()
        return cur.lastrowid

    def capture_rack_id(self, capture_id: int):
        row = self.conn.execute(
            "SELECT rack_id FROM captures WHERE id = ?", (capture_id,)
        ).fetchone()
        return row["rack_id"] if row else None

    # -- reads -------------------------------------------------------------
    def list_assets(self, site=None, rack=None, class_name=None,
                    review_status=None, limit=500) -> list[dict]:
        sql = """SELECT c.site, c.room, c.row_name, c.rack, a.*
                 FROM assets a JOIN captures c ON c.id = a.capture_id WHERE 1=1"""
        params: list = []
        for column, value in (("c.site", site), ("c.rack", rack),
                              ("a.class", class_name),
                              ("a.review_status", review_status)):
            if value:
                sql += f" AND {column} = ?"
                params.append(value)
        sql += " ORDER BY c.site, c.room, c.rack, a.u_position LIMIT ?"
        params.append(limit)
        return [dict(r) for r in self.conn.execute(sql, params)]

    def export_rows(self) -> list[dict]:
        rows = self.list_assets(limit=1_000_000)
        return [{col: row.get(col) for col in EXPORT_COLUMNS} for row in rows]

    def export_csv(self) -> str:
        buffer = io.StringIO()
        writer = csv.DictWriter(buffer, fieldnames=EXPORT_COLUMNS)
        writer.writeheader()
        writer.writerows(self.export_rows())
        return buffer.getvalue()

    def export_json(self) -> str:
        return json.dumps(self.export_rows(), indent=2)

    def report(self) -> dict:
        def counts(sql):
            return {r[0]: r[1] for r in self.conn.execute(sql)}

        return {
            "total_assets": self.conn.execute(
                "SELECT COUNT(*) FROM assets").fetchone()[0],
            "total_captures": self.conn.execute(
                "SELECT COUNT(*) FROM captures").fetchone()[0],
            "by_class": counts(
                "SELECT class, COUNT(*) FROM assets GROUP BY class ORDER BY 2 DESC"),
            "by_category": counts(
                "SELECT category, COUNT(*) FROM assets GROUP BY category"),
            "by_site": counts(
                """SELECT c.site, COUNT(*) FROM assets a
                   JOIN captures c ON c.id = a.capture_id
                   GROUP BY c.site ORDER BY 2 DESC"""),
            "by_rack": counts(
                """SELECT c.rack, COUNT(*) FROM assets a
                   JOIN captures c ON c.id = a.capture_id
                   WHERE c.rack IS NOT NULL GROUP BY c.rack ORDER BY 2 DESC"""),
            "needs_review": self.conn.execute(
                "SELECT COUNT(*) FROM assets WHERE review_status = 'needs_review'"
            ).fetchone()[0],
        }
