pub mod health;
pub mod locations;

use axum::extract::DefaultBodyLimit;
use axum::routing::get;
use axum::Router;

use crate::state::AppState;

const MAX_LOCATION_JSON_BYTES: usize = 32 * 1024;

/// Composes the stateless `/api/v1` router (CORS is handled exclusively by the Nginx gateway).
pub fn build_router(state: AppState) -> Router {
    let api_v1 = Router::new()
        .route("/health", get(health::liveness))
        .route("/health/ready", get(health::readiness))
        .route(
            "/locations",
            get(locations::list_locations)
                .post(locations::create_location)
                .layer(DefaultBodyLimit::max(MAX_LOCATION_JSON_BYTES)),
        )
        .route("/locations/:slug", get(locations::get_location_by_slug));

    Router::new().nest("/api/v1", api_v1).with_state(state)
}
