"""Structural hooks for future COLMAP and 3D Gaussian Splatting backends."""

from __future__ import annotations

import shutil
import subprocess
from abc import ABC, abstractmethod
from pathlib import Path, PurePosixPath

_SAFE_SEGMENT_CHARS = frozenset("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._-")
MAX_RELATIVE_PATH_LENGTH = 512
DEFAULT_TIMEOUT_SECS = 3600


class BackendUnavailableError(RuntimeError):
    """Raised when a reconstruction backend's external binary is not installed."""

    def __init__(self, backend: str, binary: str, reason: str = "executable not found on PATH") -> None:
        self.backend = backend
        self.binary = binary
        self.reason = reason
        super().__init__(f"backend '{backend}' unavailable: {binary}: {reason}")


class UnsafePathError(ValueError):
    """Raised when a relative workdir path is absolute, traverses, or escapes its root."""


def resolve_safe_workdir(root: Path, relative: str) -> Path:
    """Resolves ``relative`` strictly inside ``root``; rejects traversal and absolute escapes."""
    if not isinstance(relative, str) or not relative:
        raise UnsafePathError("path must be a non-empty string")
    if len(relative) > MAX_RELATIVE_PATH_LENGTH:
        raise UnsafePathError(f"path must be at most {MAX_RELATIVE_PATH_LENGTH} characters")
    if relative.startswith("/") or PurePosixPath(relative).is_absolute():
        raise UnsafePathError("path must be relative")
    segments = relative.split("/")
    for segment in segments:
        if segment in ("", ".", ".."):
            raise UnsafePathError("path must not contain empty, '.' or '..' segments")
        if not set(segment) <= _SAFE_SEGMENT_CHARS:
            raise UnsafePathError("path contains unsupported characters")
    resolved_root = root.resolve()
    candidate = resolved_root.joinpath(*segments).resolve()
    if not candidate.is_relative_to(resolved_root):
        raise UnsafePathError("path escapes the workdir root")
    return candidate


class ReconstructionBackend(ABC):
    """Typed contract for photogrammetry / splatting backends."""

    name: str
    binary: str

    def __init__(self, workdir_root: Path, timeout_secs: int = DEFAULT_TIMEOUT_SECS) -> None:
        if timeout_secs <= 0:
            raise ValueError("timeout_secs must be positive")
        self._root = Path(workdir_root)
        self._timeout = timeout_secs

    def resolve_workdir(self, relative: str) -> Path:
        return resolve_safe_workdir(self._root, relative)

    def locate_binary(self) -> str:
        found = shutil.which(self.binary)
        if found is None:
            raise BackendUnavailableError(self.name, self.binary)
        return found

    @abstractmethod
    def build_command(self, binary: str, workdir: Path) -> list[str]:
        """Returns the argv list (never a shell string) for this backend."""

    def reconstruct(self, relative_workdir: str) -> Path:
        workdir = self.resolve_workdir(relative_workdir)
        binary = self.locate_binary()
        workdir.mkdir(parents=True, exist_ok=True)
        subprocess.run(  # noqa: S603 - argv list, shell disabled
            self.build_command(binary, workdir),
            cwd=workdir,
            check=True,
            shell=False,
            timeout=self._timeout,
        )
        return workdir


class ColmapBackend(ReconstructionBackend):
    name = "colmap"
    binary = "colmap"

    def build_command(self, binary: str, workdir: Path) -> list[str]:
        return [
            binary,
            "automatic_reconstructor",
            "--workspace_path",
            str(workdir),
            "--image_path",
            str(workdir / "images"),
        ]


class GaussianSplattingBackend(ReconstructionBackend):
    name = "gaussian_splatting"
    binary = "gaussian-splatting-train"

    def build_command(self, binary: str, workdir: Path) -> list[str]:
        return [binary, "--source_path", str(workdir), "--model_path", str(workdir / "output")]
