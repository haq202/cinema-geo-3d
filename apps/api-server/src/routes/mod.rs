pub mod health;
pub mod jobs;
pub mod locations;
pub mod scenes;

use axum::extract::DefaultBodyLimit;
use axum::routing::get;
use axum::Router;
use tower_http::trace::TraceLayer;

use crate::state::AppState;

const MAX_LOCATION_JSON_BYTES: usize = 32 * 1024;

/// Composes the stateless `/api/v1` router (CORS is handled exclusively by the Nginx gateway).
pub fn build_router(state: AppState) -> Router {
    let max_upload_bytes = state.config.max_upload_bytes;

    let api_v1 = Router::new()
        .route("/health", get(health::liveness))
        .route("/health/ready", get(health::readiness))
        .route(
            "/locations",
            get(locations::list_locations)
                .post(locations::create_location)
                .layer(DefaultBodyLimit::max(
                    MAX_LOCATION_JSON_BYTES.min(max_upload_bytes),
                )),
        )
        .route("/locations/:slug", get(locations::get_location_by_slug))
        .route(
            "/locations/:slug/scenes",
            get(scenes::list_location_scenes).post(scenes::upload_scene),
        )
        .route("/scenes/:id", get(scenes::get_scene_by_id))
        .route("/jobs", get(jobs::list_jobs).post(jobs::create_job))
        .route("/jobs/:id", get(jobs::get_job_by_id));

    Router::new()
        .nest("/api/v1", api_v1)
        .layer(DefaultBodyLimit::max(max_upload_bytes))
        .layer(TraceLayer::new_for_http())
        .with_state(state)
}

#[cfg(test)]
mod tests {
    use std::net::IpAddr;
    use std::sync::Arc;

    use axum::body::Body;
    use axum::http::{Request, StatusCode};
    use sqlx::postgres::PgPoolOptions;
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    use tokio::net::TcpListener;
    use tower::ServiceExt;

    use super::*;
    use crate::config::AppConfig;
    use crate::services::{QueueService, StorageService};

    async fn mock_redis_state(max_upload_bytes: usize) -> AppState {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        tokio::spawn(async move {
            while let Ok((socket, _)) = listener.accept().await {
                tokio::spawn(async move {
                    let (reader, mut writer) = socket.into_split();
                    let mut reader = BufReader::new(reader);
                    let mut line = String::new();
                    loop {
                        line.clear();
                        let Ok(n) = reader.read_line(&mut line).await else {
                            break;
                        };
                        if n == 0 {
                            break;
                        }
                        if let Some(count_str) = line.strip_prefix('*') {
                            let count: usize = count_str.trim().parse().unwrap_or(0);
                            let mut cmd = String::new();
                            for i in 0..(count * 2) {
                                line.clear();
                                if reader.read_line(&mut line).await.unwrap_or(0) == 0 {
                                    return;
                                }
                                if i == 1 {
                                    cmd = line.trim().to_ascii_uppercase();
                                }
                            }
                            let reply = if cmd == "PING" {
                                b"+PONG\r\n".as_slice()
                            } else {
                                b"+OK\r\n".as_slice()
                            };
                            if writer.write_all(reply).await.is_err() {
                                break;
                            }
                        }
                    }
                });
            }
        });

        let config = AppConfig {
            database_url: "postgres://u:p@127.0.0.1:5432/db".to_string(),
            redis_url: format!("redis://{addr}/0"),
            s3_endpoint: "http://127.0.0.1:9000".to_string(),
            s3_bucket: "cinema-assets".to_string(),
            s3_region: "us-east-1".to_string(),
            s3_access_key_id: "key".to_string(),
            s3_secret_access_key: "secret".to_string(),
            s3_force_path_style: true,
            api_host: IpAddr::from([127, 0, 0, 1]),
            api_port: 8080,
            max_upload_bytes,
            rust_log: "info".to_string(),
        };

        let db = PgPoolOptions::new()
            .connect_lazy(&config.database_url)
            .unwrap();
        let storage = Arc::new(StorageService::from_config(&config));
        let queue = Arc::new(QueueService::connect(&config.redis_url).await.unwrap());

        AppState {
            db,
            storage,
            queue,
            config: Arc::new(config),
        }
    }

    #[tokio::test]
    async fn build_router_wires_all_routes_body_limits_and_no_cors() {
        let state = mock_redis_state(256).await;
        let app = build_router(state);

        // /api/v1/health -> 200 and zero CORS header
        let health_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/health")
                    .header("origin", "https://evil.example.com")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(health_resp.status(), StatusCode::OK);
        assert!(!health_resp
            .headers()
            .contains_key("access-control-allow-origin"));

        // /api/v1/scenes/:id invalid UUID -> 400 (proves route is wired)
        let bad_scene = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/scenes/not-a-uuid")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_scene.status(), StatusCode::BAD_REQUEST);

        // /api/v1/jobs/:id invalid UUID -> 400 (proves route is wired)
        let bad_job = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/jobs/not-a-uuid")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_job.status(), StatusCode::BAD_REQUEST);

        // /api/v1/locations/:slug/scenes GET & POST validate slug -> 422
        let bad_get_scenes = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/v1/locations/BAD_SLUG/scenes")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_get_scenes.status(), StatusCode::UNPROCESSABLE_ENTITY);

        // /api/v1/jobs GET validates query limit=0 -> 400
        let bad_jobs_query = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/v1/jobs?limit=0")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_jobs_query.status(), StatusCode::BAD_REQUEST);

        // /api/v1/locations/:slug/scenes POST validates slug before DB lookup -> 422
        let bad_scene_slug = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/locations/BAD_SLUG/scenes")
                    .header("content-type", "multipart/form-data; boundary=B")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_scene_slug.status(), StatusCode::UNPROCESSABLE_ENTITY);

        // /api/v1/locations oversized JSON (> 32 KiB) -> 413 from DefaultBodyLimit
        let oversized_location = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/locations")
                    .header("content-type", "application/json")
                    .body(Body::from(vec![b'x'; 40 * 1024]))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(oversized_location.status(), StatusCode::PAYLOAD_TOO_LARGE);

        // /api/v1/jobs oversized -> 413 from DefaultBodyLimit
        let oversized_job = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/jobs")
                    .header("content-type", "multipart/form-data; boundary=B")
                    .body(Body::from(vec![b'x'; 512]))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(oversized_job.status(), StatusCode::PAYLOAD_TOO_LARGE);
    }
}
