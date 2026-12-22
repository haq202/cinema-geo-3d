use std::time::Duration;

use aws_sdk_s3::config::timeout::TimeoutConfig;
use aws_sdk_s3::config::{Credentials, Region};
use aws_sdk_s3::primitives::ByteStream;
use aws_sdk_s3::Client;
use bytes::Bytes;
use shared_models::{format_public_storage_url, validate_object_key};

use crate::config::AppConfig;
use crate::error::AppError;

const ALLOWED_PUBLIC_CONTENT_TYPES: &[&str] = &[
    "model/gltf-binary",
    "image/ktx2",
    "image/png",
    "image/jpeg",
    "image/webp",
];

#[derive(Debug, Clone)]
pub struct StorageService {
    client: Client,
    bucket: String,
    max_upload_bytes: usize,
}

impl StorageService {
    /// Builds an S3/MinIO client from explicit `AppConfig` credentials, endpoint, and timeouts.
    pub fn from_config(config: &AppConfig) -> Self {
        let creds = Credentials::new(
            config.s3_access_key_id.clone(),
            config.s3_secret_access_key.clone(),
            None,
            None,
            "cinema-geo-3d-env",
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

        Self {
            client: Client::from_conf(s3_conf),
            bucket: config.s3_bucket.clone(),
            max_upload_bytes: config.max_upload_bytes,
        }
    }

    pub fn bucket(&self) -> &str {
        &self.bucket
    }

    /// Validates and formats a public object key (`public/...`) and its relative Nginx URL.
    pub fn public_asset_url(&self, object_key: &str) -> Result<String, AppError> {
        Ok(format_public_storage_url(&self.bucket, object_key)?)
    }

    /// Validates a private staging key (`staging/...`).
    pub fn validate_staging_key(object_key: &str) -> Result<(), AppError> {
        validate_object_key(object_key)?;
        if !object_key.starts_with("staging/") {
            return Err(AppError::UnprocessableEntity(
                "staging object key must be under 'staging/'".to_string(),
            ));
        }
        Ok(())
    }

    /// Validates that a public asset MIME type is in the non-active asset allowlist.
    pub fn validate_public_content_type(content_type: &str) -> Result<(), AppError> {
        if ALLOWED_PUBLIC_CONTENT_TYPES.contains(&content_type) {
            Ok(())
        } else {
            Err(AppError::UnprocessableEntity(
                "unsupported content type for public 3D asset".to_string(),
            ))
        }
    }

    /// Uploads a validated public asset under `public/...` and returns its relative URL.
    pub async fn put_public_object(
        &self,
        object_key: &str,
        content_type: &str,
        body: Bytes,
    ) -> Result<String, AppError> {
        Self::validate_public_content_type(content_type)?;
        if object_key.to_ascii_lowercase().ends_with(".glb") || content_type == "model/gltf-binary"
        {
            Self::validate_glb_magic(&body)?;
        }
        let relative_url = self.public_asset_url(object_key)?;
        self.put_raw(object_key, content_type, body).await?;
        Ok(relative_url)
    }

    /// Defense-in-depth check ensuring `.glb` uploads begin with the GLB v2 magic header.
    pub fn validate_glb_magic(bytes: &[u8]) -> Result<(), AppError> {
        if bytes.len() < 12 || &bytes[0..4] != b"glTF" {
            return Err(AppError::UnprocessableEntity(
                "invalid GLB magic bytes".to_string(),
            ));
        }
        let version = u32::from_le_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]);
        if version != 2 {
            return Err(AppError::UnprocessableEntity(
                "unsupported GLB version; expected version 2".to_string(),
            ));
        }
        Ok(())
    }

    /// Uploads a raw source asset under private `staging/...`.
    pub async fn put_staging_object(
        &self,
        object_key: &str,
        content_type: &str,
        body: Bytes,
    ) -> Result<(), AppError> {
        Self::validate_staging_key(object_key)?;
        self.put_raw(object_key, content_type, body).await
    }

    /// Deletes an object by validated key (used for transactional rollback on DB failure).
    pub async fn delete_object(&self, object_key: &str) -> Result<(), AppError> {
        validate_object_key(object_key)?;
        self.client
            .delete_object()
            .bucket(&self.bucket)
            .key(object_key)
            .send()
            .await
            .map_err(|err| AppError::ServiceUnavailable(format!("s3 delete failed: {err}")))?;
        Ok(())
    }

    /// Checks bucket reachability for readiness probes with a bounded 5s timeout.
    pub async fn head_bucket(&self) -> Result<(), AppError> {
        let req = self.client.head_bucket().bucket(&self.bucket).send();
        tokio::time::timeout(Duration::from_secs(5), req)
            .await
            .map_err(|_| AppError::ServiceUnavailable("s3 head_bucket timed out".to_string()))?
            .map_err(|err| AppError::ServiceUnavailable(format!("s3 head_bucket failed: {err}")))?;
        Ok(())
    }

    fn check_upload_size(&self, size: usize) -> Result<(), AppError> {
        if size == 0 {
            return Err(AppError::UnprocessableEntity(
                "uploaded object must not be empty".to_string(),
            ));
        }
        if size > self.max_upload_bytes {
            return Err(AppError::PayloadTooLarge(format!(
                "object size ({size} bytes) exceeds max upload limit ({} bytes)",
                self.max_upload_bytes
            )));
        }
        Ok(())
    }

    async fn put_raw(
        &self,
        object_key: &str,
        content_type: &str,
        body: Bytes,
    ) -> Result<(), AppError> {
        self.check_upload_size(body.len())?;
        self.client
            .put_object()
            .bucket(&self.bucket)
            .key(object_key)
            .content_type(content_type)
            .body(ByteStream::from(body))
            .send()
            .await
            .map_err(|err| AppError::ServiceUnavailable(format!("s3 put_object failed: {err}")))?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use std::net::IpAddr;

    use super::*;

    fn test_config() -> AppConfig {
        AppConfig {
            database_url: "postgres://u:p@postgres:5432/db".to_string(),
            redis_url: "redis://:p@redis:6379/0".to_string(),
            s3_endpoint: "http://minio:9000".to_string(),
            s3_bucket: "cinema-assets".to_string(),
            s3_region: "us-east-1".to_string(),
            s3_access_key_id: "key".to_string(),
            s3_secret_access_key: "secret".to_string(),
            s3_force_path_style: true,
            api_host: IpAddr::from([127, 0, 0, 1]),
            api_port: 8080,
            max_upload_bytes: 1024 * 1024,
            rust_log: "info".to_string(),
        }
    }

    #[test]
    fn public_and_staging_keys_reject_traversal_and_cross_prefix_writes() {
        let storage = StorageService::from_config(&test_config());

        assert_eq!(
            storage.public_asset_url("public/scenes/s1.glb").unwrap(),
            "/storage/cinema-assets/public/scenes/s1.glb"
        );
        assert!(storage.public_asset_url("staging/raw.glb").is_err());
        assert!(storage.public_asset_url("public/../secret.glb").is_err());
        assert!(storage.public_asset_url("/public/scenes/s1.glb").is_err());
        assert!(storage.public_asset_url("public/bad\0.glb").is_err());

        assert!(StorageService::validate_staging_key("staging/jobs/1/in.mp4").is_ok());
        assert!(StorageService::validate_staging_key("public/scenes/s1.glb").is_err());
        assert!(StorageService::validate_staging_key("staging/../etc/passwd").is_err());
    }

    #[test]
    fn enforces_content_type_allowlist_and_upload_size_cap() {
        let storage = StorageService::from_config(&test_config());
        assert!(StorageService::validate_public_content_type("model/gltf-binary").is_ok());
        assert!(StorageService::validate_public_content_type("image/ktx2").is_ok());
        assert!(StorageService::validate_public_content_type("application/octet-stream").is_err());
        assert!(StorageService::validate_public_content_type("text/html").is_err());
        assert!(StorageService::validate_public_content_type("image/svg+xml").is_err());

        assert!(StorageService::validate_glb_magic(&[
            b'g', b'l', b'T', b'F', 2, 0, 0, 0, 12, 0, 0, 0
        ])
        .is_ok());
        assert!(StorageService::validate_glb_magic(b"NOTGLB123456").is_err());

        assert!(matches!(
            storage.check_upload_size(0),
            Err(AppError::UnprocessableEntity(_))
        ));
        assert!(storage.check_upload_size(1024 * 1024).is_ok());
        assert!(matches!(
            storage.check_upload_size(1024 * 1024 + 1),
            Err(AppError::PayloadTooLarge(_))
        ));
    }
}
