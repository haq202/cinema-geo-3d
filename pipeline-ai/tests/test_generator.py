import json
import math
import struct
from uuid import UUID

import pytest
from pygltflib import GLTF2

from app import hooks
from app.generator import (
    DEFAULT_MAX_TRIANGLES,
    DEFAULT_MAX_UPLOAD_BYTES,
    HARD_MAX_UPLOAD_BYTES,
    GenerationLimitError,
    GeneratorLimits,
    generate_glb,
)
from app.hooks import (
    BackendUnavailableError,
    ColmapBackend,
    GaussianSplattingBackend,
    UnsafePathError,
    resolve_safe_workdir,
)

SCENE = UUID("33333333-3333-4333-8333-333333333333")
LIMITS = GeneratorLimits()


@pytest.fixture(scope="module")
def asset():
    return generate_glb(SCENE, LIMITS)


def test_glb_header_and_length(asset):
    magic, version, length = struct.unpack("<4sII", asset.glb[:12])
    assert magic == b"glTF"
    assert version == 2
    assert length == len(asset.glb)


def test_chunks_aligned_json_then_bin_only(asset):
    glb = asset.glb
    offset = 12
    types = []
    while offset < len(glb):
        chunk_len, chunk_type = struct.unpack_from("<II", glb, offset)
        assert chunk_len % 4 == 0
        types.append(chunk_type)
        offset += 8 + chunk_len
    assert offset == len(glb)
    assert types == [0x4E4F534A, 0x004E4942]


def test_no_external_uris_and_pygltflib_parses(asset):
    gltf = GLTF2.load_from_bytes(asset.glb)
    assert all(buffer.uri is None for buffer in gltf.buffers)
    assert all(image.uri is None for image in gltf.images)
    json_len = struct.unpack_from("<I", asset.glb, 12)[0]
    doc = json.loads(asset.glb[20 : 20 + json_len])
    assert not any("uri" in entry for entry in [*doc.get("buffers", []), *doc.get("images", [])])


def test_deterministic_per_scene_id(asset):
    assert generate_glb(SCENE, LIMITS).glb == asset.glb
    other = generate_glb(UUID("44444444-4444-4444-8444-444444444444"), LIMITS)
    assert other.glb != asset.glb


def test_metadata_accurate(asset):
    meta = asset.metadata
    assert meta.byte_size == len(asset.glb)
    assert meta.glb_version == 2
    assert meta.triangle_count > 0
    assert meta.mesh_count == 1
    assert meta.node_count == 1
    box = meta.bounding_box
    assert all(math.isfinite(v) for v in (*box.min, *box.max))
    assert all(lo <= hi for lo, hi in zip(box.min, box.max))
    gltf = GLTF2.load_from_bytes(asset.glb)
    position = gltf.accessors[gltf.meshes[0].primitives[0].attributes.POSITION]
    assert tuple(position.min) == box.min
    assert tuple(position.max) == box.max
    index = gltf.accessors[gltf.meshes[0].primitives[0].indices]
    assert index.count // 3 == meta.triangle_count


def test_defaults_and_hard_cap():
    limits = GeneratorLimits()
    assert limits.max_triangles == DEFAULT_MAX_TRIANGLES == 50_000
    assert limits.max_upload_bytes == DEFAULT_MAX_UPLOAD_BYTES == 104_857_600
    assert HARD_MAX_UPLOAD_BYTES == 536_870_912
    GeneratorLimits(max_upload_bytes=HARD_MAX_UPLOAD_BYTES)
    for bad in (0, -1, HARD_MAX_UPLOAD_BYTES + 1):
        with pytest.raises(ValueError):
            GeneratorLimits(max_upload_bytes=bad)
    with pytest.raises(ValueError):
        GeneratorLimits(max_triangles=0)


def test_limits_from_env(monkeypatch):
    monkeypatch.setenv("MAX_TRIANGLES", "1000")
    monkeypatch.setenv("MAX_UPLOAD_BYTES", "2048")
    limits = GeneratorLimits.from_env()
    assert (limits.max_triangles, limits.max_upload_bytes) == (1000, 2048)
    monkeypatch.setenv("MAX_UPLOAD_BYTES", str(HARD_MAX_UPLOAD_BYTES + 1))
    with pytest.raises(ValueError):
        GeneratorLimits.from_env()
    monkeypatch.setenv("MAX_UPLOAD_BYTES", "abc")
    with pytest.raises(ValueError):
        GeneratorLimits.from_env()


def test_triangle_cap_rejected_before_building():
    with pytest.raises(GenerationLimitError):
        generate_glb(SCENE, GeneratorLimits(max_triangles=100), buildings=20)
    with pytest.raises(GenerationLimitError):
        generate_glb(SCENE, LIMITS, buildings=5000)
    with pytest.raises(ValueError):
        generate_glb(SCENE, LIMITS, buildings=0)


def test_triangle_cap_boundary():
    ok = generate_glb(SCENE, GeneratorLimits(max_triangles=12 * 6), buildings=5)
    assert ok.metadata.triangle_count == 72


def test_size_cap_enforced():
    with pytest.raises(GenerationLimitError):
        generate_glb(SCENE, GeneratorLimits(max_upload_bytes=1024))


@pytest.mark.parametrize(
    "path",
    ["", "/etc", "../x", "a/../b", "a/./b", "a//b", "a\\b", "a b", "~/x", "a/%2e%2e", "x" * 600],
)
def test_workdir_rejects_unsafe(tmp_path, path):
    with pytest.raises(UnsafePathError):
        resolve_safe_workdir(tmp_path, path)


def test_workdir_accepts_relative_and_blocks_symlink_escape(tmp_path):
    assert resolve_safe_workdir(tmp_path, "jobs/1") == (tmp_path / "jobs" / "1").resolve()
    outside = tmp_path.parent / (tmp_path.name + "_outside")
    outside.mkdir()
    (tmp_path / "link").symlink_to(outside)
    with pytest.raises(UnsafePathError):
        resolve_safe_workdir(tmp_path, "link/x")


@pytest.mark.parametrize("cls", [ColmapBackend, GaussianSplattingBackend])
def test_backends_unavailable_without_binary(tmp_path, monkeypatch, cls):
    monkeypatch.setattr(hooks.shutil, "which", lambda _name: None)
    backend = cls(tmp_path)
    with pytest.raises(BackendUnavailableError) as err:
        backend.reconstruct("jobs/1")
    assert err.value.backend == backend.name
    assert not (tmp_path / "jobs").exists()


@pytest.mark.parametrize("cls", [ColmapBackend, GaussianSplattingBackend])
def test_backends_reject_unsafe_workdir_before_lookup(tmp_path, monkeypatch, cls):
    monkeypatch.setattr(hooks.shutil, "which", lambda _name: pytest.fail("binary lookup before path check"))
    with pytest.raises(UnsafePathError):
        cls(tmp_path).reconstruct("../escape")


@pytest.mark.parametrize("cls", [ColmapBackend, GaussianSplattingBackend])
def test_backends_run_argv_list_without_shell(tmp_path, monkeypatch, cls):
    monkeypatch.setattr(hooks.shutil, "which", lambda name: f"/usr/bin/{name}")
    calls = []
    monkeypatch.setattr(hooks.subprocess, "run", lambda *a, **kw: calls.append((a, kw)))
    workdir = cls(tmp_path).reconstruct("jobs/1")
    (argv,), kwargs = calls[0]
    assert isinstance(argv, list) and all(isinstance(part, str) for part in argv)
    assert kwargs["shell"] is False
    assert kwargs["cwd"] == workdir
    assert kwargs["timeout"] > 0
    assert workdir.is_relative_to(tmp_path.resolve())


def test_backend_rejects_bad_timeout(tmp_path):
    with pytest.raises(ValueError):
        ColmapBackend(tmp_path, timeout_secs=0)
