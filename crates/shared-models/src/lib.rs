pub mod dto;
pub mod job;

pub use dto::*;
pub use job::*;

use thiserror::Error;

/// Maximum allowed length for URL-safe location slugs.
pub const MAX_SLUG_LEN: usize = 64;

/// Maximum allowed byte length for S3/MinIO object keys.
pub const MAX_OBJECT_KEY_LEN: usize = 512;

#[derive(Debug, Error, Clone, PartialEq, Eq)]
pub enum ValidationError {
    #[error("invalid slug: {0}")]
    InvalidSlug(&'static str),
    #[error("invalid bucket name: {0}")]
    InvalidBucket(&'static str),
    #[error("invalid object key: {0}")]
    InvalidObjectKey(&'static str),
    #[error("invalid job status: {0}")]
    InvalidJobStatus(&'static str),
    #[error("invalid storage URL: {0}")]
    InvalidStorageUrl(&'static str),
}

/// Validates a lowercase URL-safe slug (`^[a-z0-9]+(?:-[a-z0-9]+)*$`, length 1..=64).
pub fn validate_slug(slug: &str) -> Result<(), ValidationError> {
    if slug.is_empty() {
        return Err(ValidationError::InvalidSlug("must not be empty"));
    }
    if slug.len() > MAX_SLUG_LEN {
        return Err(ValidationError::InvalidSlug("exceeds maximum length of 64"));
    }
    if slug.starts_with('-') || slug.ends_with('-') {
        return Err(ValidationError::InvalidSlug(
            "must not start or end with '-'",
        ));
    }

    let mut prev_dash = false;
    for byte in slug.bytes() {
        match byte {
            b'a'..=b'z' | b'0'..=b'9' => prev_dash = false,
            b'-' => {
                if prev_dash {
                    return Err(ValidationError::InvalidSlug(
                        "must not contain consecutive '--'",
                    ));
                }
                prev_dash = true;
            }
            _ => {
                return Err(ValidationError::InvalidSlug(
                    "must contain only lowercase ASCII letters, digits, and '-'",
                ));
            }
        }
    }
    Ok(())
}

/// Validates an S3/MinIO object key against traversal, null bytes, and unsafe characters.
pub fn validate_object_key(key: &str) -> Result<(), ValidationError> {
    if key.is_empty() {
        return Err(ValidationError::InvalidObjectKey("must not be empty"));
    }
    if key.len() > MAX_OBJECT_KEY_LEN {
        return Err(ValidationError::InvalidObjectKey("exceeds maximum length"));
    }
    if key.starts_with('/') || key.contains('\\') || key.contains('\0') {
        return Err(ValidationError::InvalidObjectKey(
            "contains forbidden path characters",
        ));
    }
    for segment in key.split('/') {
        if segment.is_empty() || segment == "." || segment == ".." {
            return Err(ValidationError::InvalidObjectKey(
                "contains invalid path segment",
            ));
        }
    }
    if !key
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'/' | b'.' | b'_' | b'-'))
    {
        return Err(ValidationError::InvalidObjectKey(
            "contains unsupported characters",
        ));
    }
    Ok(())
}

/// Formats a relative `/storage/<bucket>/public/...` URL for Nginx gateway routing.
pub fn format_public_storage_url(
    bucket: &str,
    object_key: &str,
) -> Result<String, ValidationError> {
    validate_bucket_name(bucket)?;
    validate_object_key(object_key)?;
    if !object_key.starts_with("public/") {
        return Err(ValidationError::InvalidObjectKey(
            "public storage URLs require keys under 'public/'",
        ));
    }

    Ok(format!("/storage/{bucket}/{object_key}"))
}

/// Validates a relative `/storage/<bucket>/public/...` URL (rejecting schemes, '//', query/fragment, and traversal).
pub fn validate_public_storage_url(url: &str) -> Result<(), ValidationError> {
    let rest = url
        .strip_prefix("/storage/")
        .ok_or(ValidationError::InvalidStorageUrl(
            "must start with '/storage/'",
        ))?;
    if rest.starts_with('/') || rest.contains('?') || rest.contains('#') {
        return Err(ValidationError::InvalidStorageUrl(
            "must not contain '//', query, or fragment",
        ));
    }
    let (bucket, object_key) = rest
        .split_once('/')
        .ok_or(ValidationError::InvalidStorageUrl(
            "must include bucket and object key",
        ))?;
    validate_bucket_name(bucket)?;
    validate_object_key(object_key)?;
    if !object_key.starts_with("public/") {
        return Err(ValidationError::InvalidStorageUrl(
            "must reference an object under 'public/'",
        ));
    }
    Ok(())
}

fn validate_bucket_name(bucket: &str) -> Result<(), ValidationError> {
    if !(3..=63).contains(&bucket.len()) {
        return Err(ValidationError::InvalidBucket("must be 3..=63 characters"));
    }
    if bucket.starts_with('-') || bucket.ends_with('-') {
        return Err(ValidationError::InvalidBucket(
            "must not start or end with '-'",
        ));
    }
    if !bucket
        .bytes()
        .all(|b| matches!(b, b'a'..=b'z' | b'0'..=b'9' | b'-'))
    {
        return Err(ValidationError::InvalidBucket(
            "must contain only lowercase ASCII letters, digits, and '-'",
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slug_validation_accepts_valid_and_rejects_invalid() {
        assert!(validate_slug("shibuya-crossing-01").is_ok());
        assert!(validate_slug("a").is_ok());
        assert!(validate_slug(&"a".repeat(MAX_SLUG_LEN)).is_ok());

        assert!(validate_slug("").is_err());
        assert!(validate_slug("-leading").is_err());
        assert!(validate_slug("trailing-").is_err());
        assert!(validate_slug("double--dash").is_err());
        assert!(validate_slug("UpperCase").is_err());
        assert!(validate_slug("bad/slash").is_err());
        assert!(validate_slug(&"a".repeat(MAX_SLUG_LEN + 1)).is_err());
    }

    #[test]
    fn object_key_and_public_url_reject_traversal_and_non_public_paths() {
        assert_eq!(
            format_public_storage_url("cinema-assets", "public/scenes/abc.glb").unwrap(),
            "/storage/cinema-assets/public/scenes/abc.glb"
        );
        assert!(
            validate_public_storage_url("/storage/cinema-assets/public/scenes/abc.glb").is_ok()
        );

        let max_key = format!("public/{}", "a".repeat(MAX_OBJECT_KEY_LEN - 7));
        assert_eq!(max_key.len(), MAX_OBJECT_KEY_LEN);
        assert!(validate_object_key(&max_key).is_ok());
        assert!(validate_object_key(&format!("{max_key}a")).is_err());

        assert!(format_public_storage_url("ab", "public/scenes/abc.glb").is_err());
        assert!(format_public_storage_url("cinema-assets", "staging/raw.glb").is_err());
        assert!(format_public_storage_url("cinema-assets", "public/").is_err());
        assert!(format_public_storage_url("cinema-assets", "public/.").is_err());
        assert!(format_public_storage_url("cinema-assets", "public/../secret.glb").is_err());
        assert!(format_public_storage_url("cinema-assets", "public/%2e%2e/secret.glb").is_err());
        assert!(format_public_storage_url("cinema-assets", "public\\raw.glb").is_err());
        assert!(format_public_storage_url("cinema-assets", "public/raw\0.glb").is_err());
        assert!(format_public_storage_url("cinema-assets", "public/raw.glb?x=1").is_err());
        assert!(format_public_storage_url("cinema-assets", "public/raw.glb#frag").is_err());
        assert!(format_public_storage_url("cinema-assets", "/public/scenes/abc.glb").is_err());
        assert!(format_public_storage_url("cinema-assets", "public/scenes//abc.glb").is_err());
        assert!(format_public_storage_url("BadBucket", "public/scenes/abc.glb").is_err());

        assert!(validate_public_storage_url("https://evil.com/storage/a/public/x.glb").is_err());
        assert!(validate_public_storage_url("javascript:alert(1)").is_err());
        assert!(
            validate_public_storage_url("//evil.com/storage/cinema-assets/public/x.glb").is_err()
        );
        assert!(validate_public_storage_url("/storage//cinema-assets/public/x.glb").is_err());
        assert!(validate_public_storage_url("/storage/cinema-assets/staging/x.glb").is_err());
        assert!(validate_public_storage_url("/storage/cinema-assets/public/x.glb?a=1").is_err());
        assert!(validate_public_storage_url("/storage/cinema-assets/public/x.glb#frag").is_err());
    }
}
