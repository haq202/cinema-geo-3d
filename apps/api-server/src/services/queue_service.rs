use redis::aio::ConnectionManager;
use shared_models::{validate_object_key, ReconJobPayload};

use crate::error::AppError;
use crate::services::StorageService;

pub const RECON_QUEUE_KEY: &str = "cinema:jobs:recon";

#[derive(Clone)]
pub struct QueueService {
    conn: ConnectionManager,
    queue_key: &'static str,
}

impl QueueService {
    /// Connects to Redis (supporting authenticated `REDIS_URL`) with a non-blocking `ConnectionManager`.
    pub async fn connect(redis_url: &str) -> Result<Self, AppError> {
        let client = redis::Client::open(redis_url).map_err(|err| {
            AppError::Internal(format!("invalid redis client config: {:?}", err.kind()))
        })?;
        let conn = ConnectionManager::new(client)
            .await
            .map_err(|err| AppError::ServiceUnavailable(format!("redis connect failed: {err}")))?;
        Ok(Self {
            conn,
            queue_key: RECON_QUEUE_KEY,
        })
    }

    /// Validates job keys, serializes the payload to JSON, and pushes it onto the Redis list.
    pub async fn enqueue_recon_job(&self, payload: &ReconJobPayload) -> Result<(), AppError> {
        let serialized = Self::serialize_payload(payload)?;
        let mut conn = self.conn.clone();
        redis::cmd("LPUSH")
            .arg(self.queue_key)
            .arg(&serialized)
            .query_async::<()>(&mut conn)
            .await
            .map_err(|err| AppError::ServiceUnavailable(format!("redis LPUSH failed: {err}")))?;
        Ok(())
    }

    /// Verifies Redis liveness for readiness checks.
    pub async fn ping(&self) -> Result<(), AppError> {
        let mut conn = self.conn.clone();
        let pong: String = redis::cmd("PING")
            .query_async(&mut conn)
            .await
            .map_err(|err| AppError::ServiceUnavailable(format!("redis PING failed: {err}")))?;
        if pong != "PONG" {
            return Err(AppError::ServiceUnavailable(
                "unexpected redis PING response".to_string(),
            ));
        }
        Ok(())
    }

    pub fn serialize_payload(payload: &ReconJobPayload) -> Result<String, AppError> {
        StorageService::validate_staging_key(&payload.source_object_key)?;
        validate_object_key(&payload.output_prefix)?;
        if !payload.output_prefix.starts_with("public/") {
            return Err(AppError::UnprocessableEntity(
                "job output_prefix must be under 'public/'".to_string(),
            ));
        }

        serde_json::to_string(payload)
            .map_err(|err| AppError::Internal(format!("job serialization failed: {err}")))
    }
}

#[cfg(test)]
mod tests {
    use chrono::Utc;
    use uuid::Uuid;

    use super::*;

    #[test]
    fn serializes_valid_payload_and_rejects_unsafe_keys() {
        let payload = ReconJobPayload {
            job_id: Uuid::new_v4(),
            location_id: Uuid::new_v4(),
            scene_id: Uuid::new_v4(),
            source_object_key: "staging/jobs/1/input.mp4".to_string(),
            output_prefix: "public/scenes/1".to_string(),
            requested_at: Utc::now(),
        };
        let json = QueueService::serialize_payload(&payload).unwrap();
        let decoded: ReconJobPayload = serde_json::from_str(&json).unwrap();
        assert_eq!(decoded, payload);
        assert_eq!(RECON_QUEUE_KEY, "cinema:jobs:recon");

        let mut bad_source = payload.clone();
        bad_source.source_object_key = "public/not-staging.mp4".to_string();
        assert!(QueueService::serialize_payload(&bad_source).is_err());

        let mut bad_output = payload;
        bad_output.output_prefix = "public/../escape".to_string();
        assert!(QueueService::serialize_payload(&bad_output).is_err());
    }
}
