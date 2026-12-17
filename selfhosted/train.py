"""Train the self-hosted detector: YOLO11n fine-tune on the 271-image dataset.

Why YOLO11n: this machine has ~1.5 effective CPU cores and no GPU.
Benchmark (Dec 2026): yolo11n@512 ~93 s/epoch incl. validation;
yolo11s and RF-DETR (ViT backbone) are 3-6x slower per epoch and would
take 6+ hours. YOLO11n pretrained on COCO, fine-tuned at 640px, is the
pragmatic CPU choice. Ultralytics YOLO is AGPL-3.0 licensed; see README.

Usage: .venv-train/bin/python selfhosted/train.py
"""
import time
import torch
from ultralytics import YOLO

torch.set_num_threads(2)
t0 = time.time()
model = YOLO("yolo11n.pt")  # COCO-pretrained weights, downloaded by ultralytics
model.train(
    data="training-data/yolo/data.yaml",
    epochs=80, patience=25, imgsz=512, batch=16, workers=0,
    device="cpu", seed=42, deterministic=True,
    lr0=0.01, cos_lr=True, warmup_epochs=3,
    mosaic=0.5, close_mosaic=10, mixup=0.0,
    fliplr=0.5, flipud=0.0, degrees=0.0, translate=0.1, scale=0.5,
    hsv_h=0.015, hsv_s=0.5, hsv_v=0.4,
    project="training-data/runs", name="yolo11n-selfhosted",
    exist_ok=True, plots=True, val=True, verbose=True,
)
print(f"TRAINING DONE in {(time.time()-t0)/60:.1f} min")

best = YOLO("training-data/runs/yolo11n-selfhosted/weights/best.pt")
for split in ("val", "test"):
    m = best.val(data="training-data/yolo/data.yaml", split=split,
                 imgsz=512, batch=16, workers=0, device="cpu", verbose=False)
    print(f"[{split}] mAP50={m.box.map50:.4f} mAP50-95={m.box.map:.4f} "
          f"P={m.box.mp:.4f} R={m.box.mr:.4f}")
    names = best.names
    for i, ap in enumerate(m.box.ap50):
        print(f"[{split}] {names[m.box.ap_class_index[i]]}: AP50={ap:.4f}")
