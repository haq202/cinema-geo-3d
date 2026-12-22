use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Serialize;
use thiserror::Error;

#[derive(Debug, Serialize)]
struct ErrorBody {
    error: ErrorDetail,
}

#[derive(Debug, Serialize)]
struct ErrorDetail {
    code: &'static str,
    message: String,
}

#[derive(Debug, Error)]
pub enum AppError {
    #[error("bad request: {0}")]
    BadRequest(String),
    #[error("not found: {0}")]
    NotFound(String),
    #[error("conflict: {0}")]
    Conflict(String),
    #[error("payload too large: {0}")]
    PayloadTooLarge(String),
    #[error("unprocessable entity: {0}")]
    UnprocessableEntity(String),
    #[error("service unavailable: {0}")]
    ServiceUnavailable(String),
    #[error("internal error: {0}")]
    Internal(String),
}

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        let (status, code, public_message) = match self {
            Self::BadRequest(msg) => (StatusCode::BAD_REQUEST, "BAD_REQUEST", msg),
            Self::NotFound(msg) => (StatusCode::NOT_FOUND, "NOT_FOUND", msg),
            Self::Conflict(msg) => (StatusCode::CONFLICT, "CONFLICT", msg),
            Self::PayloadTooLarge(msg) => (StatusCode::PAYLOAD_TOO_LARGE, "PAYLOAD_TOO_LARGE", msg),
            Self::UnprocessableEntity(msg) => (
                StatusCode::UNPROCESSABLE_ENTITY,
                "UNPROCESSABLE_ENTITY",
                msg,
            ),
            Self::ServiceUnavailable(detail) => {
                tracing::error!(error = %detail, "service unavailable");
                (
                    StatusCode::SERVICE_UNAVAILABLE,
                    "SERVICE_UNAVAILABLE",
                    "service temporarily unavailable".to_string(),
                )
            }
            Self::Internal(detail) => {
                tracing::error!(error = %detail, "internal server error");
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "INTERNAL_ERROR",
                    "internal server error".to_string(),
                )
            }
        };

        let body = Json(ErrorBody {
            error: ErrorDetail {
                code,
                message: public_message,
            },
        });
        (status, body).into_response()
    }
}

impl From<shared_models::ValidationError> for AppError {
    fn from(err: shared_models::ValidationError) -> Self {
        Self::UnprocessableEntity(err.to_string())
    }
}

impl From<spatial_core::SpatialError> for AppError {
    fn from(err: spatial_core::SpatialError) -> Self {
        Self::UnprocessableEntity(err.to_string())
    }
}

impl From<asset_optimizer::AssetError> for AppError {
    fn from(err: asset_optimizer::AssetError) -> Self {
        match err {
            asset_optimizer::AssetError::PayloadTooLarge { size, max_bytes } => {
                Self::PayloadTooLarge(format!(
                    "uploaded asset ({size} bytes) exceeds limit ({max_bytes} bytes)"
                ))
            }
            other => Self::UnprocessableEntity(other.to_string()),
        }
    }
}

impl From<sqlx::Error> for AppError {
    fn from(err: sqlx::Error) -> Self {
        match err {
            sqlx::Error::RowNotFound => Self::NotFound("resource not found".to_string()),
            sqlx::Error::Database(db_err) if db_err.code().as_deref() == Some("23505") => {
                Self::Conflict("resource already exists".to_string())
            }
            other => Self::Internal(format!("database error: {other}")),
        }
    }
}

#[cfg(test)]
mod tests {
    use http_body_util::BodyExt;

    use super::*;

    #[tokio::test]
    async fn internal_and_unavailable_errors_sanitize_sensitive_details() {
        let secret_sql = "SELECT * FROM users WHERE password = 'leaked-secret'";
        let resp = AppError::Internal(secret_sql.to_string()).into_response();
        assert_eq!(resp.status(), StatusCode::INTERNAL_SERVER_ERROR);

        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let text = String::from_utf8(bytes.to_vec()).unwrap();
        assert!(!text.contains("leaked-secret"));
        assert!(!text.contains("SELECT"));
        assert!(text.contains("\"code\":\"INTERNAL_ERROR\""));

        let unavail =
            AppError::ServiceUnavailable("redis://:pw@redis:6379".to_string()).into_response();
        assert_eq!(unavail.status(), StatusCode::SERVICE_UNAVAILABLE);
        let bytes = unavail.into_body().collect().await.unwrap().to_bytes();
        let text = String::from_utf8(bytes.to_vec()).unwrap();
        assert!(!text.contains("redis://"));
        assert!(text.contains("\"code\":\"SERVICE_UNAVAILABLE\""));
    }

    #[tokio::test]
    async fn maps_all_error_variants_and_json_shapes() {
        let cases = [
            (
                AppError::BadRequest("bad input".into()),
                StatusCode::BAD_REQUEST,
                "BAD_REQUEST",
            ),
            (
                AppError::NotFound("missing".into()),
                StatusCode::NOT_FOUND,
                "NOT_FOUND",
            ),
            (
                AppError::Conflict("duplicate".into()),
                StatusCode::CONFLICT,
                "CONFLICT",
            ),
            (
                AppError::from(asset_optimizer::AssetError::PayloadTooLarge {
                    size: 200,
                    max_bytes: 100,
                }),
                StatusCode::PAYLOAD_TOO_LARGE,
                "PAYLOAD_TOO_LARGE",
            ),
            (
                AppError::from(shared_models::ValidationError::InvalidSlug("bad")),
                StatusCode::UNPROCESSABLE_ENTITY,
                "UNPROCESSABLE_ENTITY",
            ),
            (
                AppError::from(spatial_core::SpatialError::EmptyPointSet),
                StatusCode::UNPROCESSABLE_ENTITY,
                "UNPROCESSABLE_ENTITY",
            ),
            (
                AppError::from(sqlx::Error::RowNotFound),
                StatusCode::NOT_FOUND,
                "NOT_FOUND",
            ),
        ];

        for (err, expected_status, expected_code) in cases {
            let resp = err.into_response();
            assert_eq!(resp.status(), expected_status);
            let bytes = resp.into_body().collect().await.unwrap().to_bytes();
            let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            assert_eq!(val["error"]["code"], expected_code);
            assert!(val["error"]["message"].is_string());
        }
    }
}
