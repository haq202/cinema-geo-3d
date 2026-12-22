use std::time::Duration;

use axum::extract::{Multipart, Path, State};
use axum::http::StatusCode;
use axum::Json;
use bytes::{Bytes, BytesMut};
use chrono::{DateTime, Utc};
use shared_models::{validate_slug, BoundingBox, SceneConfig, SceneDto};
use spatial_core::spline;
use sqlx::FromRow;
use uuid::Uuid;

use crate::error::AppError;
use crate::state::AppState;

const MAX_SCENES_LIMIT: i64 = 100;
const MAX_TEXT_FIELD_BYTES: usize = 64 * 1024;
const MAX_TITLE_LEN: usize = 200;
const MAX_CONCURRENT_UPLOADS: usize = 8;
const MULTIPART_READ_TIMEOUT: Duration = Duration::from_secs(120);

pub(crate) static UPLOAD_SEMAPHORE: tokio::sync::Semaphore =
    tokio::sync::Semaphore::const_new(MAX_CONCURRENT_UPLOADS);

pub(crate) fn map_multipart_error(err: axum::extract::multipart::MultipartError) -> AppError {
    if err.status() == StatusCode::PAYLOAD_TOO_LARGE {
        AppError::PayloadTooLarge("uploaded payload exceeds maximum upload size".to_string())
    } else {
        AppError::BadRequest(format!("invalid multipart payload: {err}"))
    }
}

pub(crate) fn map_multipart_rejection(
    err: axum::extract::multipart::MultipartRejection,
) -> AppError {
    use axum::response::IntoResponse;
    let status = err.into_response().status();
    if status == StatusCode::PAYLOAD_TOO_LARGE {
        AppError::PayloadTooLarge("uploaded payload exceeds maximum upload size".to_string())
    } else {
        AppError::BadRequest("invalid multipart request".to_string())
    }
}

#[derive(Debug, FromRow)]
struct SceneRow {
    id: Uuid,
    location_id: Uuid,
    title: String,
    asset_object_key: String,
    asset_url: String,
    asset_size_bytes: i64,
    triangle_count: i64,
    bounding_box: Option<sqlx::types::Json<BoundingBox>>,
    scene_config: Option<sqlx::types::Json<SceneConfig>>,
    is_published: bool,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

impl From<SceneRow> for SceneDto {
    fn from(r: SceneRow) -> Self {
        Self {
            id: r.id,
            location_id: r.location_id,
            title: r.title,
            asset_object_key: r.asset_object_key,
            asset_url: r.asset_url,
            asset_size_bytes: r.asset_size_bytes,
            triangle_count: r.triangle_count,
            bounding_box: r.bounding_box.map(|j| j.0),
            scene_config: r.scene_config.map(|j| j.0),
            is_published: r.is_published,
            created_at: r.created_at,
            updated_at: r.updated_at,
        }
    }
}

/// Lists published scenes for a location (`GET /api/v1/locations/:slug/scenes`).
pub async fn list_location_scenes(
    State(state): State<AppState>,
    Path(slug): Path<String>,
) -> Result<Json<Vec<SceneDto>>, AppError> {
    validate_slug(&slug)?;

    let location_id = sqlx::query_scalar::<_, Uuid>("SELECT id FROM locations WHERE slug = $1")
        .bind(&slug)
        .fetch_optional(&state.db)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("location '{slug}' not found")))?;

    let rows = sqlx::query_as::<_, SceneRow>(
        r#"
        SELECT
            id, location_id, title, asset_object_key, asset_url,
            asset_size_bytes, triangle_count, bounding_box, scene_config,
            is_published, created_at, updated_at
        FROM scenes
        WHERE location_id = $1 AND is_published = TRUE
        ORDER BY created_at DESC
        LIMIT $2
        "#,
    )
    .bind(location_id)
    .bind(MAX_SCENES_LIMIT)
    .fetch_all(&state.db)
    .await?;

    Ok(Json(rows.into_iter().map(SceneDto::from).collect()))
}

/// Fetches a single scene by UUID (`GET /api/v1/scenes/:id`).
pub async fn get_scene_by_id(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> Result<Json<SceneDto>, AppError> {
    let row = sqlx::query_as::<_, SceneRow>(
        r#"
        SELECT
            id, location_id, title, asset_object_key, asset_url,
            asset_size_bytes, triangle_count, bounding_box, scene_config,
            is_published, created_at, updated_at
        FROM scenes
        WHERE id = $1
        "#,
    )
    .bind(id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("scene '{id}' not found")))?;

    Ok(Json(SceneDto::from(row)))
}

/// Uploads and validates a `.glb` scene asset (`POST /api/v1/locations/:slug/scenes`).
pub async fn upload_scene(
    State(state): State<AppState>,
    Path(slug): Path<String>,
    mut multipart: Multipart,
) -> Result<(StatusCode, Json<SceneDto>), AppError> {
    validate_slug(&slug)?;

    let location_id = sqlx::query_scalar::<_, Uuid>("SELECT id FROM locations WHERE slug = $1")
        .bind(&slug)
        .fetch_optional(&state.db)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("location '{slug}' not found")))?;

    let permit = UPLOAD_SEMAPHORE.try_acquire().map_err(|_| {
        AppError::ServiceUnavailable("upload concurrency limit reached; try again".to_string())
    })?;

    let max_upload_bytes = state.config.max_upload_bytes;
    let mut title: Option<String> = None;
    let mut scene_config: Option<SceneConfig> = None;
    let mut is_published = true;
    let mut glb_bytes: Option<Bytes> = None;

    tokio::time::timeout(MULTIPART_READ_TIMEOUT, async {
        while let Some(field) = multipart.next_field().await.map_err(map_multipart_error)? {
            let name = field.name().unwrap_or("").to_string();
            match name.as_str() {
                "title" => {
                    let raw = read_bounded_text(field, MAX_TEXT_FIELD_BYTES).await?;
                    title = Some(raw);
                }
                "scene_config" => {
                    let raw = read_bounded_optional_text(field, MAX_TEXT_FIELD_BYTES).await?;
                    if !raw.trim().is_empty() {
                        let parsed: SceneConfig = serde_json::from_str(&raw).map_err(|err| {
                            AppError::UnprocessableEntity(format!(
                                "invalid scene_config JSON: {err}"
                            ))
                        })?;
                        validate_scene_config(&parsed)?;
                        scene_config = Some(parsed);
                    }
                }
                "is_published" => {
                    let raw = read_bounded_text(field, 32).await?;
                    is_published = raw.trim().parse::<bool>().map_err(|_| {
                        AppError::BadRequest("is_published must be true or false".to_string())
                    })?;
                }
                "file" | "asset" => {
                    let bytes = read_bounded_bytes(field, max_upload_bytes).await?;
                    glb_bytes = Some(bytes);
                }
                _ => {}
            }
        }
        Ok::<(), AppError>(())
    })
    .await
    .map_err(|_| AppError::BadRequest("multipart upload timed out".to_string()))??;

    let title_str = validate_title(title.as_deref())?;
    let raw_glb = glb_bytes.ok_or_else(|| {
        AppError::BadRequest("multipart upload must include a 'file' field".to_string())
    })?;

    let inspect_bytes = raw_glb.clone();
    let metadata = tokio::task::spawn_blocking(move || {
        asset_optimizer::validate_and_inspect_glb(&inspect_bytes, max_upload_bytes)
    })
    .await
    .map_err(|err| AppError::Internal(format!("glb inspection task panicked: {err}")))??;

    let asset_size_bytes = i64::try_from(metadata.byte_size)
        .map_err(|_| AppError::UnprocessableEntity("asset byte_size overflow".to_string()))?;
    let triangle_count = i64::try_from(metadata.triangle_count)
        .map_err(|_| AppError::UnprocessableEntity("triangle_count overflow".to_string()))?;

    let scene_id = Uuid::new_v4();
    let object_key = format!("public/scenes/{scene_id}.glb");
    let asset_url = state
        .storage
        .put_public_object(&object_key, "model/gltf-binary", raw_glb)
        .await?;
    drop(permit);

    let insert_res = sqlx::query_as::<_, SceneRow>(
        r#"
        INSERT INTO scenes (
            id, location_id, title, asset_object_key, asset_url,
            asset_size_bytes, triangle_count, bounding_box, scene_config, is_published
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
        RETURNING
            id, location_id, title, asset_object_key, asset_url,
            asset_size_bytes, triangle_count, bounding_box, scene_config,
            is_published, created_at, updated_at
        "#,
    )
    .bind(scene_id)
    .bind(location_id)
    .bind(&title_str)
    .bind(&object_key)
    .bind(&asset_url)
    .bind(asset_size_bytes)
    .bind(triangle_count)
    .bind(sqlx::types::Json(metadata.bounding_box))
    .bind(scene_config.map(sqlx::types::Json))
    .bind(is_published)
    .fetch_one(&state.db)
    .await;

    match insert_res {
        Ok(row) => Ok((StatusCode::CREATED, Json(SceneDto::from(row)))),
        Err(db_err) => {
            // Roll back MinIO object if DB persistence fails
            if let Err(del_err) = state.storage.delete_object(&object_key).await {
                tracing::error!(error = %del_err, key = %object_key, "failed to roll back MinIO object");
            }
            Err(AppError::from(db_err))
        }
    }
}

pub(crate) async fn read_bounded_bytes(
    field: axum::extract::multipart::Field<'_>,
    max_bytes: usize,
) -> Result<Bytes, AppError> {
    read_bounded_bytes_inner(field, max_bytes, false).await
}

async fn read_bounded_bytes_inner(
    mut field: axum::extract::multipart::Field<'_>,
    max_bytes: usize,
    allow_empty: bool,
) -> Result<Bytes, AppError> {
    let mut buf = BytesMut::new();
    while let Some(chunk) = field.chunk().await.map_err(map_multipart_error)? {
        let next_len = buf.len().checked_add(chunk.len()).ok_or_else(|| {
            AppError::PayloadTooLarge("uploaded payload exceeds size limit".to_string())
        })?;
        if next_len > max_bytes {
            return Err(AppError::PayloadTooLarge(format!(
                "uploaded payload exceeds limit of {max_bytes} bytes"
            )));
        }
        buf.extend_from_slice(&chunk);
    }
    if !allow_empty && buf.is_empty() {
        return Err(AppError::UnprocessableEntity(
            "uploaded file must not be empty".to_string(),
        ));
    }
    Ok(buf.freeze())
}

pub(crate) async fn read_bounded_text(
    field: axum::extract::multipart::Field<'_>,
    max_bytes: usize,
) -> Result<String, AppError> {
    let bytes = read_bounded_bytes_inner(field, max_bytes, false).await?;
    decode_utf8_no_nul(bytes)
}

async fn read_bounded_optional_text(
    field: axum::extract::multipart::Field<'_>,
    max_bytes: usize,
) -> Result<String, AppError> {
    let bytes = read_bounded_bytes_inner(field, max_bytes, true).await?;
    decode_utf8_no_nul(bytes)
}

fn decode_utf8_no_nul(bytes: Bytes) -> Result<String, AppError> {
    let text = String::from_utf8(bytes.to_vec()).map_err(|_| {
        AppError::BadRequest("multipart text field must be valid UTF-8".to_string())
    })?;
    if text.contains('\0') {
        return Err(AppError::UnprocessableEntity(
            "text field must not contain NUL bytes".to_string(),
        ));
    }
    Ok(text)
}

fn validate_title(raw: Option<&str>) -> Result<String, AppError> {
    let trimmed = raw
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::UnprocessableEntity("title is required".to_string()))?;
    if trimmed.contains('\0') {
        return Err(AppError::UnprocessableEntity(
            "title must not contain NUL bytes".to_string(),
        ));
    }
    if trimmed.chars().count() > MAX_TITLE_LEN {
        return Err(AppError::UnprocessableEntity(format!(
            "title must not exceed {MAX_TITLE_LEN} characters"
        )));
    }
    Ok(trimmed.to_string())
}

fn validate_scene_config(cfg: &SceneConfig) -> Result<(), AppError> {
    if !cfg.keyframes.is_empty() {
        spline::validate_keyframes(&cfg.keyframes)?;
    }
    if let Some(amb) = cfg.ambient_intensity {
        if !amb.is_finite() || !(0.0..=10.0).contains(&amb) {
            return Err(AppError::UnprocessableEntity(
                "ambient_intensity must be finite and within [0, 10]".to_string(),
            ));
        }
    }
    if let Some(exp) = cfg.exposure {
        if !exp.is_finite() || !(0.0..=10.0).contains(&exp) {
            return Err(AppError::UnprocessableEntity(
                "exposure must be finite and within [0, 10]".to_string(),
            ));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use axum::body::Body;
    use axum::http::Request;
    use axum::routing::post;
    use axum::Router;
    use tower::ServiceExt;

    use super::*;

    #[test]
    fn validates_title_and_scene_config() {
        assert_eq!(
            validate_title(Some("  Night Scene  ")).unwrap(),
            "Night Scene"
        );
        assert!(validate_title(None).is_err());
        assert!(validate_title(Some("   ")).is_err());
        assert!(validate_title(Some("Bad\0Title")).is_err());
        assert!(validate_title(Some(&"a".repeat(MAX_TITLE_LEN + 1))).is_err());

        let bad_cfg = SceneConfig {
            keyframes: vec![shared_models::CameraKeyframe {
                position: [0.0; 3],
                quaternion: [0.0; 4],
                timestamp_sec: 0.0,
                fov: None,
            }],
            ambient_intensity: None,
            exposure: None,
        };
        assert!(validate_scene_config(&bad_cfg).is_err());
    }

    #[tokio::test]
    async fn oneshot_enforces_multipart_cap_and_rejects_invalid_glb_magic() {
        use axum::extract::DefaultBodyLimit;

        async fn inspect_upload(mut multipart: Multipart) -> Result<StatusCode, AppError> {
            let max_bytes = 256;
            while let Some(field) = multipart.next_field().await.map_err(map_multipart_error)? {
                if field.name() == Some("file") {
                    let data = read_bounded_bytes(field, max_bytes).await?;
                    asset_optimizer::validate_and_inspect_glb(&data, max_bytes)?;
                    return Ok(StatusCode::CREATED);
                }
            }
            Err(AppError::BadRequest("missing file".to_string()))
        }

        let app = Router::new()
            .route("/upload", post(inspect_upload))
            .layer(DefaultBodyLimit::max(256));
        let boundary = "----CinemaBoundary";

        // Invalid magic bytes -> 422
        let invalid_body = format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"bad.glb\"\r\nContent-Type: model/gltf-binary\r\n\r\nNOT_A_GLB_FILE\r\n--{boundary}--\r\n"
        );
        let resp_magic = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/upload")
                    .header(
                        "content-type",
                        format!("multipart/form-data; boundary={boundary}"),
                    )
                    .body(Body::from(invalid_body))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_magic.status(), StatusCode::UNPROCESSABLE_ENTITY);

        // Oversized (> 256 bytes, triggers DefaultBodyLimit + map_multipart_error) -> 413
        let oversized_payload = "A".repeat(300);
        let oversized_body = format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"big.glb\"\r\nContent-Type: model/gltf-binary\r\n\r\n{oversized_payload}\r\n--{boundary}--\r\n"
        );
        let resp_big = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/upload")
                    .header(
                        "content-type",
                        format!("multipart/form-data; boundary={boundary}"),
                    )
                    .body(Body::from(oversized_body))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_big.status(), StatusCode::PAYLOAD_TOO_LARGE);
    }
}
