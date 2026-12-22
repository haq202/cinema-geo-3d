use std::fmt;
use std::net::{IpAddr, Ipv6Addr};
use std::time::Duration;

use reqwest::Url;
use thiserror::Error;

pub const DEFAULT_QUEUE_KEY: &str = "cinema:jobs:recon";
pub const DEFAULT_POLL_TIMEOUT_SECS: u64 = 5;
pub const MAX_POLL_TIMEOUT_SECS: u64 = 30;
pub const DEFAULT_AI_PIPELINE_TIMEOUT_SECS: u64 = 120;
pub const MAX_AI_PIPELINE_TIMEOUT_SECS: u64 = 600;
pub const DEFAULT_MAX_UPLOAD_BYTES: usize = 100 * 1024 * 1024;
pub const MAX_ALLOWED_UPLOAD_BYTES_CAP: usize = 512 * 1024 * 1024;

#[derive(Debug, Error, PartialEq, Eq)]
pub enum WorkerConfigError {
    #[error("missing required environment variable: {0}")]
    MissingVar(&'static str),
    #[error("invalid environment variable {key}: {detail}")]
    InvalidVar { key: &'static str, detail: String },
}

#[derive(Clone)]
pub struct WorkerConfig {
    pub database_url: String,
    pub redis_url: String,
    pub s3_endpoint: String,
    pub s3_bucket: String,
    pub s3_region: String,
    pub s3_access_key_id: String,
    pub s3_secret_access_key: String,
    pub s3_force_path_style: bool,
    pub ai_pipeline_url: String,
    pub max_upload_bytes: usize,
    pub worker_queue_key: String,
    pub worker_poll_timeout_secs: u64,
    pub ai_pipeline_timeout: Duration,
    pub rust_log: String,
}

impl fmt::Debug for WorkerConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("WorkerConfig")
            .field("database_url", &"[REDACTED]")
            .field("redis_url", &"[REDACTED]")
            .field("s3_endpoint", &self.s3_endpoint)
            .field("s3_bucket", &self.s3_bucket)
            .field("s3_region", &self.s3_region)
            .field("s3_access_key_id", &"[REDACTED]")
            .field("s3_secret_access_key", &"[REDACTED]")
            .field("s3_force_path_style", &self.s3_force_path_style)
            .field("ai_pipeline_url", &self.ai_pipeline_url)
            .field("max_upload_bytes", &self.max_upload_bytes)
            .field("worker_queue_key", &self.worker_queue_key)
            .field("worker_poll_timeout_secs", &self.worker_poll_timeout_secs)
            .field("ai_pipeline_timeout", &self.ai_pipeline_timeout)
            .field("rust_log", &self.rust_log)
            .finish()
    }
}

impl WorkerConfig {
    pub fn from_env() -> Result<Self, WorkerConfigError> {
        Self::from_lookup(|k| std::env::var(k).ok())
    }

    pub fn from_lookup<F>(lookup: F) -> Result<Self, WorkerConfigError>
    where
        F: Fn(&str) -> Option<String>,
    {
        let database_url = require_secret(&lookup, "DATABASE_URL")?;
        validate_url(
            &database_url,
            &["postgres://", "postgresql://"],
            "DATABASE_URL",
            true,
        )?;

        let redis_url = require_secret(&lookup, "REDIS_URL")?;
        validate_url(&redis_url, &["redis://", "rediss://"], "REDIS_URL", true)?;

        let s3_endpoint = require_non_empty(&lookup, "S3_ENDPOINT")?;
        validate_url(&s3_endpoint, &["http://", "https://"], "S3_ENDPOINT", false)?;

        let s3_bucket = require_non_empty(&lookup, "S3_BUCKET")?;
        shared_models::format_public_storage_url(&s3_bucket, "public/probe.glb").map_err(|e| {
            WorkerConfigError::InvalidVar {
                key: "S3_BUCKET",
                detail: e.to_string(),
            }
        })?;

        let s3_region = require_non_empty(&lookup, "S3_REGION")?;
        let s3_access_key_id = require_secret(&lookup, "S3_ACCESS_KEY_ID")?;
        let s3_secret_access_key = require_secret(&lookup, "S3_SECRET_ACCESS_KEY")?;

        let s3_force_path_style = match optional_non_empty(&lookup, "S3_FORCE_PATH_STYLE") {
            Some(v) => v
                .parse::<bool>()
                .map_err(|_| WorkerConfigError::InvalidVar {
                    key: "S3_FORCE_PATH_STYLE",
                    detail: "must be true or false".to_string(),
                })?,
            None => true,
        };

        let ai_pipeline_url = require_non_empty(&lookup, "AI_PIPELINE_URL")?
            .trim_end_matches('/')
            .to_string();
        validate_url(
            &ai_pipeline_url,
            &["http://", "https://"],
            "AI_PIPELINE_URL",
            false,
        )?;

        let max_upload_bytes = match optional_non_empty(&lookup, "MAX_UPLOAD_BYTES") {
            Some(v) => {
                let bytes = v
                    .parse::<usize>()
                    .map_err(|_| WorkerConfigError::InvalidVar {
                        key: "MAX_UPLOAD_BYTES",
                        detail: "must be a positive integer".to_string(),
                    })?;
                if bytes == 0 || bytes > MAX_ALLOWED_UPLOAD_BYTES_CAP {
                    return Err(WorkerConfigError::InvalidVar {
                        key: "MAX_UPLOAD_BYTES",
                        detail: format!("must be in 1..={MAX_ALLOWED_UPLOAD_BYTES_CAP}"),
                    });
                }
                bytes
            }
            None => DEFAULT_MAX_UPLOAD_BYTES,
        };

        let worker_queue_key = optional_non_empty(&lookup, "WORKER_QUEUE_KEY")
            .unwrap_or_else(|| DEFAULT_QUEUE_KEY.to_string());

        let worker_poll_timeout_secs = match optional_non_empty(&lookup, "WORKER_POLL_TIMEOUT_SECS")
        {
            Some(v) => {
                let secs = v
                    .parse::<u64>()
                    .map_err(|_| WorkerConfigError::InvalidVar {
                        key: "WORKER_POLL_TIMEOUT_SECS",
                        detail: "must be a positive integer".to_string(),
                    })?;
                if !(1..=MAX_POLL_TIMEOUT_SECS).contains(&secs) {
                    return Err(WorkerConfigError::InvalidVar {
                        key: "WORKER_POLL_TIMEOUT_SECS",
                        detail: format!("must be in 1..={MAX_POLL_TIMEOUT_SECS}"),
                    });
                }
                secs
            }
            None => DEFAULT_POLL_TIMEOUT_SECS,
        };

        let ai_pipeline_timeout_secs = match optional_non_empty(&lookup, "AI_PIPELINE_TIMEOUT_SECS")
        {
            Some(v) => {
                let secs = v
                    .parse::<u64>()
                    .map_err(|_| WorkerConfigError::InvalidVar {
                        key: "AI_PIPELINE_TIMEOUT_SECS",
                        detail: "must be a positive integer".to_string(),
                    })?;
                if !(5..=MAX_AI_PIPELINE_TIMEOUT_SECS).contains(&secs) {
                    return Err(WorkerConfigError::InvalidVar {
                        key: "AI_PIPELINE_TIMEOUT_SECS",
                        detail: format!("must be in 5..={MAX_AI_PIPELINE_TIMEOUT_SECS}"),
                    });
                }
                secs
            }
            None => DEFAULT_AI_PIPELINE_TIMEOUT_SECS,
        };

        let rust_log =
            optional_non_empty(&lookup, "RUST_LOG").unwrap_or_else(|| "info".to_string());

        Ok(Self {
            database_url,
            redis_url,
            s3_endpoint,
            s3_bucket,
            s3_region,
            s3_access_key_id,
            s3_secret_access_key,
            s3_force_path_style,
            ai_pipeline_url,
            max_upload_bytes,
            worker_queue_key,
            worker_poll_timeout_secs,
            ai_pipeline_timeout: Duration::from_secs(ai_pipeline_timeout_secs),
            rust_log,
        })
    }
}

fn validate_url(
    url: &str,
    schemes: &[&str],
    key: &'static str,
    allow_userinfo: bool,
) -> Result<(), WorkerConfigError> {
    if url.contains('\\') || url.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(WorkerConfigError::InvalidVar {
            key,
            detail: "must not contain whitespace, control characters, or backslashes".to_string(),
        });
    }
    let parsed = Url::parse(url).map_err(|_| WorkerConfigError::InvalidVar {
        key,
        detail: "must be a valid URL".to_string(),
    })?;
    if !schemes
        .iter()
        .any(|s| s.trim_end_matches("://") == parsed.scheme())
    {
        return Err(WorkerConfigError::InvalidVar {
            key,
            detail: format!("must use one of schemes: {}", schemes.join(", ")),
        });
    }
    if !allow_userinfo
        && (!parsed.username().is_empty()
            || parsed.password().is_some()
            || parsed.query().is_some()
            || parsed.fragment().is_some())
    {
        return Err(WorkerConfigError::InvalidVar {
            key,
            detail: "must not contain userinfo, query, or fragment".to_string(),
        });
    }

    let host_raw = parsed
        .host_str()
        .ok_or_else(|| WorkerConfigError::InvalidVar {
            key,
            detail: "must include a non-empty host".to_string(),
        })?;
    let host_unbracketed = host_raw.trim_start_matches('[').trim_end_matches(']');
    if let Ok(ip) = host_unbracketed.parse::<IpAddr>() {
        match ip {
            IpAddr::V4(v4) if v4.is_link_local() => {
                return Err(WorkerConfigError::InvalidVar {
                    key,
                    detail: "link-local/metadata IPv4 host is not allowed".to_string(),
                });
            }
            IpAddr::V6(v6) => {
                let ec2_meta_v6 = Ipv6Addr::new(0xfd00, 0x0ec2, 0, 0, 0, 0, 0, 0x0254);
                let mapped_link_local = v6.to_ipv4_mapped().is_some_and(|v4| v4.is_link_local());
                if v6.is_unicast_link_local() || v6 == ec2_meta_v6 || mapped_link_local {
                    return Err(WorkerConfigError::InvalidVar {
                        key,
                        detail: "link-local/metadata IPv6 host is not allowed".to_string(),
                    });
                }
            }
            _ => {}
        }
    } else {
        let trimmed = host_raw.trim_end_matches('.');
        if trimmed.is_empty() {
            return Err(WorkerConfigError::InvalidVar {
                key,
                detail: "must include a non-empty host".to_string(),
            });
        }
        if trimmed.eq_ignore_ascii_case("metadata.google.internal") {
            return Err(WorkerConfigError::InvalidVar {
                key,
                detail: "cloud metadata host is not allowed".to_string(),
            });
        }
    }

    Ok(())
}

fn require_secret<F>(lookup: &F, key: &'static str) -> Result<String, WorkerConfigError>
where
    F: Fn(&str) -> Option<String>,
{
    match lookup(key) {
        Some(v) if !v.trim().is_empty() => Ok(v),
        _ => Err(WorkerConfigError::MissingVar(key)),
    }
}

fn require_non_empty<F>(lookup: &F, key: &'static str) -> Result<String, WorkerConfigError>
where
    F: Fn(&str) -> Option<String>,
{
    optional_non_empty(lookup, key).ok_or(WorkerConfigError::MissingVar(key))
}

fn optional_non_empty<F>(lookup: &F, key: &str) -> Option<String>
where
    F: Fn(&str) -> Option<String>,
{
    lookup(key).and_then(|v| {
        let trimmed = v.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        }
    })
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::*;

    fn valid_env() -> HashMap<&'static str, &'static str> {
        HashMap::from([
            ("DATABASE_URL", "postgres://u:p@postgres:5432/cinema"),
            ("REDIS_URL", "redis://:p@redis:6379/0"),
            ("S3_ENDPOINT", "http://minio:9000"),
            ("S3_BUCKET", "cinema-assets"),
            ("S3_REGION", "us-east-1"),
            ("S3_ACCESS_KEY_ID", "app-key"),
            ("S3_SECRET_ACCESS_KEY", "app-secret"),
            ("AI_PIPELINE_URL", "http://pipeline-ai:8000/"),
            ("MAX_UPLOAD_BYTES", "104857600"),
        ])
    }

    #[test]
    fn parses_valid_config_and_redacts_secrets() {
        let env = valid_env();
        let cfg = WorkerConfig::from_lookup(|k| env.get(k).map(|v| (*v).to_string())).unwrap();
        assert_eq!(cfg.ai_pipeline_url, "http://pipeline-ai:8000");
        assert_eq!(cfg.worker_queue_key, DEFAULT_QUEUE_KEY);
        assert_eq!(cfg.worker_poll_timeout_secs, DEFAULT_POLL_TIMEOUT_SECS);

        let dbg = format!("{cfg:?}");
        assert!(!dbg.contains("app-secret"));
        assert!(!dbg.contains(":p@"));
    }

    #[test]
    fn rejects_ssrf_schemes_userinfo_and_missing_secrets() {
        for (key, bad_url) in [
            ("AI_PIPELINE_URL", "file:///etc/passwd"),
            ("AI_PIPELINE_URL", "ftp://pipeline-ai:8000"),
            ("AI_PIPELINE_URL", "http://user:pass@pipeline-ai:8000"),
            ("AI_PIPELINE_URL", "http://pipeline-ai:8000?redirect=evil"),
            ("AI_PIPELINE_URL", "http://pipeline-ai:8000#frag"),
            ("AI_PIPELINE_URL", "http://169.254.169.254/latest"),
            ("AI_PIPELINE_URL", "http://169.254.169.254./latest"),
            ("AI_PIPELINE_URL", "http://169.254.170.2/v2/credentials"),
            ("AI_PIPELINE_URL", "http://2852039166/latest"),
            ("AI_PIPELINE_URL", "http://0xa9fea9fe/latest"),
            ("AI_PIPELINE_URL", "http://[::ffff:169.254.169.254]/latest"),
            ("AI_PIPELINE_URL", "http://[fd00:ec2::254]/latest"),
            ("AI_PIPELINE_URL", "http://metadata.google.internal./"),
            ("AI_PIPELINE_URL", "http://pipeline-ai:8000\\bad"),
            ("S3_ENDPOINT", "http://169.254.169.254:9000"),
            ("S3_ENDPOINT", "ftp://minio:9000"),
        ] {
            let mut env = valid_env();
            env.insert(key, bad_url);
            assert!(matches!(
                WorkerConfig::from_lookup(|k| env.get(k).map(|v| (*v).to_string())),
                Err(WorkerConfigError::InvalidVar { key: err_k, .. }) if err_k == key
            ));
        }

        for (key, bad_num) in [
            ("MAX_UPLOAD_BYTES", "0"),
            ("WORKER_POLL_TIMEOUT_SECS", "0"),
            ("WORKER_POLL_TIMEOUT_SECS", "31"),
            ("AI_PIPELINE_TIMEOUT_SECS", "4"),
            ("AI_PIPELINE_TIMEOUT_SECS", "601"),
        ] {
            let mut env = valid_env();
            env.insert(key, bad_num);
            assert!(matches!(
                WorkerConfig::from_lookup(|k| env.get(k).map(|v| (*v).to_string())),
                Err(WorkerConfigError::InvalidVar { key: err_k, .. }) if err_k == key
            ));
        }

        let mut missing = valid_env();
        missing.remove("S3_SECRET_ACCESS_KEY");
        assert_eq!(
            WorkerConfig::from_lookup(|k| missing.get(k).map(|v| (*v).to_string())).unwrap_err(),
            WorkerConfigError::MissingVar("S3_SECRET_ACCESS_KEY")
        );
    }
}
