use std::time::Duration;

use axum::extract::State;
use axum::Json;
use shared_models::HealthResponse;

use crate::error::AppError;
use crate::state::AppState;

/// Fast stateless liveness probe (`GET /api/v1/health`).
pub async fn liveness() -> Json<HealthResponse> {
    Json(HealthResponse {
        status: "ok".to_string(),
        service: "api-server".to_string(),
        details: None,
    })
}

/// Concurrent readiness probe checking Postgres, Redis, and MinIO (`GET /api/v1/health/ready`).
pub async fn readiness(State(state): State<AppState>) -> Result<Json<HealthResponse>, AppError> {
    tokio::time::timeout(Duration::from_secs(5), async {
        tokio::try_join!(
            state.ping_db(),
            state.queue.ping(),
            state.storage.head_bucket(),
        )
    })
    .await
    .map_err(|_| AppError::ServiceUnavailable("readiness probe timed out".to_string()))??;

    Ok(Json(HealthResponse {
        status: "ok".to_string(),
        service: "api-server".to_string(),
        details: Some(serde_json::json!({
            "postgres": "ok",
            "redis": "ok",
            "minio": "ok"
        })),
    }))
}

#[cfg(test)]
mod tests {
    use axum::body::Body;
    use axum::http::{Request, StatusCode};
    use axum::routing::get;
    use axum::Router;
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    use super::*;

    #[tokio::test]
    async fn liveness_returns_200_ok() {
        let app = Router::new().route("/api/v1/health", get(liveness));
        let resp = app
            .oneshot(
                Request::builder()
                    .uri("/api/v1/health")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(resp.status(), StatusCode::OK);
        assert!(!resp.headers().contains_key("access-control-allow-origin"));
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let health: HealthResponse = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(health.status, "ok");
        assert_eq!(health.service, "api-server");
    }
}
