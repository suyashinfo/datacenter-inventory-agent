// Single configuration point for the web UI.
//
// Default engine is the self-hosted model: a YOLO11n detector trained on
// our own dataset, exported to ONNX, running entirely in the visitor's
// browser (assets/model/). No API key, no server, no Roboflow credits.
// The Roboflow workflow remains available as an optional engine for
// visitors who have their own Roboflow API key.
window.DCIA_CONFIG = {
  engine: "selfhosted", // "selfhosted" (default) or "roboflow"
  selfHosted: {
    modelUrl: "assets/model/dcia-yolo11n.onnx",
    metaUrl: "assets/model/model.json",
    imgsz: 512,
    confidenceThreshold: 0.3,
    classes: [
      "Server", "Network switch", "Router", "Firewall",
      "Patch panel", "Rack cabinet", "Empty rack space",
    ],
  },
  // Optional Roboflow engine (visitor supplies their own key).
  apiBase: "https://serverless.roboflow.com",
  workspace: "suyash-info-s-workspace-92fsr",
  workflowId: "data-center-inventory-pro",
  reviewThreshold: 0.5,
  rackTotalU: 42,
  videoFrameIntervalSeconds: 2,
  videoMaxFrames: 30,
};
