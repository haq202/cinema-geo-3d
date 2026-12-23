import json
import math

import pytest
from pydantic import ValidationError

from app.schemas import (
    AssetMetadata,
    BoundingBox,
    HealthResponse,
    PipelineEngine,
    ReconJobPayload,
    ReconstructResponse,
)

RUST_JSON = (
    '{"job_id":"11111111-1111-4111-8111-111111111111",'
    '"location_id":"22222222-2222-4222-8222-222222222222",'
    '"scene_id":"33333333-3333-4333-8333-333333333333",'
    '"source_object_key":"staging/abc/model.glb",'
    '"output_prefix":"public/scenes/abc",'
    '"requested_at":"2026-01-02T03:04:05.123456Z"}'
)


def payload(**overrides):
    data = json.loads(RUST_JSON)
    data.update(overrides)
    return data


def test_rust_payload_round_trip():
    model = ReconJobPayload.model_validate_json(RUST_JSON)
    assert model.source_object_key == "staging/abc/model.glb"
    assert model.requested_at.tzinfo is not None
    again = ReconJobPayload.model_validate_json(model.model_dump_json())
    assert again == model
    dumped = json.loads(model.model_dump_json())
    assert set(dumped) == set(json.loads(RUST_JSON))


@pytest.mark.parametrize(
    "key",
    [
        "",
        "a" * 513,
        "/staging/x.glb",
        "staging/../etc/passwd",
        "staging/a/../../b",
        "staging\\x.glb",
        "staging/x\x00.glb",
        "staging/x\n.glb",
        "staging/a b.glb",
        "staging/\tx.glb",
        "http://evil/staging/x.glb",
        "https://evil/x",
        "file:///etc/passwd",
        "ftp://evil/x",
        "data:text/plain;base64,AAAA",
        "staging/http://evil",
        "public/x.glb",
        "staging/%2e%2e/x",
        "staging/%2E%2E/x",
        "staging/a%2fb",
        "staging/a%5cb",
        "staging/./x",
        "staging//x",
        "staging/a/",
        "staging/",
        "staging/\u200bx",
        "staging/caf\u00e9.glb",
        "uploads/x.glb",
    ],
)
def test_source_key_rejected(key):
    with pytest.raises(ValidationError):
        ReconJobPayload.model_validate(payload(source_object_key=key))


@pytest.mark.parametrize(
    "prefix",
    ["", "public/", "public//x", "public/./x", "public/%2e%2e/x", "public/\u200bx", "staging/x", "/public/x", "public/../x", "public\\x", "https://x/public/", "public/a b", "p" * 600],
)
def test_output_prefix_rejected(prefix):
    with pytest.raises(ValidationError):
        ReconJobPayload.model_validate(payload(output_prefix=prefix))


def test_max_length_key_accepted():
    key = "staging/" + "a" * (512 - len("staging/"))
    assert ReconJobPayload.model_validate(payload(source_object_key=key)).source_object_key == key


def test_unknown_fields_rejected():
    with pytest.raises(ValidationError):
        ReconJobPayload.model_validate(payload(extra="x"))
    with pytest.raises(ValidationError):
        BoundingBox.model_validate({"min": [0, 0, 0], "max": [1, 1, 1], "x": 1})


def test_bounding_box_valid_and_degenerate():
    box = BoundingBox(min=(-1, 0, -2), max=(1, 3.5, 2))
    assert box.max[1] == 3.5
    assert BoundingBox(min=(0, 0, 0), max=(0, 0, 0))


@pytest.mark.parametrize(
    "lo,hi",
    [
        ((2, 0, 0), (1, 1, 1)),
        ((math.nan, 0, 0), (1, 1, 1)),
        ((0, 0, 0), (math.inf, 1, 1)),
        ((-math.inf, 0, 0), (1, 1, 1)),
        ((0, 0), (1, 1, 1)),
    ],
)
def test_bounding_box_invalid(lo, hi):
    with pytest.raises(ValidationError):
        BoundingBox(min=lo, max=hi)


def test_asset_metadata_round_trip_and_bounds():
    raw = {
        "byte_size": 1024,
        "triangle_count": 12,
        "mesh_count": 1,
        "node_count": 1,
        "bounding_box": {"min": [-1.0, 0.0, -2.0], "max": [1.0, 3.0, 2.0]},
        "glb_version": 2,
    }
    meta = AssetMetadata.model_validate(raw)
    assert json.loads(meta.model_dump_json()) == raw
    with pytest.raises(ValidationError):
        AssetMetadata.model_validate({**raw, "byte_size": -1})
    with pytest.raises(ValidationError):
        AssetMetadata.model_validate({**raw, "bounding_box": {"min": [0, 0, 0], "max": [math.nan, 1, 1]}})


def test_engine_and_responses():
    assert {e.value for e in PipelineEngine} == {"procedural", "colmap", "gaussian_splatting"}
    health = HealthResponse(service="pipeline-ai", engines=[PipelineEngine.PROCEDURAL])
    assert health.status == "ok"
    with pytest.raises(ValidationError):
        HealthResponse(status="down", service="x", engines=[])
    meta = AssetMetadata(
        byte_size=1, triangle_count=1, mesh_count=1, node_count=1,
        bounding_box=BoundingBox(min=(0, 0, 0), max=(1, 1, 1)), glb_version=2,
    )
    resp = ReconstructResponse(
        job_id="11111111-1111-4111-8111-111111111111", engine=PipelineEngine.PROCEDURAL, metadata=meta
    )
    assert json.loads(resp.model_dump_json())["engine"] == "procedural"


def test_requested_at_requires_timezone():
    with pytest.raises(ValidationError):
        ReconJobPayload.model_validate(payload(requested_at="2026-01-02T03:04:05"))
    ok = ReconJobPayload.model_validate(payload(requested_at="2026-01-02T03:04:05+07:00"))
    assert ok.requested_at.tzinfo is not None


_META = {
    "byte_size": 1,
    "triangle_count": 1,
    "mesh_count": 1,
    "node_count": 1,
    "bounding_box": {"min": [0, 0, 0], "max": [1, 1, 1]},
    "glb_version": 2,
}


@pytest.mark.parametrize(
    "field,limit",
    [
        ("byte_size", 2**64 - 1),
        ("triangle_count", 2**64 - 1),
        ("mesh_count", 2**32 - 1),
        ("node_count", 2**32 - 1),
        ("glb_version", 2**32 - 1),
    ],
)
def test_asset_metadata_integer_limits(field, limit):
    assert getattr(AssetMetadata.model_validate({**_META, field: limit}), field) == limit
    with pytest.raises(ValidationError):
        AssetMetadata.model_validate({**_META, field: limit + 1})


@pytest.mark.parametrize("field", ["byte_size", "triangle_count", "mesh_count", "node_count", "glb_version"])
@pytest.mark.parametrize("bad", ["2", 2.0, True])
def test_asset_metadata_rejects_non_int(field, bad):
    with pytest.raises(ValidationError):
        AssetMetadata.model_validate({**_META, field: bad})
