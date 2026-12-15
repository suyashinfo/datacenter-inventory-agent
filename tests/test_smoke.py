"""Smoke tests using a mocked (sample) workflow response. No network, no key."""
import json
import os
import struct
import tempfile
import unittest
from pathlib import Path

from datacenter_inventory.cli import main
from datacenter_inventory.client import RoboflowWorkflowClient, normalise_outputs
from datacenter_inventory.config import WorkflowConfig
from datacenter_inventory.db import InventoryDB
from datacenter_inventory.geometry import dedupe_detections, estimate_u_position, iou
from datacenter_inventory.ingest import image_dimensions, ingest_path
from datacenter_inventory.taxonomy import Taxonomy

FIXTURE = Path(__file__).parent / "fixtures" / "mock_workflow_response.json"


def fake_png(width=1000, height=1000):
    return (b"\x89PNG\r\n\x1a\n" + b"\x00\x00\x00\x0dIHDR"
            + struct.pack(">II", width, height) + b"\x08\x02\x00\x00\x00")


class TaxonomyTest(unittest.TestCase):
    def test_alias_and_category(self):
        tax = Taxonomy()
        self.assertEqual(tax.canonical_name("switch"), "Network switch")
        self.assertEqual(tax.category("HVAC unit"), "passive")
        self.assertEqual(tax.category("Server"), "active")
        self.assertEqual(tax.category("Something Else"), "unknown")


class GeometryTest(unittest.TestCase):
    def test_iou_and_dedupe(self):
        a = {"x": 500, "y": 300, "width": 700, "height": 90,
             "class": "Server", "confidence": 0.88}
        b = dict(a, x=505, confidence=0.61)
        self.assertGreater(iou(a, b), 0.5)
        self.assertEqual(len(dedupe_detections([a, b])), 1)

    def test_u_estimate_within_rack(self):
        rack = {"x": 500, "y": 500, "width": 800, "height": 950}
        top_item = {"x": 500, "y": 180, "width": 700, "height": 60}
        u_pos, u_h = estimate_u_position(top_item, 1000, rack_box=rack, total_u=42)
        self.assertTrue(35 <= u_pos <= 42)
        self.assertGreaterEqual(u_h, 1)


class IngestTest(unittest.TestCase):
    def setUp(self):
        os.environ["DCIA_MOCK_RESPONSE"] = str(FIXTURE)
        self.tmp = tempfile.TemporaryDirectory()
        self.db_path = str(Path(self.tmp.name) / "inventory.db")
        self.image = Path(self.tmp.name) / "rack_front.png"
        self.image.write_bytes(fake_png())

    def tearDown(self):
        os.environ.pop("DCIA_MOCK_RESPONSE", None)
        self.tmp.cleanup()

    def test_image_dimensions(self):
        self.assertEqual(image_dimensions(fake_png(800, 600)), (800, 600))

    def test_mock_ingest_and_report(self):
        db = InventoryDB(self.db_path)
        results = ingest_path(
            db, RoboflowWorkflowClient(WorkflowConfig()), Taxonomy(),
            self.image, site="Sample Site", room="Hall 1", row_name="A",
            rack="A-01", view="front")
        # 6 sample detections, 1 overlapping duplicate removed -> 5 stored,
        # the 0.42-confidence server flagged for review.
        self.assertEqual(results[0]["assets_stored"], 5)
        self.assertEqual(results[0]["needs_review"], 1)
        report = db.report()
        self.assertEqual(report["total_assets"], 5)
        self.assertEqual(report["by_rack"]["A-01"], 5)
        self.assertIn("Server", db.export_csv())
        self.assertEqual(len(json.loads(db.export_json())), 5)
        db.close()

    def test_cli_round_trip(self):
        self.assertEqual(main(["--db", self.db_path, "ingest", str(self.image),
                               "--site", "Sample Site", "--rack", "A-01",
                               "--view", "front"]), 0)
        self.assertEqual(main(["--db", self.db_path, "list"]), 0)
        self.assertEqual(main(["--db", self.db_path, "report"]), 0)
        out = Path(self.tmp.name) / "inventory.csv"
        self.assertEqual(main(["--db", self.db_path, "export",
                               "--format", "csv", "--out", str(out)]), 0)
        self.assertIn("Network switch", out.read_text())


class ClientTest(unittest.TestCase):
    def test_normalise_outputs(self):
        payload = json.loads(FIXTURE.read_text())
        outputs = normalise_outputs(payload)
        self.assertEqual(outputs["total_detected"], 5)


if __name__ == "__main__":
    unittest.main()
