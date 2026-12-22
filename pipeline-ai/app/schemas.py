"""Strict Pydantic v2 DTOs aligned with ``crates/shared-models``."""

from __future__ import annotations

import math
import re
from datetime import datetime
from enum import Enum
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

MAX_KEY_LENGTH = 512
SOURCE_KEY_PREFIX = "staging/"
OUTPUT_PREFIX_PREFIX = "public/"

_FORBIDDEN_CHARS = re.compile(r"[\x00-\x20\x7f-\x9f\\]|\s")
_URL_SCHEME = re.compile(r"^[A-Za-z][A-Za-z0-9+.\-]*:")
_URL_MARKERS = ("http://", "https://", "file://", "ftp://", "data:")

FiniteFloat = Annotated[float, Field(allow_inf_nan=False)]


def validate_object_key(value: str, required_prefix: str) -> str:
    """Validates an object-store key against traversal, SSRF and prefix rules."""
    if not value:
        raise ValueError("must not be empty")
    if len(value) > MAX_KEY_LENGTH:
        raise ValueError(f"must be at most {MAX_KEY_LENGTH} characters")
    if _FORBIDDEN_CHARS.search(value):
        raise ValueError("must not contain whitespace, control characters or backslashes")
    lowered = value.lower()
    if _URL_SCHEME.match(value) or any(marker in lowered for marker in _URL_MARKERS):
        raise ValueError("must not contain a URL scheme")
    if value.startswith("/"):
        raise ValueError("must not start with '/'")
    if any(segment == ".." for segment in value.split("/")):
        raise ValueError("must not contain '..' segments")
    if not value.startswith(required_prefix):
        raise ValueError(f"must start with '{required_prefix}'")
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
    requested_at: datetime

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
    byte_size: int = Field(ge=0)
    triangle_count: int = Field(ge=0)
    mesh_count: int = Field(ge=0)
    node_count: int = Field(ge=0)
    bounding_box: BoundingBox
    glb_version: int = Field(ge=0)


class HealthResponse(_StrictModel):
    status: Literal["ok"] = "ok"
    service: str
    engines: list[PipelineEngine]


class ReconstructResponse(_StrictModel):
    job_id: UUID
    engine: PipelineEngine
    metadata: AssetMetadata
