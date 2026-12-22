use std::sync::Arc;
use std::time::Duration;

use aws_sdk_s3::config::timeout::TimeoutConfig;
use aws_sdk_s3::config::{Credentials, Region};
use aws_sdk_s3::primitives::ByteStream;
use aws_sdk_s3::Client as S3Client;
use bytes::{Bytes, BytesMut};
use shared_models::{
    format_public_storage_url, validate_object_key, AssetMetadata, ReconJobPayload,
};
use sqlx::postgres::PgPoolOptions;
use sqlx::PgPool;
use thiserror::Error;
use uuid::Uuid;

use crate::config::WorkerConfig;

const MAX_ERROR_MSG_LEN: usize = 500;
const MAX_JOB_ATTEMPTS: i32 = 3;

#[derive(Debug, Error)]
pub enum ProcessorError {
    #[error("invalid job payload: {0}")]
    InvalidPayload(String),
    #[error("AI pipeline returned HTTP {0}")]
    PipelineHttpStatus(u16),
    #[error("AI pipeline request failed: {0}")]
    Pipeline(String),
    #[error("generated GLB exceeds max upload size ({max_bytes} bytes)")]
    ResponseTooLarge { max_bytes: usize },
    #[error("asset validation failed: {0}")]
    Asset(#[from] asset_optimizer::AssetError),
    #[error("storage upload failed: {0}")]
    Storage(String),
    #[error("database error: {0}")]
    Database(#[from] sqlx::Error),
}

#[derive(Clone)]
pub struct WorkerProcessor {
    db: PgPool,
    s3: S3Client,
    http: reqwest::Client,
    config: Arc<WorkerConfig>,
}

impl WorkerProcessor {
    pub async fn from_config(config: WorkerConfig) -> Result<Self, ProcessorError> {
        let db = PgPoolOptions::new()
            .max_connections(10)
            .acquire_timeout(Duration::from_secs(5))
            .connect(&config.database_url)
            .await?;

        let creds = Credentials::new(
            config.s3_access_key_id.clone(),
            config.s3_secret_access_key.clone(),
            None,
            None,
            "cinema-geo-3d-worker",
        );
        let timeout_config = TimeoutConfig::builder()
            .connect_timeout(Duration::from_secs(3))
            .read_timeout(Duration::from_secs(30))
            .operation_attempt_timeout(Duration::from_secs(60))
            .operation_timeout(Duration::from_secs(90))
            .build();
        let s3_conf = aws_sdk_s3::config::Builder::new()
            .credentials_provider(creds)
            .region(Region::new(config.s3_region.clone()))
            .endpoint_url(config.s3_endpoint.clone())
            .force_path_style(config.s3_force_path_style)
            .timeout_config(timeout_config)
            .behavior_version_latest()
            .build();
        let s3 = S3Client::from_conf(s3_conf);

        let http = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(5))
            .timeout(config.ai_pipeline_timeout)
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|err| ProcessorError::Pipeline(format!("http client build failed: {err}")))?;

        Ok(Self {
            db,
            s3,
            http,
            config: Arc::new(config),
        })
    }

    /// Processes a single queued reconstruction job end-to-end.
    pub async fn process_job(&self, payload: &ReconJobPayload) -> Result<(), ProcessorError> {
        if let Err(err) = validate_job_payload(payload) {
            tracing::warn!(job_id = %payload.job_id, error = %err, "rejecting invalid job payload");
            return Err(err);
        }

        let claim = sqlx::query(
            r#"
            UPDATE jobs
            SET status = 'processing',
                attempts = attempts + 1,
                error_message = NULL
            WHERE id = $1
              AND location_id = $2
              AND source_object_key = $3
              AND (scene_id IS NULL OR scene_id = $4)
              AND status IN ('queued', 'failed')
              AND attempts < $5
            "#,
        )
        .bind(payload.job_id)
        .bind(payload.location_id)
        .bind(&payload.source_object_key)
        .bind(payload.scene_id)
        .bind(MAX_JOB_ATTEMPTS)
        .execute(&self.db)
        .await?;

        if claim.rows_affected() == 0 {
            tracing::warn!(
                job_id = %payload.job_id,
                "skipping job: missing, mismatched, or already claimed/completed"
            );
            return Ok(());
        }

        match self.run_job_inner(payload).await {
            Ok(()) => Ok(()),
            Err(err) => {
                tracing::error!(job_id = %payload.job_id, error = %err, "job processing failed");
                let msg = sanitize_error(&err);
                self.mark_failed(payload.job_id, &msg).await;
                Err(err)
            }
        }
    }

    async fn run_job_inner(&self, payload: &ReconJobPayload) -> Result<(), ProcessorError> {
        let endpoint = format!("{}/generate", self.config.ai_pipeline_url);
        let mut resp = self
            .http
            .post(endpoint)
            .json(payload)
            .send()
            .await
            .map_err(|err| ProcessorError::Pipeline(format!("request error: {err}")))?;

        if !resp.status().is_success() {
            return Err(ProcessorError::PipelineHttpStatus(resp.status().as_u16()));
        }

        let glb_bytes = read_bounded_response(&mut resp, self.config.max_upload_bytes).await?;
        let inspect_bytes = glb_bytes.clone();
        let max_bytes = self.config.max_upload_bytes;

        let metadata = tokio::task::spawn_blocking(move || {
            asset_optimizer::validate_and_inspect_glb(&inspect_bytes, max_bytes)
        })
        .await
        .map_err(|err| ProcessorError::Pipeline(format!("glb inspection panicked: {err}")))??;

        let asset_size_bytes = i64::try_from(metadata.byte_size)
            .map_err(|_| ProcessorError::InvalidPayload("asset byte_size overflow".to_string()))?;
        let triangle_count = i64::try_from(metadata.triangle_count)
            .map_err(|_| ProcessorError::InvalidPayload("triangle_count overflow".to_string()))?;

        let existing_scene_loc: Option<Uuid> =
            sqlx::query_scalar("SELECT location_id FROM scenes WHERE id = $1")
                .bind(payload.scene_id)
                .fetch_optional(&self.db)
                .await?;
        if let Some(owner_loc) = existing_scene_loc {
            if owner_loc != payload.location_id {
                return Err(ProcessorError::InvalidPayload(
                    "scene_id belongs to a different location".to_string(),
                ));
            }
        }
        let is_new_scene = existing_scene_loc.is_none();

        let result_key = format!("public/scenes/{}.glb", payload.scene_id);
        let result_url = format_public_storage_url(&self.config.s3_bucket, &result_key)
            .map_err(|e| ProcessorError::InvalidPayload(e.to_string()))?;

        let mut put_req = self
            .s3
            .put_object()
            .bucket(&self.config.s3_bucket)
            .key(&result_key)
            .content_type("model/gltf-binary")
            .body(ByteStream::from(glb_bytes));
        if is_new_scene {
            put_req = put_req.if_none_match("*");
        }
        put_req
            .send()
            .await
            .map_err(|err| ProcessorError::Storage(format!("put_object failed: {err}")))?;

        if let Err(db_err) = self
            .persist_completed_job(
                payload,
                &result_key,
                &result_url,
                asset_size_bytes,
                triangle_count,
                metadata,
            )
            .await
        {
            if is_new_scene {
                let referenced_by_scene: bool = sqlx::query_scalar(
                    "SELECT EXISTS(SELECT 1 FROM scenes WHERE asset_object_key = $1)",
                )
                .bind(&result_key)
                .fetch_one(&self.db)
                .await
                .unwrap_or(true);

                if !referenced_by_scene {
                    if let Err(del_err) = self
                        .s3
                        .delete_object()
                        .bucket(&self.config.s3_bucket)
                        .key(&result_key)
                        .send()
                        .await
                    {
                        tracing::error!(
                            error = %del_err,
                            key = %result_key,
                            "failed to roll back MinIO object after DB persistence error"
                        );
                    }
                }
            }
            return Err(db_err);
        }

        tracing::info!(
            job_id = %payload.job_id,
            scene_id = %payload.scene_id,
            %result_url,
            "reconstruction job completed"
        );
        Ok(())
    }

    async fn persist_completed_job(
        &self,
        payload: &ReconJobPayload,
        result_key: &str,
        result_url: &str,
        asset_size_bytes: i64,
        triangle_count: i64,
        metadata: AssetMetadata,
    ) -> Result<(), ProcessorError> {
        let mut tx = self.db.begin().await?;
        let scene_res = sqlx::query(
            r#"
            INSERT INTO scenes (
                id, location_id, title, asset_object_key, asset_url,
                asset_size_bytes, triangle_count, bounding_box, is_published
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, TRUE)
            ON CONFLICT (id) DO UPDATE SET
                asset_object_key = EXCLUDED.asset_object_key,
                asset_url = EXCLUDED.asset_url,
                asset_size_bytes = EXCLUDED.asset_size_bytes,
                triangle_count = EXCLUDED.triangle_count,
                bounding_box = EXCLUDED.bounding_box
            WHERE scenes.location_id = EXCLUDED.location_id
            "#,
        )
        .bind(payload.scene_id)
        .bind(payload.location_id)
        .bind(format!("Reconstructed Scene {}", payload.scene_id))
        .bind(result_key)
        .bind(result_url)
        .bind(asset_size_bytes)
        .bind(triangle_count)
        .bind(sqlx::types::Json(metadata.bounding_box))
        .execute(&mut *tx)
        .await?;

        if scene_res.rows_affected() != 1 {
            return Err(ProcessorError::InvalidPayload(
                "scene conflict across mismatched location_id".to_string(),
            ));
        }

        let job_res = sqlx::query(
            r#"
            UPDATE jobs
            SET status = 'completed',
                scene_id = $2,
                result_object_key = $3,
                result_asset_url = $4,
                metadata = $5,
                error_message = NULL
            WHERE id = $1
              AND status = 'processing'
              AND location_id = $6
              AND (scene_id IS NULL OR scene_id = $2)
            "#,
        )
        .bind(payload.job_id)
        .bind(payload.scene_id)
        .bind(result_key)
        .bind(result_url)
        .bind(sqlx::types::Json(metadata))
        .bind(payload.location_id)
        .execute(&mut *tx)
        .await?;

        if job_res.rows_affected() != 1 {
            return Err(ProcessorError::InvalidPayload(
                "job row missing or no longer in processing state".to_string(),
            ));
        }

        tx.commit().await?;
        Ok(())
    }

    async fn mark_failed(&self, job_id: Uuid, sanitized_msg: &str) {
        if let Err(err) = sqlx::query(
            "UPDATE jobs SET status = 'failed', error_message = $2 WHERE id = $1 AND status = 'processing'",
        )
        .bind(job_id)
        .bind(sanitized_msg)
        .execute(&self.db)
        .await
        {
            tracing::error!(error = %err, %job_id, "failed to persist job failure status");
        }
    }
}

async fn read_bounded_response(
    resp: &mut reqwest::Response,
    max_bytes: usize,
) -> Result<Bytes, ProcessorError> {
    if let Some(len) = resp.content_length() {
        if len > max_bytes as u64 {
            return Err(ProcessorError::ResponseTooLarge { max_bytes });
        }
    }

    let mut buf = BytesMut::new();
    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|err| ProcessorError::Pipeline(format!("response stream error: {err}")))?
    {
        let next = buf
            .len()
            .checked_add(chunk.len())
            .ok_or(ProcessorError::ResponseTooLarge { max_bytes })?;
        if next > max_bytes {
            return Err(ProcessorError::ResponseTooLarge { max_bytes });
        }
        buf.extend_from_slice(&chunk);
    }
    Ok(buf.freeze())
}

pub fn validate_job_payload(payload: &ReconJobPayload) -> Result<(), ProcessorError> {
    validate_object_key(&payload.source_object_key)
        .map_err(|e| ProcessorError::InvalidPayload(e.to_string()))?;
    if !payload.source_object_key.starts_with("staging/") {
        return Err(ProcessorError::InvalidPayload(
            "source_object_key must be under 'staging/'".to_string(),
        ));
    }
    validate_object_key(&payload.output_prefix)
        .map_err(|e| ProcessorError::InvalidPayload(e.to_string()))?;
    if !payload.output_prefix.starts_with("public/") {
        return Err(ProcessorError::InvalidPayload(
            "output_prefix must be under 'public/'".to_string(),
        ));
    }
    Ok(())
}

pub fn sanitize_error(err: &ProcessorError) -> String {
    let raw = match err {
        ProcessorError::InvalidPayload(_)
        | ProcessorError::PipelineHttpStatus(_)
        | ProcessorError::ResponseTooLarge { .. }
        | ProcessorError::Asset(_) => err.to_string(),
        ProcessorError::Pipeline(_) => "AI pipeline request failed".to_string(),
        ProcessorError::Storage(_) => "object storage upload failed".to_string(),
        ProcessorError::Database(_) => "database persistence failed".to_string(),
    };

    let cleaned: String = raw
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.chars().count() <= MAX_ERROR_MSG_LEN {
        trimmed.to_string()
    } else {
        trimmed.chars().take(MAX_ERROR_MSG_LEN).collect()
    }
}

#[cfg(test)]
mod tests {
    use chrono::Utc;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    use super::*;

    #[test]
    fn validates_and_deserializes_payload_and_formats_public_url() {
        let valid = ReconJobPayload {
            job_id: Uuid::new_v4(),
            location_id: Uuid::new_v4(),
            scene_id: Uuid::new_v4(),
            source_object_key: "staging/jobs/1/source.bin".to_string(),
            output_prefix: "public/scenes/1".to_string(),
            requested_at: Utc::now(),
        };
        let json = serde_json::to_string(&valid).unwrap();
        let decoded: ReconJobPayload = serde_json::from_str(&json).unwrap();
        assert_eq!(decoded, valid);
        assert!(validate_job_payload(&decoded).is_ok());

        assert!(serde_json::from_str::<ReconJobPayload>(r#"{"job_id":"bad"}"#).is_err());

        let key = format!("public/scenes/{}.glb", valid.scene_id);
        let url = format_public_storage_url("cinema-assets", &key).unwrap();
        assert_eq!(
            url,
            format!(
                "/storage/cinema-assets/public/scenes/{}.glb",
                valid.scene_id
            )
        );

        let mut bad = valid.clone();
        bad.source_object_key = "public/wrong.bin".to_string();
        assert!(validate_job_payload(&bad).is_err());

        let mut traversal = valid;
        traversal.output_prefix = "public/../escape".to_string();
        assert!(validate_job_payload(&traversal).is_err());
    }

    #[test]
    fn sanitizes_internal_details_control_chars_and_truncates() {
        let pipeline_err =
            ProcessorError::Pipeline("error connecting to http://internal:8000\x1b[31m".into());
        assert_eq!(sanitize_error(&pipeline_err), "AI pipeline request failed");

        let storage_err = ProcessorError::Storage("secret-bucket access denied".into());
        assert_eq!(sanitize_error(&storage_err), "object storage upload failed");

        let long = "x".repeat(MAX_ERROR_MSG_LEN + 200);
        let domain_err = ProcessorError::InvalidPayload(format!("line1\nline2\0\x1b{long}"));
        let sanitized = sanitize_error(&domain_err);
        assert!(!sanitized.chars().any(char::is_control));
        assert_eq!(sanitized.chars().count(), MAX_ERROR_MSG_LEN);
    }

    #[tokio::test]
    async fn read_bounded_response_enforces_content_length_and_stream_cap() {
        async fn serve_once(raw_http: &'static [u8]) -> String {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            tokio::spawn(async move {
                if let Ok((mut sock, _)) = listener.accept().await {
                    let mut req_buf = [0u8; 512];
                    let _ = sock.read(&mut req_buf).await;
                    let _ = sock.write_all(raw_http).await;
                }
            });
            format!("http://{addr}/gen")
        }

        let client = reqwest::Client::new();

        // Valid response within cap
        let ok_url = serve_once(b"HTTP/1.1 200 OK\r\nContent-Length: 4\r\n\r\nglTF").await;
        let mut resp_ok = client.get(&ok_url).send().await.unwrap();
        let bytes = read_bounded_response(&mut resp_ok, 16).await.unwrap();
        assert_eq!(&bytes[..], b"glTF");

        // Oversized Content-Length
        let cl_url = serve_once(b"HTTP/1.1 200 OK\r\nContent-Length: 64\r\n\r\nglTF").await;
        let mut resp_cl = client.get(&cl_url).send().await.unwrap();
        assert!(matches!(
            read_bounded_response(&mut resp_cl, 16).await,
            Err(ProcessorError::ResponseTooLarge { max_bytes: 16 })
        ));

        // Chunked stream exceeding cap without Content-Length
        let chunk_url = serve_once(
            b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n14\r\n12345678901234567890\r\n0\r\n\r\n",
        )
        .await;
        let mut resp_chunk = client.get(&chunk_url).send().await.unwrap();
        assert!(matches!(
            read_bounded_response(&mut resp_chunk, 16).await,
            Err(ProcessorError::ResponseTooLarge { max_bytes: 16 })
        ));
    }
}
