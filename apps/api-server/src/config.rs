use std::fmt;
use std::net::IpAddr;

use thiserror::Error;

/// Hard upper cap (512 MiB) to prevent unbounded memory allocation via misconfigured env.
pub const MAX_ALLOWED_UPLOAD_BYTES_CAP: usize = 512 * 1024 * 1024;
pub const DEFAULT_MAX_UPLOAD_BYTES: usize = 100 * 1024 * 1024;

#[derive(Debug, Error, PartialEq, Eq)]
pub enum ConfigError {
    #[error("missing required environment variable: {0}")]
    MissingVar(&'static str),
    #[error("invalid environment variable {key}: {detail}")]
    InvalidVar { key: &'static str, detail: String },
}

#[derive(Clone)]
pub struct AppConfig {
    pub database_url: String,
    pub redis_url: String,
    pub s3_endpoint: String,
    pub s3_bucket: String,
    pub s3_region: String,
    pub s3_access_key_id: String,
    pub s3_secret_access_key: String,
    pub s3_force_path_style: bool,
    pub api_host: IpAddr,
    pub api_port: u16,
    pub max_upload_bytes: usize,
    pub rust_log: String,
}

impl fmt::Debug for AppConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("AppConfig")
            .field("database_url", &"[REDACTED]")
            .field("redis_url", &"[REDACTED]")
            .field("s3_endpoint", &self.s3_endpoint)
            .field("s3_bucket", &self.s3_bucket)
            .field("s3_region", &self.s3_region)
            .field("s3_access_key_id", &"[REDACTED]")
            .field("s3_secret_access_key", &"[REDACTED]")
            .field("s3_force_path_style", &self.s3_force_path_style)
            .field("api_host", &self.api_host)
            .field("api_port", &self.api_port)
            .field("max_upload_bytes", &self.max_upload_bytes)
            .field("rust_log", &self.rust_log)
            .finish()
    }
}

impl AppConfig {
    /// Loads and validates runtime configuration from process environment variables.
    pub fn from_env() -> Result<Self, ConfigError> {
        Self::from_lookup(|key| std::env::var(key).ok())
    }

    /// Loads configuration from an arbitrary lookup closure (used in unit tests).
    pub fn from_lookup<F>(lookup: F) -> Result<Self, ConfigError>
    where
        F: Fn(&str) -> Option<String>,
    {
        let database_url = require_secret(&lookup, "DATABASE_URL")?;
        validate_url_with_host(
            &database_url,
            &["postgres://", "postgresql://"],
            "DATABASE_URL",
            true,
        )?;

        let redis_url = require_secret(&lookup, "REDIS_URL")?;
        validate_url_with_host(&redis_url, &["redis://", "rediss://"], "REDIS_URL", true)?;

        let s3_endpoint = require_non_empty(&lookup, "S3_ENDPOINT")?;
        validate_url_with_host(&s3_endpoint, &["http://", "https://"], "S3_ENDPOINT", false)?;

        let s3_bucket = require_non_empty(&lookup, "S3_BUCKET")?;
        shared_models::format_public_storage_url(&s3_bucket, "public/probe.glb").map_err(|e| {
            ConfigError::InvalidVar {
                key: "S3_BUCKET",
                detail: e.to_string(),
            }
        })?;

        let s3_region = require_non_empty(&lookup, "S3_REGION")?;
        let s3_access_key_id = require_secret(&lookup, "S3_ACCESS_KEY_ID")?;
        let s3_secret_access_key = require_secret(&lookup, "S3_SECRET_ACCESS_KEY")?;

        let s3_force_path_style = match optional_non_empty(&lookup, "S3_FORCE_PATH_STYLE") {
            Some(v) => v.parse::<bool>().map_err(|_| ConfigError::InvalidVar {
                key: "S3_FORCE_PATH_STYLE",
                detail: "must be true or false".to_string(),
            })?,
            None => true,
        };

        let api_host = match optional_non_empty(&lookup, "API_HOST") {
            Some(v) => v.parse::<IpAddr>().map_err(|_| ConfigError::InvalidVar {
                key: "API_HOST",
                detail: "must be a valid IPv4 or IPv6 address".to_string(),
            })?,
            None => IpAddr::from([127, 0, 0, 1]),
        };

        let api_port = match optional_non_empty(&lookup, "API_PORT") {
            Some(v) => {
                let port = v.parse::<u16>().map_err(|_| ConfigError::InvalidVar {
                    key: "API_PORT",
                    detail: "must be a valid TCP port (1..=65535)".to_string(),
                })?;
                if port == 0 {
                    return Err(ConfigError::InvalidVar {
                        key: "API_PORT",
                        detail: "port must be > 0".to_string(),
                    });
                }
                port
            }
            None => 8080,
        };

        let max_upload_bytes = match optional_non_empty(&lookup, "MAX_UPLOAD_BYTES") {
            Some(v) => {
                let bytes = v.parse::<usize>().map_err(|_| ConfigError::InvalidVar {
                    key: "MAX_UPLOAD_BYTES",
                    detail: "must be a positive integer".to_string(),
                })?;
                if bytes == 0 || bytes > MAX_ALLOWED_UPLOAD_BYTES_CAP {
                    return Err(ConfigError::InvalidVar {
                        key: "MAX_UPLOAD_BYTES",
                        detail: format!("must be in 1..={MAX_ALLOWED_UPLOAD_BYTES_CAP}"),
                    });
                }
                bytes
            }
            None => DEFAULT_MAX_UPLOAD_BYTES,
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
            api_host,
            api_port,
            max_upload_bytes,
            rust_log,
        })
    }
}

fn validate_url_with_host(
    url: &str,
    schemes: &[&str],
    key: &'static str,
    allow_userinfo: bool,
) -> Result<(), ConfigError> {
    let rest = schemes
        .iter()
        .find_map(|s| url.strip_prefix(s))
        .ok_or_else(|| ConfigError::InvalidVar {
            key,
            detail: format!("must use one of schemes: {}", schemes.join(", ")),
        })?;
    let authority = rest.split('/').next().unwrap_or("");
    if authority.is_empty() {
        return Err(ConfigError::InvalidVar {
            key,
            detail: "must include a non-empty host".to_string(),
        });
    }
    if !allow_userinfo && (authority.contains('@') || url.contains('?') || url.contains('#')) {
        return Err(ConfigError::InvalidVar {
            key,
            detail: "must not contain userinfo, query, or fragment".to_string(),
        });
    }
    let host_part = authority.rsplit('@').next().unwrap_or("");
    let host = host_part.split(':').next().unwrap_or("");
    if host.is_empty() {
        return Err(ConfigError::InvalidVar {
            key,
            detail: "must include a non-empty host".to_string(),
        });
    }
    Ok(())
}

fn require_secret<F>(lookup: &F, key: &'static str) -> Result<String, ConfigError>
where
    F: Fn(&str) -> Option<String>,
{
    match lookup(key) {
        Some(v) if !v.trim().is_empty() => Ok(v),
        _ => Err(ConfigError::MissingVar(key)),
    }
}

fn require_non_empty<F>(lookup: &F, key: &'static str) -> Result<String, ConfigError>
where
    F: Fn(&str) -> Option<String>,
{
    optional_non_empty(lookup, key).ok_or(ConfigError::MissingVar(key))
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
            ("DATABASE_URL", "postgres://user:pass@postgres:5432/cinema"),
            ("REDIS_URL", "redis://:pass@redis:6379/0"),
            ("S3_ENDPOINT", "http://minio:9000"),
            ("S3_BUCKET", "cinema-assets"),
            ("S3_REGION", "us-east-1"),
            ("S3_ACCESS_KEY_ID", "app-key"),
            ("S3_SECRET_ACCESS_KEY", "app-secret"),
            ("S3_FORCE_PATH_STYLE", "true"),
            ("API_HOST", "127.0.0.1"),
            ("API_PORT", "8080"),
            ("MAX_UPLOAD_BYTES", "104857600"),
            ("RUST_LOG", "info"),
        ])
    }

    #[test]
    fn parses_valid_config_and_redacts_debug() {
        let env = valid_env();
        let cfg = AppConfig::from_lookup(|k| env.get(k).map(|v| (*v).to_string())).unwrap();
        assert_eq!(cfg.api_port, 8080);
        assert_eq!(cfg.max_upload_bytes, 104_857_600);
        assert!(cfg.s3_force_path_style);

        let dbg = format!("{cfg:?}");
        assert!(!dbg.contains("pass"));
        assert!(!dbg.contains("app-secret"));
    }

    #[test]
    fn rejects_missing_credentials_and_invalid_upload_cap() {
        for key in [
            "DATABASE_URL",
            "REDIS_URL",
            "S3_ENDPOINT",
            "S3_BUCKET",
            "S3_REGION",
            "S3_ACCESS_KEY_ID",
            "S3_SECRET_ACCESS_KEY",
        ] {
            let mut missing = valid_env();
            missing.remove(key);
            assert_eq!(
                AppConfig::from_lookup(|k| missing.get(k).map(|v| (*v).to_string())).unwrap_err(),
                ConfigError::MissingVar(key)
            );
        }

        for (key, bad_val) in [
            ("DATABASE_URL", "mysql://localhost/db"),
            ("REDIS_URL", "http://localhost:6379"),
            ("S3_ENDPOINT", "http://user:pass@minio:9000"),
            ("S3_BUCKET", "Bad_Bucket"),
            ("API_PORT", "0"),
            ("MAX_UPLOAD_BYTES", "0"),
            ("MAX_UPLOAD_BYTES", "not-a-number"),
        ] {
            let mut env = valid_env();
            env.insert(key, bad_val);
            assert!(matches!(
                AppConfig::from_lookup(|k| env.get(k).map(|v| (*v).to_string())),
                Err(ConfigError::InvalidVar { key: err_key, .. }) if err_key == key
            ));
        }

        let over_cap = (MAX_ALLOWED_UPLOAD_BYTES_CAP + 1).to_string();
        let mut over_env = valid_env();
        over_env.insert("MAX_UPLOAD_BYTES", &over_cap);
        assert!(matches!(
            AppConfig::from_lookup(|k| over_env.get(k).map(|v| (*v).to_string())),
            Err(ConfigError::InvalidVar {
                key: "MAX_UPLOAD_BYTES",
                ..
            })
        ));

        // Optional defaults fallback
        let mut defaults_env = valid_env();
        for opt in [
            "S3_FORCE_PATH_STYLE",
            "API_HOST",
            "API_PORT",
            "MAX_UPLOAD_BYTES",
            "RUST_LOG",
        ] {
            defaults_env.remove(opt);
        }
        let cfg =
            AppConfig::from_lookup(|k| defaults_env.get(k).map(|v| (*v).to_string())).unwrap();
        assert!(cfg.s3_force_path_style);
        assert_eq!(cfg.api_host, IpAddr::from([127, 0, 0, 1]));
        assert_eq!(cfg.api_port, 8080);
        assert_eq!(cfg.max_upload_bytes, DEFAULT_MAX_UPLOAD_BYTES);
        assert_eq!(cfg.rust_log, "info");
    }
}
