use std::fmt;
use std::str::FromStr;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::dto::AssetMetadata;
use crate::ValidationError;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum JobStatus {
    Queued,
    Processing,
    Completed,
    Failed,
}

impl JobStatus {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Queued => "queued",
            Self::Processing => "processing",
            Self::Completed => "completed",
            Self::Failed => "failed",
        }
    }
}

impl fmt::Display for JobStatus {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for JobStatus {
    type Err = ValidationError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s {
            "queued" => Ok(Self::Queued),
            "processing" => Ok(Self::Processing),
            "completed" => Ok(Self::Completed),
            "failed" => Ok(Self::Failed),
            _ => Err(ValidationError::InvalidJobStatus("unknown job status")),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReconJobPayload {
    pub job_id: Uuid,
    pub location_id: Uuid,
    pub scene_id: Uuid,
    pub source_object_key: String,
    pub output_prefix: String,
    pub requested_at: DateTime<Utc>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct JobDto {
    pub id: Uuid,
    pub location_id: Uuid,
    pub scene_id: Option<Uuid>,
    pub status: JobStatus,
    pub source_object_key: String,
    pub result_object_key: Option<String>,
    pub result_asset_url: Option<String>,
    pub error_message: Option<String>,
    pub metadata: Option<AssetMetadata>,
    pub attempts: i32,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn job_status_serializes_and_deserializes_as_snake_case() {
        let cases = [
            (JobStatus::Queued, "\"queued\"", "queued"),
            (JobStatus::Processing, "\"processing\"", "processing"),
            (JobStatus::Completed, "\"completed\"", "completed"),
            (JobStatus::Failed, "\"failed\"", "failed"),
        ];
        for (variant, json_str, raw) in cases {
            assert_eq!(serde_json::to_string(&variant).unwrap(), json_str);
            assert_eq!(
                serde_json::from_str::<JobStatus>(json_str).unwrap(),
                variant
            );
            assert_eq!(JobStatus::from_str(raw).unwrap(), variant);
        }

        assert!(matches!(
            JobStatus::from_str("unknown"),
            Err(ValidationError::InvalidJobStatus(_))
        ));
    }

    #[test]
    fn recon_job_payload_and_job_dto_round_trip() {
        let now = Utc::now();
        let payload = ReconJobPayload {
            job_id: Uuid::new_v4(),
            location_id: Uuid::new_v4(),
            scene_id: Uuid::new_v4(),
            source_object_key: "staging/jobs/123/input.mp4".to_string(),
            output_prefix: "public/scenes/456".to_string(),
            requested_at: now,
        };
        let json = serde_json::to_string(&payload).unwrap();
        let decoded: ReconJobPayload = serde_json::from_str(&json).unwrap();
        assert_eq!(decoded, payload);

        let dto = JobDto {
            id: payload.job_id,
            location_id: payload.location_id,
            scene_id: Some(payload.scene_id),
            status: JobStatus::Completed,
            source_object_key: payload.source_object_key,
            result_object_key: Some("public/scenes/456.glb".to_string()),
            result_asset_url: Some("/storage/cinema-assets/public/scenes/456.glb".to_string()),
            error_message: None,
            metadata: Some(AssetMetadata {
                byte_size: 4096,
                triangle_count: 256,
                mesh_count: 1,
                node_count: 2,
                bounding_box: crate::dto::BoundingBox {
                    min: [-1.0, -1.0, -1.0],
                    max: [1.0, 1.0, 1.0],
                },
                glb_version: 2,
            }),
            attempts: 1,
            created_at: now,
            updated_at: now,
        };
        let dto_json = serde_json::to_string(&dto).unwrap();
        assert_eq!(serde_json::from_str::<JobDto>(&dto_json).unwrap(), dto);
    }
}
