"""Client for the Roboflow serverless workflow endpoint.

POST {api_base}/{workspace}/workflows/{workflow_id}
Header: Authorization: Bearer <ROBOFLOW_API_KEY>
Body:   {"inputs": {"image": {"type": "base64", "value": "..."}}}
        (or {"type": "url", "value": "https://..."} for hosted images)

Expected outputs: output_image, inventory_by_type, total_detected,
inventory_items (list of {x, y, width, height, class, confidence}),
detection_error.

For offline development and tests, set DCIA_MOCK_RESPONSE to the path of a
JSON file containing a saved workflow response; the client returns it
instead of calling the network. Mock data must never be presented as a
real detection result.
"""
from __future__ import annotations

import base64
import json
import os
import urllib.error
import urllib.request
from pathlib import Path

from .config import WorkflowConfig


class WorkflowError(RuntimeError):
    pass


def normalise_outputs(payload: dict) -> dict:
    """Accept both {"outputs": [{...}]} and a bare outputs object."""
    if isinstance(payload, dict):
        outputs = payload.get("outputs")
        if isinstance(outputs, list) and outputs:
            return outputs[0]
        if isinstance(outputs, dict):
            return outputs
    return payload if isinstance(payload, dict) else {}


class RoboflowWorkflowClient:
    def __init__(self, config: WorkflowConfig | None = None, timeout: float = 120.0):
        self.config = config or WorkflowConfig.from_env()
        self.timeout = timeout

    def run_on_image_bytes(self, image_bytes: bytes) -> dict:
        encoded = base64.b64encode(image_bytes).decode("ascii")
        return self._run({"type": "base64", "value": encoded})

    def run_on_image_url(self, url: str) -> dict:
        return self._run({"type": "url", "value": url})

    def run_on_image_path(self, path: str | Path) -> dict:
        return self.run_on_image_bytes(Path(path).read_bytes())

    def _run(self, image_input: dict) -> dict:
        mock = os.environ.get("DCIA_MOCK_RESPONSE")
        if mock:
            with open(mock, encoding="utf-8") as fh:
                return normalise_outputs(json.load(fh))

        if not self.config.api_key:
            raise WorkflowError(
                "ROBOFLOW_API_KEY environment variable is not set. "
                "Export your Roboflow API key before running ingest."
            )
        body = json.dumps({"inputs": {"image": image_input}}).encode("utf-8")
        request = urllib.request.Request(
            self.config.endpoint,
            data=body,
            method="POST",
            headers={
                "Authorization": f"Bearer {self.config.api_key}",
                "Content-Type": "application/json",
            },
        )
        try:
            with urllib.request.urlopen(request, timeout=self.timeout) as response:
                payload = json.loads(response.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode("utf-8", errors="replace")[:500]
            raise WorkflowError(
                f"Roboflow workflow request failed: HTTP {exc.code} {detail}"
            ) from exc
        except urllib.error.URLError as exc:
            raise WorkflowError(f"Roboflow workflow request failed: {exc.reason}") from exc

        outputs = normalise_outputs(payload)
        error = outputs.get("detection_error")
        if error:
            raise WorkflowError(f"Workflow reported detection_error: {error}")
        return outputs
