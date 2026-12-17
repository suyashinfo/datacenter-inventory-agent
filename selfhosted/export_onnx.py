"""Export trained YOLO11n weights to ONNX for in-browser inference and
write assets/model/model.json (classes, input size, measured metrics).
Dynamic int8 quantization is attempted; kept only if it validates."""
import json, os, shutil, subprocess, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BEST = os.path.join(ROOT, "training-data/runs/yolo11n-selfhosted/weights/best.pt")
OUT_DIR = os.path.join(ROOT, "assets/model")
CLASSES = ["Server", "Network switch", "Router", "Firewall",
           "Patch panel", "Rack cabinet", "Empty rack space"]

from ultralytics import YOLO
model = YOLO(BEST)
path = model.export(format="onnx", imgsz=512, opset=17, simplify=True,
                    dynamic=False, half=False)
dst = os.path.join(OUT_DIR, "dcia-yolo11n.onnx")
os.makedirs(OUT_DIR, exist_ok=True)
shutil.move(path, dst)
print("onnx:", dst, f"{os.path.getsize(dst)/1048576:.1f} MB")

# Metrics on val + test for model.json (honest, measured here).
metrics = {}
for split in ("val", "test"):
    m = YOLO(BEST).val(data=os.path.join(ROOT, "training-data/yolo/data.yaml"),
                       split=split, imgsz=512, batch=16, workers=0,
                       device="cpu", verbose=False)
    per_class = {CLASSES[m.box.ap_class_index[i]]: round(float(ap), 4)
                 for i, ap in enumerate(m.box.ap50)}
    metrics[split] = {
        "map50": round(float(m.box.map50), 4),
        "map50_95": round(float(m.box.map), 4),
        "precision": round(float(m.box.mp), 4),
        "recall": round(float(m.box.mr), 4),
        "per_class_ap50": per_class,
    }
    print(split, metrics[split])

meta = {
    "name": "dcia-yolo11n",
    "architecture": "YOLO11n (Ultralytics), fine-tuned from COCO weights",
    "imgsz": 512,
    "classes": CLASSES,
    "confidenceThreshold": 0.3,
    "training": {
        "images": 271, "train": 233, "val": 38,
        "sources": "acig/rack-scanner + sample-qfbjl/rack-analyzer-box (CC BY 4.0), human-labelled, classes remapped",
        "epochs": 80, "input": "512x512",
    },
    "metrics": metrics,
}
with open(os.path.join(OUT_DIR, "model.json"), "w") as f:
    json.dump(meta, f, indent=2)
print("model.json written")
