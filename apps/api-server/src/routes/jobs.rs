use std::str::FromStr;
use std::time::Duration;

use axum::body::Body;
use axum::extract::{FromRequest, Multipart, Path, Query, Request, State};
use axum::http::header::CONTENT_TYPE;
use axum::http::StatusCode;
use axum::Json;
use bytes::Bytes;
use chrono::{DateTime, Utc};
use serde::Deserialize;
use shared_models::{AssetMetadata, JobDto, JobStatus, PaginatedResponse, ReconJobPayload};
use sqlx::{FromRow, Postgres, QueryBuilder};
use uuid::Uuid;

use crate::error::AppError;
use crate::routes::scenes::{
    map_multipart_error, map_multipart_rejection, read_bounded_bytes, read_bounded_text,
    UPLOAD_SEMAPHORE,
};
use crate::state::AppState;

const MAX_PAGE_LIMIT: i64 = 100;
const DEFAULT_PAGE_LIMIT: i64 = 20;
const MAX_PAGE_OFFSET: i64 = 10_000;
const MAX_JSON_JOB_BYTES: usize = 64 * 1024;
const MULTIPART_READ_TIMEOUT: Duration = Duration::from_secs(120);

#[derive(Debug, Deserialize)]
pub struct ListJobsQuery {
    pub limit: Option<i64>,
    pub offset: Option<i64>,
    pub location_id: Option<Uuid>,
    pub status: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct CreateJobJsonRequest {
    pub location_id: Uuid,
    #[serde(default)]
    pub prompt: Option<String>,
}

#[derive(Debug, FromRow)]
struct JobRow {
    id: Uuid,
    location_id: Uuid,
    scene_id: Option<Uuid>,
    status: String,
    source_object_key: String,
    result_object_key: Option<String>,
    result_asset_url: Option<String>,
    error_message: Option<String>,
    metadata: Option<sqlx::types::Json<AssetMetadata>>,
    attempts: i32,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
    total_count: Option<i64>,
}

impl TryFrom<JobRow> for JobDto {
    type Error = AppError;

    fn try_from(r: JobRow) -> Result<Self, Self::Error> {
        let status = JobStatus::from_str(&r.status)?;
        Ok(Self {
            id: r.id,
            location_id: r.location_id,
            scene_id: r.scene_id,
            status,
            source_object_key: r.source_object_key,
            result_object_key: r.result_object_key,
            result_asset_url: r.result_asset_url,
            error_message: r.error_message,
            metadata: r.metadata.map(|j| j.0),
            attempts: r.attempts,
            created_at: r.created_at,
            updated_at: r.updated_at,
        })
    }
}

struct ValidatedJobListParams {
    limit: i64,
    offset: i64,
    location_id: Option<Uuid>,
    status: Option<String>,
}

fn validate_job_list_query(query: &ListJobsQuery) -> Result<ValidatedJobListParams, AppError> {
    let limit = query.limit.unwrap_or(DEFAULT_PAGE_LIMIT);
    if !(1..=MAX_PAGE_LIMIT).contains(&limit) {
        return Err(AppError::BadRequest(format!(
            "limit must be between 1 and {MAX_PAGE_LIMIT}"
        )));
    }
    let offset = query.offset.unwrap_or(0);
    if !(0..=MAX_PAGE_OFFSET).contains(&offset) {
        return Err(AppError::BadRequest(format!(
            "offset must be between 0 and {MAX_PAGE_OFFSET}"
        )));
    }

    let status = match query
        .status
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(raw) => {
            let parsed = JobStatus::from_str(raw)?;
            Some(parsed.as_str().to_string())
        }
        None => None,
    };

    Ok(ValidatedJobListParams {
        limit,
        offset,
        location_id: query.location_id,
        status,
    })
}

fn push_job_filters<'a>(qb: &mut QueryBuilder<'a, Postgres>, params: &'a ValidatedJobListParams) {
    let mut has_where = false;

    if let Some(loc_id) = params.location_id {
        qb.push(" WHERE location_id = ");
        qb.push_bind(loc_id);
        has_where = true;
    }

    if let Some(status) = params.status.as_deref() {
        qb.push(if has_where { " AND " } else { " WHERE " });
        qb.push("status = ");
        qb.push_bind(status);
    }
}

/// Lists reconstruction jobs with bounded pagination (`GET /api/v1/jobs`).
pub async fn list_jobs(
    State(state): State<AppState>,
    Query(query): Query<ListJobsQuery>,
) -> Result<Json<PaginatedResponse<JobDto>>, AppError> {
    let params = validate_job_list_query(&query)?;

    let mut data_qb: QueryBuilder<'_, Postgres> = QueryBuilder::new(
        "SELECT id, location_id, scene_id, status, source_object_key, \
         result_object_key, result_asset_url, error_message, metadata, attempts, \
         created_at, updated_at, COUNT(*) OVER() AS total_count FROM jobs",
    );
    push_job_filters(&mut data_qb, &params);
    data_qb.push(" ORDER BY created_at DESC, id DESC LIMIT ");
    data_qb.push_bind(params.limit);
    data_qb.push(" OFFSET ");
    data_qb.push_bind(params.offset);

    let rows = data_qb
        .build_query_as::<JobRow>()
        .fetch_all(&state.db)
        .await?;

    let total = if let Some(first) = rows.first() {
        first.total_count.unwrap_or(0)
    } else if params.offset > 0 {
        let mut count_qb: QueryBuilder<'_, Postgres> =
            QueryBuilder::new("SELECT COUNT(*) FROM jobs");
        push_job_filters(&mut count_qb, &params);
        count_qb
            .build_query_scalar::<i64>()
            .fetch_one(&state.db)
            .await?
    } else {
        0
    };

    let items = rows
        .into_iter()
        .map(JobDto::try_from)
        .collect::<Result<Vec<_>, _>>()?;

    Ok(Json(PaginatedResponse {
        items,
        total,
        limit: params.limit,
        offset: params.offset,
    }))
}

/// Fetches a single reconstruction job by UUID (`GET /api/v1/jobs/:id`).
pub async fn get_job_by_id(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> Result<Json<JobDto>, AppError> {
    let row = sqlx::query_as::<_, JobRow>(
        r#"
        SELECT
            id, location_id, scene_id, status, source_object_key,
            result_object_key, result_asset_url, error_message, metadata,
            attempts, created_at, updated_at, NULL::bigint AS total_count
        FROM jobs
        WHERE id = $1
        "#,
    )
    .bind(id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("job '{id}' not found")))?;

    Ok(Json(JobDto::try_from(row)?))
}

/// Submits a reconstruction job via multipart or JSON payload (`POST /api/v1/jobs`).
pub async fn create_job(
    State(state): State<AppState>,
    req: Request<Body>,
) -> Result<(StatusCode, Json<JobDto>), AppError> {
    let content_type = req
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();

    let mut _upload_permit = None;
    let (location_id, source_bytes, source_content_type) = if content_type
        .starts_with("multipart/form-data")
    {
        let permit = UPLOAD_SEMAPHORE.try_acquire().map_err(|_| {
            AppError::ServiceUnavailable("upload concurrency limit reached; try again".to_string())
        })?;
        _upload_permit = Some(permit);
        let mut multipart = Multipart::from_request(req, &state)
            .await
            .map_err(map_multipart_rejection)?;
        let mut loc_id: Option<Uuid> = None;
        let mut file_bytes: Option<Bytes> = None;
        let max_upload_bytes = state.config.max_upload_bytes;

        tokio::time::timeout(MULTIPART_READ_TIMEOUT, async {
            while let Some(field) = multipart.next_field().await.map_err(map_multipart_error)? {
                match field.name().unwrap_or("") {
                    "location_id" => {
                        let raw = read_bounded_text(field, 128).await?;
                        loc_id = Some(Uuid::parse_str(raw.trim()).map_err(|_| {
                            AppError::BadRequest("location_id must be a valid UUID".to_string())
                        })?);
                    }
                    "file" | "source" => {
                        file_bytes = Some(read_bounded_bytes(field, max_upload_bytes).await?);
                    }
                    _ => {}
                }
            }
            Ok::<(), AppError>(())
        })
        .await
        .map_err(|_| AppError::BadRequest("multipart upload timed out".to_string()))??;

        let parsed_loc = loc_id.ok_or_else(|| {
            AppError::BadRequest("multipart upload requires location_id".to_string())
        })?;
        let raw_bytes = file_bytes.ok_or_else(|| {
            AppError::BadRequest("multipart upload requires a 'file' field".to_string())
        })?;
        (parsed_loc, raw_bytes, "application/octet-stream")
    } else if content_type.starts_with("application/json") {
        let json_cap = MAX_JSON_JOB_BYTES.min(state.config.max_upload_bytes);
        let body_bytes = tokio::time::timeout(
            Duration::from_secs(15),
            axum::body::to_bytes(req.into_body(), json_cap),
        )
        .await
        .map_err(|_| AppError::BadRequest("JSON job request timed out".to_string()))?
        .map_err(|err| {
            let msg = err.to_string();
            if msg.contains("length limit exceeded") {
                AppError::PayloadTooLarge("JSON job payload exceeds size limit".to_string())
            } else {
                AppError::BadRequest(format!("failed reading JSON job body: {msg}"))
            }
        })?;
        let payload: CreateJobJsonRequest = serde_json::from_slice(&body_bytes)
            .map_err(|err| AppError::BadRequest(format!("invalid JSON job request: {err}")))?;
        let serialized = serde_json::to_vec(&serde_json::json!({
            "prompt": payload.prompt.unwrap_or_default()
        }))
        .map_err(|err| AppError::Internal(format!("job metadata encode failed: {err}")))?;
        (
            payload.location_id,
            Bytes::from(serialized),
            "application/json",
        )
    } else {
        return Err(AppError::BadRequest(
            "content-type must be multipart/form-data or application/json".to_string(),
        ));
    };

    // Ensure target location exists before writing to staging storage
    let exists: Option<Uuid> = sqlx::query_scalar("SELECT id FROM locations WHERE id = $1")
        .bind(location_id)
        .fetch_optional(&state.db)
        .await?;
    if exists.is_none() {
        return Err(AppError::NotFound(format!(
            "location '{location_id}' not found"
        )));
    }

    let job_id = Uuid::new_v4();
    let scene_id = Uuid::new_v4();
    let source_object_key = format!("staging/jobs/{job_id}/source.bin");
    let output_prefix = format!("public/scenes/{scene_id}");

    state
        .storage
        .put_staging_object(&source_object_key, source_content_type, source_bytes)
        .await?;
    drop(_upload_permit);

    let insert_res = sqlx::query_as::<_, JobRow>(
        r#"
        INSERT INTO jobs (id, location_id, status, source_object_key)
        VALUES ($1, $2, 'queued', $3)
        RETURNING
            id, location_id, scene_id, status, source_object_key,
            result_object_key, result_asset_url, error_message, metadata,
            attempts, created_at, updated_at, NULL::bigint AS total_count
        "#,
    )
    .bind(job_id)
    .bind(location_id)
    .bind(&source_object_key)
    .fetch_one(&state.db)
    .await;

    let row = match insert_res {
        Ok(row) => row,
        Err(db_err) => {
            if let Err(del_err) = state.storage.delete_object(&source_object_key).await {
                tracing::error!(
                    error = %del_err,
                    key = %source_object_key,
                    "failed to roll back staging object"
                );
            }
            return Err(AppError::from(db_err));
        }
    };

    let queue_payload = ReconJobPayload {
        job_id,
        location_id,
        scene_id,
        source_object_key: source_object_key.clone(),
        output_prefix,
        requested_at: row.created_at,
    };

    let enqueue_res = tokio::time::timeout(
        Duration::from_secs(5),
        state.queue.enqueue_recon_job(&queue_payload),
    )
    .await
    .map_err(|_| AppError::ServiceUnavailable("redis enqueue timed out".to_string()))
    .and_then(|res| res);

    if let Err(enqueue_err) = enqueue_res {
        if let Err(upd_err) =
            sqlx::query("UPDATE jobs SET status = 'failed', error_message = $2 WHERE id = $1")
                .bind(job_id)
                .bind("failed to enqueue reconstruction job")
                .execute(&state.db)
                .await
        {
            tracing::error!(
                error = %upd_err,
                %job_id,
                "failed to mark job as failed after Redis enqueue error"
            );
        }
        if let Err(del_err) = state.storage.delete_object(&source_object_key).await {
            tracing::error!(
                error = %del_err,
                key = %source_object_key,
                "failed to clean up staging object after Redis enqueue error"
            );
        }
        return Err(enqueue_err);
    }

    Ok((StatusCode::ACCEPTED, Json(JobDto::try_from(row)?)))
}

#[cfg(test)]
mod tests {
    use axum::extract::DefaultBodyLimit;
    use axum::routing::post;
    use axum::Router;
    use tower::ServiceExt;

    use super::*;

    #[test]
    fn validates_job_list_query_bounds_and_status() {
        let valid = ListJobsQuery {
            limit: Some(25),
            offset: Some(0),
            location_id: None,
            status: Some("queued".to_string()),
        };
        let parsed = validate_job_list_query(&valid).unwrap();
        assert_eq!(parsed.limit, 25);
        assert_eq!(parsed.status.as_deref(), Some("queued"));

        let over_limit = ListJobsQuery {
            limit: Some(101),
            offset: None,
            location_id: None,
            status: None,
        };
        assert!(matches!(
            validate_job_list_query(&over_limit),
            Err(AppError::BadRequest(_))
        ));

        let bad_status = ListJobsQuery {
            limit: None,
            offset: None,
            location_id: None,
            status: Some("invalid_status".to_string()),
        };
        assert!(matches!(
            validate_job_list_query(&bad_status),
            Err(AppError::UnprocessableEntity(_))
        ));
    }

    #[tokio::test]
    async fn oneshot_enforces_job_json_and_multipart_size_caps() {
        async fn check_job_body(req: Request<Body>) -> Result<StatusCode, AppError> {
            let ct = req
                .headers()
                .get(CONTENT_TYPE)
                .and_then(|v| v.to_str().ok())
                .unwrap_or("")
                .to_ascii_lowercase();
            if ct.starts_with("multipart/form-data") {
                let mut mp = Multipart::from_request(req, &())
                    .await
                    .map_err(map_multipart_rejection)?;
                while let Some(field) = mp.next_field().await.map_err(map_multipart_error)? {
                    let _ = read_bounded_bytes(field, 256).await?;
                }
                Ok(StatusCode::ACCEPTED)
            } else {
                let bytes = axum::body::to_bytes(req.into_body(), 128)
                    .await
                    .map_err(|err| {
                        if err.to_string().contains("length limit exceeded") {
                            AppError::PayloadTooLarge("too large".into())
                        } else {
                            AppError::BadRequest("bad body".into())
                        }
                    })?;
                let _: CreateJobJsonRequest = serde_json::from_slice(&bytes)
                    .map_err(|e| AppError::BadRequest(e.to_string()))?;
                Ok(StatusCode::ACCEPTED)
            }
        }

        let app = Router::new()
            .route("/api/v1/jobs", post(check_job_body))
            .layer(DefaultBodyLimit::max(256));

        // JSON > 128 bytes -> 413
        let big_json = format!(
            r#"{{"location_id":"{}","prompt":"{}"}}"#,
            Uuid::new_v4(),
            "x".repeat(150)
        );
        let resp_json = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/jobs")
                    .header("content-type", "application/json")
                    .body(Body::from(big_json))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_json.status(), StatusCode::PAYLOAD_TOO_LARGE);

        // Multipart > 256 bytes -> 413
        let boundary = "----JobBoundary";
        let big_mp = format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"in.bin\"\r\n\r\n{}\r\n--{boundary}--\r\n",
            "B".repeat(300)
        );
        let resp_mp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/jobs")
                    .header(
                        "content-type",
                        format!("multipart/form-data; boundary={boundary}"),
                    )
                    .body(Body::from(big_mp))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_mp.status(), StatusCode::PAYLOAD_TOO_LARGE);
    }
}
