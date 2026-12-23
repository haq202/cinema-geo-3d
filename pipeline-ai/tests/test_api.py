"""API integration tests for pipeline-ai FastAPI service."""

from __future__ import annotations

import asyncio
import json
import struct
import threading
import time
from concurrent.futures import ThreadPoolExecutor

import httpx
import pytest
from fastapi.testclient import TestClient

from app import main as app_main
from app.generator import generate_glb
from app.main import MAX_REQUEST_BODY_BYTES, SERVICE_NAME, app, create_app
from app.schemas import HealthResponse, PipelineEngine, ReconstructResponse

VALID_PAYLOAD = {
    "job_id": "11111111-1111-4111-8111-111111111111",
    "location_id": "22222222-2222-4222-8222-222222222222",
    "scene_id": "33333333-3333-4333-8333-333333333333",
    "source_object_key": "staging/jobs/1/source.bin",
    "output_prefix": "public/scenes/33333333-3333-4333-8333-333333333333",
    "requested_at": "2026-01-02T03:04:05Z",
}


def _assert_sanitized_error(resp, expected_status: int) -> dict:
    assert resp.status_code == expected_status
    body = resp.json()
    assert set(body.keys()) == {"error"}
    assert set(body["error"].keys()) == {"code", "message"}
    assert isinstance(body["error"]["code"], str) and body["error"]["code"]
    assert isinstance(body["error"]["message"], str) and body["error"]["message"]
    raw_text = resp.text
    assert "Traceback" not in raw_text
    assert "/Users/" not in raw_text
    assert "/app/" not in raw_text
    return body


def test_health_endpoint():
    with TestClient(app) as client:
        resp = client.get("/health")
    assert resp.status_code == 200
    parsed = HealthResponse.model_validate(resp.json())
    assert parsed.status == "ok"
    assert parsed.service == SERVICE_NAME
    assert PipelineEngine.PROCEDURAL in parsed.engines


def test_generate_returns_valid_glb_with_headers():
    with TestClient(app) as client:
        resp = client.post("/generate", json=VALID_PAYLOAD)
    assert resp.status_code == 200
    assert resp.headers["content-type"] == "model/gltf-binary"
    assert resp.headers["x-content-type-options"] == "nosniff"
    assert resp.headers["x-pipeline-engine"] == "procedural"

    glb = resp.content
    assert glb[:4] == b"glTF"
    magic, version, length = struct.unpack("<4sII", glb[:12])
    assert magic == b"glTF"
    assert version == 2
    assert length == len(glb)
    assert int(resp.headers["x-glb-byte-size"]) == len(glb)
    assert int(resp.headers["x-glb-triangle-count"]) > 0


def test_reconstruct_json_and_accept_glb():
    with TestClient(app) as client:
        resp_json = client.post("/reconstruct", json=VALID_PAYLOAD)
        assert resp_json.status_code == 200
        parsed = ReconstructResponse.model_validate(resp_json.json())
        assert str(parsed.job_id) == VALID_PAYLOAD["job_id"]
        assert parsed.engine == PipelineEngine.PROCEDURAL
        assert parsed.metadata.glb_version == 2
        assert parsed.metadata.triangle_count > 0
        assert parsed.metadata.byte_size > 20

        resp_glb = client.post(
            "/reconstruct?engine=procedural",
            json=VALID_PAYLOAD,
            headers={"Accept": "model/gltf-binary"},
        )
        assert resp_glb.status_code == 200
        assert resp_glb.headers["content-type"] == "model/gltf-binary"
        assert resp_glb.headers["x-content-type-options"] == "nosniff"
        assert resp_glb.headers["x-pipeline-engine"] == "procedural"
        assert resp_glb.content[:4] == b"glTF"
        assert len(resp_glb.content) == parsed.metadata.byte_size


@pytest.mark.parametrize("engine", ["colmap", "gaussian_splatting"])
def test_reconstruct_unprovisioned_engine_returns_501(monkeypatch, engine: str):
    monkeypatch.setattr("app.main.shutil.which", lambda _: None)
    with TestClient(app) as client:
        resp = client.post(f"/reconstruct?engine={engine}", json=VALID_PAYLOAD)
    body = _assert_sanitized_error(resp, 501)
    assert body["error"]["code"] == "engine_unavailable"


@pytest.mark.parametrize(
    "bad_override",
    [
        {"source_object_key": "staging/../etc/passwd"},
        {"source_object_key": "http://169.254.169.254/latest/meta-data"},
        {"source_object_key": "file:///etc/passwd"},
        {"output_prefix": "public/../escape"},
        {"output_prefix": "staging/wrong-prefix"},
        {"unexpected_field": "forbid"},
        {"job_id": "not-a-uuid"},
    ],
)
def test_rejects_traversal_ssrf_and_invalid_payloads_with_422(bad_override: dict):
    payload = dict(VALID_PAYLOAD)
    payload.update(bad_override)
    with TestClient(app) as client:
        for path in ("/generate", "/reconstruct"):
            resp = client.post(path, json=payload)
            body = _assert_sanitized_error(resp, 422)
            assert body["error"]["code"] == "validation_error"


def test_rejects_oversized_payload_with_413():
    oversized = dict(VALID_PAYLOAD)
    oversized["source_object_key"] = "staging/" + ("a" * (MAX_REQUEST_BODY_BYTES + 100))
    raw = json.dumps(oversized).encode("utf-8")
    assert len(raw) > MAX_REQUEST_BODY_BYTES

    with TestClient(app) as client:
        resp = client.post(
            "/generate",
            content=raw,
            headers={"Content-Type": "application/json"},
        )
    body = _assert_sanitized_error(resp, 413)
    assert body["error"]["code"] == "payload_too_large"


def test_no_wildcard_cors_headers():
    with TestClient(app) as client:
        resp = client.get("/health", headers={"Origin": "https://evil.example"})
    assert resp.status_code == 200
    assert resp.headers.get("access-control-allow-origin") != "*"


def test_unhandled_exception_is_sanitized(monkeypatch):
    def boom(*_args, **_kwargs):
        raise RuntimeError("secret internal /Users/dev/key.pem failure")

    monkeypatch.setattr(app_main, "generate_glb", boom)
    test_app = create_app()
    with TestClient(test_app, raise_server_exceptions=False) as client:
        resp = client.post("/generate", json=VALID_PAYLOAD)
    body = _assert_sanitized_error(resp, 500)
    assert body["error"]["code"] == "internal_error"
    assert "secret" not in resp.text


@pytest.mark.anyio
async def test_non_blocking_executor_and_lifespan(monkeypatch):
    event_loop_thread = threading.get_ident()
    worker_threads: list[int] = []

    def slow_generate(scene_id, limits):
        worker_threads.append(threading.get_ident())
        time.sleep(0.15)
        return generate_glb(scene_id, limits)

    monkeypatch.setattr(app_main, "generate_glb", slow_generate)
    test_app = create_app()

    async with test_app.router.lifespan_context(test_app):
        assert isinstance(test_app.state.executor, ThreadPoolExecutor)
        assert isinstance(test_app.state.semaphore, asyncio.Semaphore)

        transport = httpx.ASGITransport(app=test_app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            gen_task = asyncio.create_task(client.post("/generate", json=VALID_PAYLOAD))
            await asyncio.sleep(0.02)
            health_resp = await client.get("/health")
            assert health_resp.status_code == 200
            gen_resp = await gen_task
            assert gen_resp.status_code == 200
            assert gen_resp.content[:4] == b"glTF"

    assert worker_threads and worker_threads[0] != event_loop_thread
