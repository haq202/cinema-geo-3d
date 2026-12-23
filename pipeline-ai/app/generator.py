"""Deterministic procedural GLB v2 generator for cinema-location scenes."""

from __future__ import annotations

import json
import math
import os
import random
import struct
from dataclasses import dataclass
from uuid import UUID

import trimesh

from app.schemas import AssetMetadata, BoundingBox

DEFAULT_MAX_TRIANGLES = 50_000
DEFAULT_MAX_UPLOAD_BYTES = 104_857_600
HARD_MAX_UPLOAD_BYTES = 536_870_912
TRIANGLES_PER_BOX = 12
MIN_BUILDINGS = 16
MAX_DEFAULT_BUILDINGS = 64

GLB_MAGIC = b"glTF"
CHUNK_JSON = 0x4E4F534A
CHUNK_BIN = 0x004E4942


class GenerationLimitError(ValueError):
    """Raised when requested or produced output exceeds configured hard bounds."""


@dataclass(frozen=True)
class GeneratorLimits:
    max_triangles: int = DEFAULT_MAX_TRIANGLES
    max_upload_bytes: int = DEFAULT_MAX_UPLOAD_BYTES

    def __post_init__(self) -> None:
        if self.max_triangles <= 0:
            raise ValueError("max_triangles must be positive")
        if not 0 < self.max_upload_bytes <= HARD_MAX_UPLOAD_BYTES:
            raise ValueError(f"max_upload_bytes must be in 1..={HARD_MAX_UPLOAD_BYTES}")

    @classmethod
    def from_env(cls) -> GeneratorLimits:
        return cls(
            max_triangles=_env_int("MAX_TRIANGLES", DEFAULT_MAX_TRIANGLES),
            max_upload_bytes=_env_int("MAX_UPLOAD_BYTES", DEFAULT_MAX_UPLOAD_BYTES),
        )


@dataclass(frozen=True)
class GeneratedAsset:
    glb: bytes
    metadata: AssetMetadata


def _env_int(key: str, default: int) -> int:
    raw = os.environ.get(key)
    if raw is None or not raw.strip():
        return default
    try:
        return int(raw)
    except ValueError as exc:
        raise ValueError(f"{key} must be an integer") from exc


def _build_mesh(scene_id: UUID, buildings: int) -> trimesh.Trimesh:
    rng = random.Random(scene_id.int)
    parts = []
    ground = trimesh.creation.box(extents=(100.0, 0.2, 100.0))
    ground.apply_translation((0.0, -0.1, 0.0))
    parts.append(ground)
    for _ in range(buildings):
        width = rng.uniform(2.0, 8.0)
        depth = rng.uniform(2.0, 8.0)
        height = rng.uniform(3.0, 30.0)
        x = rng.uniform(-45.0, 45.0)
        z = rng.uniform(-45.0, 45.0)
        box = trimesh.creation.box(extents=(width, height, depth))
        box.apply_translation((x, height / 2.0, z))
        parts.append(box)
    return trimesh.util.concatenate(parts)


def _inspect_glb(glb: bytes, limits: GeneratorLimits) -> AssetMetadata:
    """Independently parses the produced container and derives metadata from it."""
    if len(glb) > limits.max_upload_bytes:
        raise GenerationLimitError(f"GLB of {len(glb)} bytes exceeds {limits.max_upload_bytes}")
    if len(glb) < 20 or glb[:4] != GLB_MAGIC:
        raise ValueError("invalid GLB header")
    version, declared = struct.unpack_from("<II", glb, 4)
    if version != 2 or declared != len(glb):
        raise ValueError("invalid GLB version or declared length")
    json_len, json_type = struct.unpack_from("<II", glb, 12)
    if json_type != CHUNK_JSON or json_len % 4 or 20 + json_len > len(glb):
        raise ValueError("invalid GLB JSON chunk")
    doc = json.loads(glb[20 : 20 + json_len])
    for entry in [*doc.get("buffers", []), *doc.get("images", [])]:
        if "uri" in entry:
            raise ValueError("external or inline URIs are not allowed")
    offset = 20 + json_len
    if offset + 8 > len(glb):
        raise ValueError("missing BIN chunk")
    bin_len, bin_type = struct.unpack_from("<II", glb, offset)
    if bin_type != CHUNK_BIN or bin_len % 4 or offset + 8 + bin_len != len(glb):
        raise ValueError("invalid GLB BIN chunk")

    accessors = doc.get("accessors", [])
    meshes = doc.get("meshes", [])
    triangles = 0
    lo = [math.inf] * 3
    hi = [-math.inf] * 3
    for mesh in meshes:
        for primitive in mesh.get("primitives", []):
            triangles += accessors[primitive["indices"]]["count"] // 3
            position = accessors[primitive["attributes"]["POSITION"]]
            if "min" not in position or "max" not in position:
                raise ValueError("POSITION accessor requires min/max")
            for axis in range(3):
                lo[axis] = min(lo[axis], float(position["min"][axis]))
                hi[axis] = max(hi[axis], float(position["max"][axis]))
    if triangles == 0 or not all(math.isfinite(v) for v in (*lo, *hi)):
        raise ValueError("GLB has no triangles or non-finite bounds")
    if triangles > limits.max_triangles:
        raise GenerationLimitError(f"{triangles} triangles exceeds {limits.max_triangles}")
    return AssetMetadata(
        byte_size=len(glb),
        triangle_count=triangles,
        mesh_count=len(meshes),
        node_count=len(doc.get("nodes", [])),
        bounding_box=BoundingBox(min=tuple(lo), max=tuple(hi)),
        glb_version=version,
    )


def generate_glb(
    scene_id: UUID,
    limits: GeneratorLimits | None = None,
    buildings: int | None = None,
) -> GeneratedAsset:
    """Generates a deterministic cinema-location GLB seeded by ``scene_id``."""
    limits = limits or GeneratorLimits.from_env()
    if buildings is None:
        buildings = MIN_BUILDINGS + random.Random(scene_id.int ^ 0x5EED).randrange(
            MAX_DEFAULT_BUILDINGS - MIN_BUILDINGS + 1
        )
    if buildings < 1:
        raise ValueError("buildings must be at least 1")
    planned = (buildings + 1) * TRIANGLES_PER_BOX
    if planned > limits.max_triangles:
        raise GenerationLimitError(f"planned {planned} triangles exceeds {limits.max_triangles}")

    mesh = _build_mesh(scene_id, buildings)
    scene = trimesh.Scene()
    scene.add_geometry(mesh, node_name="location", geom_name="cinema_location")
    glb = bytes(scene.export(file_type="glb"))
    return GeneratedAsset(glb=glb, metadata=_inspect_glb(glb, limits))


__all__ = [
    "GeneratedAsset",
    "GenerationLimitError",
    "GeneratorLimits",
    "generate_glb",
]
