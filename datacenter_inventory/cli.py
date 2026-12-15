"""Command line interface.

Examples:
  export ROBOFLOW_API_KEY=...        # never commit this key
  python -m datacenter_inventory ingest rack_front.jpg \
      --site "Dallas CO" --room "Transport Hall 1" --row A --rack A-01 --view front
  python -m datacenter_inventory ingest ./site_walkthrough.mp4 --rack A-01 --view back
  python -m datacenter_inventory list --rack A-01
  python -m datacenter_inventory export --format csv --out inventory.csv
  python -m datacenter_inventory report
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from .client import RoboflowWorkflowClient, WorkflowError
from .config import WorkflowConfig
from .db import InventoryDB
from .ingest import VIEWS, ingest_path
from .taxonomy import Taxonomy


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="datacenter-inventory",
        description="Build a data centre inventory database from rack, HVAC, "
                    "and power photos/videos via a Roboflow workflow.")
    parser.add_argument("--db", default="inventory.db",
                        help="SQLite database path (default: inventory.db)")
    sub = parser.add_subparsers(dest="command", required=True)

    p_ingest = sub.add_parser("ingest", help="Run the workflow on image(s)/video")
    p_ingest.add_argument("path", help="Image, video, or folder of images/videos")
    p_ingest.add_argument("--site", default="")
    p_ingest.add_argument("--room", default="")
    p_ingest.add_argument("--row", default="")
    p_ingest.add_argument("--rack", default="")
    p_ingest.add_argument("--view", choices=VIEWS, default="front",
                          help="What the capture shows (default: front)")
    p_ingest.add_argument("--total-u", type=int, default=42,
                          help="Rack height in U for position estimates")
    p_ingest.add_argument("--review-threshold", type=float, default=0.5,
                          help="Confidence below this flags an item for review")
    p_ingest.add_argument("--frame-interval", type=float, default=2.0,
                          help="Seconds between sampled video frames")
    p_ingest.add_argument("--max-frames", type=int, default=60)

    p_list = sub.add_parser("list", help="List inventoried assets")
    p_list.add_argument("--site")
    p_list.add_argument("--rack")
    p_list.add_argument("--class", dest="class_name")
    p_list.add_argument("--review-status",
                        choices=["pending", "needs_review", "confirmed"])
    p_list.add_argument("--limit", type=int, default=500)

    p_export = sub.add_parser("export", help="Export inventory as CSV or JSON")
    p_export.add_argument("--format", choices=["csv", "json"], default="csv")
    p_export.add_argument("--out", help="Output file (default: stdout)")

    sub.add_parser("report", help="Counts by class, category, site, and rack")
    sub.add_parser("init-db", help="Create the database schema and exit")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    db = InventoryDB(args.db)
    try:
        if args.command == "init-db":
            print(f"Database ready: {args.db}")
            return 0

        if args.command == "ingest":
            client = RoboflowWorkflowClient(WorkflowConfig.from_env())
            taxonomy = Taxonomy()
            try:
                results = ingest_path(
                    db, client, taxonomy, args.path,
                    frame_interval=args.frame_interval,
                    max_frames=args.max_frames,
                    site=args.site, room=args.room, row_name=args.row,
                    rack=args.rack, view=args.view, total_u=args.total_u,
                    review_threshold=args.review_threshold)
            except (WorkflowError, RuntimeError) as exc:
                print(f"Error: {exc}", file=sys.stderr)
                return 1
            for result in results:
                print(f"{result['source_image']}: "
                      f"{result['assets_stored']} assets stored, "
                      f"{result['needs_review']} flagged for review")
            print(f"Total captures: {len(results)}")
            return 0

        if args.command == "list":
            rows = db.list_assets(site=args.site, rack=args.rack,
                                  class_name=args.class_name,
                                  review_status=args.review_status,
                                  limit=args.limit)
            if not rows:
                print("No assets found.")
                return 0
            for row in rows:
                conf = (f"{row['confidence']:.2f}"
                        if row["confidence"] is not None else "  ? ")
                u = f"U{row['u_position']}" if row["u_position"] else "  -"
                print(f"[{row['site'] or '-'} / {row['rack'] or '-'} / "
                      f"{row['view']}] {u:>4}  {row['class']:<26} "
                      f"conf {conf}  {row['review_status']}")
            print(f"{len(rows)} asset(s)")
            return 0

        if args.command == "export":
            text = db.export_csv() if args.format == "csv" else db.export_json()
            if args.out:
                Path(args.out).write_text(text, encoding="utf-8")
                print(f"Wrote {args.out}")
            else:
                print(text)
            return 0

        if args.command == "report":
            print(json.dumps(db.report(), indent=2))
            return 0
    finally:
        db.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
