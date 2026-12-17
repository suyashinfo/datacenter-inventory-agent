"""Verify the exported ONNX model with onnxruntime (same preprocessing and
decode as assets/selfhosted.js) on held-out test images."""
import glob, json, os, sys, time
import numpy as np
import onnxruntime as ort
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
meta = json.load(open(os.path.join(ROOT, "assets/model/model.json")))
CLASSES, SIZE = meta["classes"], meta["imgsz"]
sess = ort.InferenceSession(os.path.join(ROOT, "assets/model/dcia-yolo11n.onnx"),
                            providers=["CPUExecutionProvider"])
inp = sess.get_inputs()[0].name
print("inputs:", [(i.name, i.shape) for i in sess.get_inputs()],
      "outputs:", [(o.name, o.shape) for o in sess.get_outputs()])

def detect(path, conf=0.3):
    img = Image.open(path).convert("RGB")
    w, h = img.size
    scale = min(SIZE / w, SIZE / h)
    nw, nh = round(w * scale), round(h * scale)
    canvas = Image.new("RGB", (SIZE, SIZE), (114, 114, 114))
    canvas.paste(img.resize((nw, nh)), ((SIZE - nw) // 2, (SIZE - nh) // 2))
    x = np.asarray(canvas, dtype=np.float32) / 255.0
    x = x.transpose(2, 0, 1)[None]
    t0 = time.time()
    out = sess.run(None, {inp: x})[0][0]  # [4+nc, anchors]
    ms = (time.time() - t0) * 1000
    scores = out[4:]
    best = scores.max(axis=0); cls = scores.argmax(axis=0)
    dets = []
    pad_x, pad_y = (SIZE - nw) / 2, (SIZE - nh) / 2
    for i in np.where(best > conf)[0]:
        dets.append({
            "class": CLASSES[cls[i]], "confidence": round(float(best[i]), 3),
            "x": round(float((out[0, i] - pad_x) / scale)),
            "y": round(float((out[1, i] - pad_y) / scale)),
            "width": round(float(out[2, i] / scale)),
            "height": round(float(out[3, i] / scale)),
        })
    # class-wise NMS, IoU 0.45 (mirrors the browser decode)
    def iou(a, b):
        al, at = a["x"] - a["width"]/2, a["y"] - a["height"]/2
        ar, ab = a["x"] + a["width"]/2, a["y"] + a["height"]/2
        bl, bt = b["x"] - b["width"]/2, b["y"] - b["height"]/2
        br, bb = b["x"] + b["width"]/2, b["y"] + b["height"]/2
        iw, ih = max(0, min(ar, br)-max(al, bl)), max(0, min(ab, bb)-max(at, bt))
        inter = iw * ih
        return inter / ((ar-al)*(ab-at) + (br-bl)*(bb-bt) - inter) if inter else 0
    kept = []
    for d in sorted(dets, key=lambda d: -d["confidence"]):
        if not any(k["class"] == d["class"] and iou(k, d) >= 0.45 for k in kept):
            kept.append(d)
    return kept, ms

paths = sys.argv[1:] or sorted(
    glob.glob(os.path.join(ROOT, "training-data/yolo/images/test/*.jpg")))[:2]
for p in paths:
    dets, ms = detect(p)
    print(f"\n{os.path.basename(p)}  ({ms:.0f} ms CPU)")
    for d in dets:
        print(f"  {d['class']:<18} {d['confidence']:.2f}  "
              f"x={d['x']} y={d['y']} w={d['width']} h={d['height']}")
    if not dets:
        print("  (no detections above threshold)")
