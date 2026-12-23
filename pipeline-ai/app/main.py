"""FastAPI service for procedural 3D GLB generation and reconstruction hooks."""

from __future__ import annotations

import asyncio
import os
import shutil
import tempfile
from collections.abc import AsyncIterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from pathlib import Path
from uuid import UUID

from fastapi import FastAPI, Query, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.generator import GeneratedAsset, GenerationLimitError, GeneratorLimits, generate_glb
from app.hooks import BackendUnavailableError, ColmapBackend, GaussianSplattingBackend
from app.schemas import HealthResponse, PipelineEngine, ReconJobPayload, ReconstructResponse

SERVICE_NAME = "cinema-geo-3d-pipeline-ai"
MAX_REQUEST_BODY_BYTES = 64 * 1024
MAX_ALLOWED_WORKERS = 32
DEFAULT_MAX_WORKERS = min(4, max(1, os.cpu_count() or 2))
DEFAULT_MAX_CONCURRENCY = 4


def _env_bounded_int(key: str, default: int, minimum: int = 1, maximum: int = MAX_ALLOWED_WORKERS) -> int:
    raw = os.environ.get(key)
    if raw is None or not raw.strip():
        return default
    try:
        value = int(raw)
    except ValueError as exc:
        raise ValueError(f"{key} must be an integer") from exc
    if not minimum <= value <= maximum:
        raise ValueError(f"{key} must be in {minimum}..={maximum}")
    return value


def _error_payload(code: str, message: str) -> dict[str, dict[str, str]]:
    return {"error": {"code": code, "message": message}}


def _error_response(status_code: int, code: str, message: str) -> JSONResponse:
    return JSONResponse(
        status_code=status_code,
        content=_error_payload(code, message),
        headers={"X-Content-Type-Options": "nosniff"},
    )


def _available_engines() -> list[PipelineEngine]:
    engines = [PipelineEngine.PROCEDURAL]
    if shutil.which(ColmapBackend.binary):
        engines.append(PipelineEngine.COLMAP)
    if shutil.which(GaussianSplattingBackend.binary):
        engines.append(PipelineEngine.GAUSSIAN_SPLATTING)
    return engines


def _accepts_glb(accept_header: str) -> bool:
    for item in accept_header.split(","):
        media_type, *params = (part.strip().lower() for part in item.split(";"))
        if media_type != "model/gltf-binary":
            continue
        q_zero = any(param == "q=0" or param == "q=0.0" for param in params)
        if not q_zero:
            return True
    return False


def _glb_response(asset: GeneratedAsset, engine: PipelineEngine) -> Response:
    return Response(
        content=asset.glb,
        status_code=200,
        media_type="model/gltf-binary",
        headers={
            "X-Content-Type-Options": "nosniff",
            "X-GLB-Triangle-Count": str(asset.metadata.triangle_count),
            "X-GLB-Byte-Size": str(asset.metadata.byte_size),
            "X-Pipeline-Engine": engine.value,
        },
    )


class BodySizeLimitMiddleware:
    """Enforces a hard byte cap on incoming HTTP request bodies (including chunked)."""

    def __init__(self, app: ASGIApp, max_bytes: int = MAX_REQUEST_BODY_BYTES) -> None:
        self.app = app
        self.max_bytes = max_bytes

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        for name, value in scope.get("headers", []):
            if name.lower() == b"content-length":
                try:
                    declared = int(value.decode("ascii"))
                except (UnicodeDecodeError, ValueError):
                    resp = _error_response(400, "invalid_content_length", "Invalid Content-Length header")
                    await resp(scope, receive, send)
                    return
                if declared < 0:
                    resp = _error_response(400, "invalid_content_length", "Invalid Content-Length header")
                    await resp(scope, receive, send)
                    return
                if declared > self.max_bytes:
                    resp = _error_response(
                        413,
                        "payload_too_large",
                        f"Request body exceeds {self.max_bytes} bytes limit",
                    )
                    await resp(scope, receive, send)
                    return

        chunks: list[bytes] = []
        total = 0
        while True:
            message: Message = await receive()
            msg_type = message["type"]
            if msg_type == "http.disconnect":
                return
            if msg_type != "http.request":
                continue
            chunk = message.get("body", b"")
            total += len(chunk)
            if total > self.max_bytes:
                resp = _error_response(
                    413,
                    "payload_too_large",
                    f"Request body exceeds {self.max_bytes} bytes limit",
                )
                await resp(scope, receive, send)
                return
            if chunk:
                chunks.append(chunk)
            if not message.get("more_body", False):
                break

        body = b"".join(chunks)
        sent = False

        async def replay_receive() -> Message:
            nonlocal sent
            if not sent:
                sent = True
                return {"type": "http.request", "body": body, "more_body": False}
            return await receive()

        await self.app(scope, replay_receive, send)


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    max_workers = _env_bounded_int("PIPELINE_MAX_WORKERS", DEFAULT_MAX_WORKERS)
    max_concurrency = _env_bounded_int("PIPELINE_MAX_CONCURRENCY", DEFAULT_MAX_CONCURRENCY)
    executor = ThreadPoolExecutor(max_workers=max_workers, thread_name_prefix="pipeline-ai")
    app.state.executor = executor
    app.state.semaphore = asyncio.Semaphore(max_concurrency)
    app.state.limits = GeneratorLimits.from_env()
    try:
        yield
    finally:
        executor.shutdown(wait=True)


async def _run_procedural(request: Request, scene_id: UUID) -> GeneratedAsset:
    semaphore: asyncio.Semaphore = request.app.state.semaphore
    executor: ThreadPoolExecutor = request.app.state.executor
    limits: GeneratorLimits = request.app.state.limits
    async with semaphore:
        loop = asyncio.get_running_loop()
        return await loop.run_in_executor(executor, generate_glb, scene_id, limits)


def create_app() -> FastAPI:
    application = FastAPI(
        title=SERVICE_NAME,
        lifespan=lifespan,
    )
    application.add_middleware(BodySizeLimitMiddleware, max_bytes=MAX_REQUEST_BODY_BYTES)

    @application.exception_handler(RequestValidationError)
    async def _validation_exception_handler(_: Request, __: RequestValidationError) -> JSONResponse:
        return _error_response(422, "validation_error", "Request validation failed")

    @application.exception_handler(StarletteHTTPException)
    async def _http_exception_handler(_: Request, exc: StarletteHTTPException) -> JSONResponse:
        message = exc.detail if isinstance(exc.detail, str) else "Request failed"
        return _error_response(exc.status_code, "http_error", message)

    @application.exception_handler(GenerationLimitError)
    async def _generation_limit_handler(_: Request, exc: GenerationLimitError) -> JSONResponse:
        return _error_response(422, "generation_limit_exceeded", str(exc))

    @application.exception_handler(BackendUnavailableError)
    async def _backend_unavailable_handler(_: Request, exc: BackendUnavailableError) -> JSONResponse:
        return _error_response(
            501,
            "engine_unavailable",
            f"Reconstruction engine '{exc.backend}' is not provisioned",
        )

    @application.exception_handler(Exception)
    async def _unhandled_exception_handler(_: Request, __: Exception) -> JSONResponse:
        return _error_response(500, "internal_error", "Internal server error")

    @application.get("/health", response_model=HealthResponse)
    async def health() -> HealthResponse:
        return HealthResponse(
            status="ok",
            service=SERVICE_NAME,
            engines=_available_engines(),
        )

    @application.post("/generate")
    async def generate(request: Request, payload: ReconJobPayload) -> Response:
        asset = await _run_procedural(request, payload.scene_id)
        return _glb_response(asset, PipelineEngine.PROCEDURAL)

    @application.post("/reconstruct", response_model=ReconstructResponse)
    async def reconstruct(
        request: Request,
        payload: ReconJobPayload,
        engine: PipelineEngine = Query(default=PipelineEngine.PROCEDURAL),
    ) -> ReconstructResponse | Response:
        if engine is not PipelineEngine.PROCEDURAL:
            backend_cls = (
                ColmapBackend if engine is PipelineEngine.COLMAP else GaussianSplattingBackend
            )
            backend = backend_cls(workdir_root=Path(tempfile.gettempdir()))
            backend.locate_binary()
            return _error_response(
                501,
                "engine_not_implemented",
                f"Reconstruction engine '{engine.value}' is not yet integrated",
            )

        asset = await _run_procedural(request, payload.scene_id)
        if _accepts_glb(request.headers.get("accept", "")):
            return _glb_response(asset, engine)
        return ReconstructResponse(
            job_id=payload.job_id,
            engine=engine,
            metadata=asset.metadata,
        )

    return application


app = create_app()
