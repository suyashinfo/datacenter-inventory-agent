// Single configuration point for the web UI.
// When the enhanced Roboflow workflow is ready, update workflowId here.
// Users can also override workspace/workflow in the Settings panel;
// overrides are kept in browser localStorage only.
window.DCIA_CONFIG = {
  apiBase: "https://serverless.roboflow.com",
  workspace: "suyash-info-s-workspace-92fsr",
  workflowId: "data-center-rack-inventory-1797300371364",
  reviewThreshold: 0.5,
  rackTotalU: 42,
  videoFrameIntervalSeconds: 2,
  videoMaxFrames: 30,
};
