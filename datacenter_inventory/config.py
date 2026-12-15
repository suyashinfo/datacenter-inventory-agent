"""Single configuration point for the Roboflow workflow connection.

Defaults point at Suyash's current workflow. When the enhanced workflow is
ready, change WORKFLOW_ID here (or set the environment variables) — nothing
else in the codebase hard-codes the workspace or workflow.

The API key is read from the ROBOFLOW_API_KEY environment variable only.
Never commit a real key to this repository.
"""
from __future__ import annotations

import os
from dataclasses import dataclass

DEFAULT_WORKSPACE = "suyash-info-s-workspace-92fsr"
DEFAULT_WORKFLOW_ID = "data-center-rack-inventory-1797300371364"
DEFAULT_API_BASE = "https://serverless.roboflow.com"


@dataclass
class WorkflowConfig:
    workspace: str = DEFAULT_WORKSPACE
    workflow_id: str = DEFAULT_WORKFLOW_ID
    api_base: str = DEFAULT_API_BASE
    api_key: str | None = None

    @classmethod
    def from_env(cls) -> "WorkflowConfig":
        return cls(
            workspace=os.environ.get("ROBOFLOW_WORKSPACE", DEFAULT_WORKSPACE),
            workflow_id=os.environ.get("ROBOFLOW_WORKFLOW_ID", DEFAULT_WORKFLOW_ID),
            api_base=os.environ.get("ROBOFLOW_API_BASE", DEFAULT_API_BASE),
            api_key=os.environ.get("ROBOFLOW_API_KEY"),
        )

    @property
    def endpoint(self) -> str:
        return f"{self.api_base}/{self.workspace}/workflows/{self.workflow_id}"
