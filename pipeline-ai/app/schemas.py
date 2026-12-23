"""Strict Pydantic v2 DTOs aligned with ``crates/shared-models``."""

from __future__ import annotations

import math
import re
from enum import Enum
from typing import Annotated, Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, field_validator, model_validator

MAX_KEY_LENGTH = 512
SOURCE_KEY_PREFIX = "staging/"
OUTPUT_PREFIX_PREFIX = "public/"

_ALLOWED_KEY = re.compile(r"[A-Za-z0-9._\-/]+")

FiniteFloat = Annotated[float, Field(allow_inf_nan=False)]

U32_MAX = 2**32 - 1
U64_MAX = 2**64 - 1
U64 = Annotated[int, Field(strict=True, ge=0, le=U64_MAX)]
U32 = Annotated[int, Field(strict=True, ge=0, le=U32_MAX)]


def validate_object_key(value: str, required_prefix: str) -> str:
    """Validates an object-store key against traversal, SSRF and prefix rules."""
    if not value:
        raise ValueError("must not be empty")
    if len(value) > MAX_KEY_LENGTH:
        raise ValueError(f"must be at most {MAX_KEY_LENGTH} characters")
    if not _ALLOWED_KEY.fullmatch(value):
        raise ValueError("must only contain ASCII letters, digits, '.', '_', '-' and '/'")
    if value.startswith("/"):
        raise ValueError("must not start with '/'")
    if not value.startswith(required_prefix):
        raise ValueError(f"must start with '{required_prefix}'")
    segments = value.split("/")
    if any(segment in ("", ".", "..") for segment in segments):
        raise ValueError("must not contain empty, '.' or '..' segments")
    return value


class _StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class PipelineEngine(str, Enum):
    PROCEDURAL = "procedural"
    COLMAP = "colmap"
    GAUSSIAN_SPLATTING = "gaussian_splatting"


class ReconJobPayload(_StrictModel):
    job_id: UUID
    location_id: UUID
    scene_id: UUID
    source_object_key: str
    output_prefix: str
    requested_at: AwareDatetime

    @field_validator("source_object_key")
    @classmethod
    def _check_source_key(cls, value: str) -> str:
        return validate_object_key(value, SOURCE_KEY_PREFIX)

    @field_validator("output_prefix")
    @classmethod
    def _check_output_prefix(cls, value: str) -> str:
        return validate_object_key(value, OUTPUT_PREFIX_PREFIX)


Vec3 = tuple[FiniteFloat, FiniteFloat, FiniteFloat]


class BoundingBox(_StrictModel):
    min: Vec3
    max: Vec3

    @model_validator(mode="after")
    def _check_order(self) -> "BoundingBox":
        for lo, hi in zip(self.min, self.max):
            if not (math.isfinite(lo) and math.isfinite(hi)) or lo > hi:
                raise ValueError("bounding box requires finite min <= max on every axis")
        return self


class AssetMetadata(_StrictModel):
    byte_size: U64
    triangle_count: U64
    mesh_count: U32
    node_count: U32
    bounding_box: BoundingBox
    glb_version: U32


class HealthResponse(_StrictModel):
    status: Literal["ok"] = "ok"
    service: str
    engines: list[PipelineEngine]


class ReconstructResponse(_StrictModel):
    job_id: UUID
    engine: PipelineEngine
    metadata: AssetMetadata
