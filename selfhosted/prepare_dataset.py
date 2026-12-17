"""Build YOLO-format dataset from training-data/manifest.json (7 classes).
Also extracts a held-out test set from rack-analyzer-box/test images that
were not part of the 271-image manifest. Images are symlinked, not copied."""
import collections, json, os, shutil

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CLASSES = ["Server", "Network switch", "Router", "Firewall",
           "Patch panel", "Rack cabinet", "Empty rack space"]
MAPPING = {"big-server": "Server", "network-switch": "Network switch",
           "patch-panel": "Patch panel", "firewall": "Firewall",
           "thread-router": "Router", "xb6": "Router",
           "rack": "Rack cabinet", "available-RU": "Empty rack space"}
OUT = os.path.join(ROOT, "training-data", "yolo")

def write_item(split, name, path, w, h, anns):
    img_dir = os.path.join(OUT, "images", split)
    lbl_dir = os.path.join(OUT, "labels", split)
    os.makedirs(img_dir, exist_ok=True); os.makedirs(lbl_dir, exist_ok=True)
    dst = os.path.join(img_dir, name)
    if os.path.lexists(dst): os.remove(dst)
    os.symlink(path, dst)
    lines = []
    for a in anns:
        cx = (a["xmin"] + a["xmax"]) / 2 / w; cy = (a["ymin"] + a["ymax"]) / 2 / h
        bw = (a["xmax"] - a["xmin"]) / w; bh = (a["ymax"] - a["ymin"]) / h
        cx, cy = min(max(cx, 0), 1), min(max(cy, 0), 1)
        bw, bh = min(max(bw, 0.001), 1), min(max(bh, 0.001), 1)
        lines.append(f"{CLASSES.index(a['class'])} {cx:.6f} {cy:.6f} {bw:.6f} {bh:.6f}")
    with open(os.path.join(lbl_dir, os.path.splitext(name)[0] + ".txt"), "w") as f:
        f.write("\n".join(lines) + "\n")

manifest = json.load(open(os.path.join(ROOT, "training-data", "manifest.json")))
if os.path.exists(OUT): shutil.rmtree(OUT)
counts = collections.Counter()
for item in manifest:
    split = "val" if item["split"] == "valid" else "train"
    write_item(split, item["upload_name"], item["path"],
               item["width"], item["height"], item["annotations"])
    counts[split] += 1

# Held-out test: rack-analyzer-box test split, excluding manifest images.
used = {m["path"] for m in manifest}
base = os.path.join(ROOT, "training-data", "rack-analyzer-box", "test")
d = json.load(open(os.path.join(base, "_annotations.coco.json")))
cats = {c["id"]: c["name"] for c in d["categories"]}
by_image = collections.defaultdict(list)
for a in d["annotations"]:
    t = MAPPING.get(cats.get(a["category_id"], ""))
    if t:
        x, y, w, h = a["bbox"]
        by_image[a["image_id"]].append({"class": t, "xmin": x, "ymin": y,
                                        "xmax": x + w, "ymax": y + h})
for img in d["images"]:
    path = os.path.join(base, img["file_name"])
    anns = by_image.get(img["id"], [])
    if not anns or path in used or counts["test"] >= 40: continue
    write_item("test", "test-" + img["file_name"], path,
               img["width"], img["height"], anns)
    counts["test"] += 1

with open(os.path.join(OUT, "data.yaml"), "w") as f:
    f.write(f"path: {OUT}\ntrain: images/train\nval: images/val\ntest: images/test\n")
    f.write("names:\n" + "".join(f"  {i}: {c}\n" for i, c in enumerate(CLASSES)))
print("dataset:", dict(counts), "classes:", CLASSES)
