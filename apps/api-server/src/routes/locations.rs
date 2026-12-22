use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::Json;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use shared_models::{
    validate_public_storage_url, validate_slug, BoundingBox, CreateLocationRequest, GeoPoint,
    LocationDto, PaginatedResponse, SceneConfig, SceneDto,
};
use spatial_core::geo;
use sqlx::{FromRow, Postgres, QueryBuilder};
use uuid::Uuid;

use crate::error::AppError;
use crate::state::AppState;

const MAX_PAGE_LIMIT: i64 = 100;
const DEFAULT_PAGE_LIMIT: i64 = 20;
const MAX_PAGE_OFFSET: i64 = 10_000;
const MAX_SEARCH_LEN: usize = 100;
const MAX_NAME_LEN: usize = 200;
const MAX_FILM_TITLE_LEN: usize = 200;
const MAX_DESCRIPTION_LEN: usize = 4_000;
const MAX_SCENES_PER_LOCATION: i64 = 100;

#[derive(Debug, Deserialize)]
pub struct ListLocationsQuery {
    pub limit: Option<i64>,
    pub offset: Option<i64>,
    pub lat: Option<f64>,
    pub lon: Option<f64>,
    pub radius_m: Option<f64>,
    pub q: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct LocationWithScenesDto {
    #[serde(flatten)]
    pub location: LocationDto,
    pub scenes: Vec<SceneDto>,
}

#[derive(Debug, FromRow)]
struct LocationRow {
    id: Uuid,
    slug: String,
    name: String,
    description: Option<String>,
    film_title: Option<String>,
    country_code: Option<String>,
    lat: f64,
    lon: f64,
    thumbnail_url: Option<String>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
    total_count: Option<i64>,
}

impl From<LocationRow> for LocationDto {
    fn from(r: LocationRow) -> Self {
        Self {
            id: r.id,
            slug: r.slug,
            name: r.name,
            description: r.description,
            film_title: r.film_title,
            country_code: r.country_code.map(|c| c.trim().to_string()),
            location: GeoPoint {
                lat: r.lat,
                lon: r.lon,
            },
            thumbnail_url: r.thumbnail_url,
            created_at: r.created_at,
            updated_at: r.updated_at,
        }
    }
}

#[derive(Debug, FromRow)]
struct SceneRow {
    id: Uuid,
    location_id: Uuid,
    title: String,
    asset_object_key: String,
    asset_url: String,
    asset_size_bytes: i64,
    triangle_count: i64,
    bounding_box: Option<sqlx::types::Json<BoundingBox>>,
    scene_config: Option<sqlx::types::Json<SceneConfig>>,
    is_published: bool,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

impl From<SceneRow> for SceneDto {
    fn from(r: SceneRow) -> Self {
        Self {
            id: r.id,
            location_id: r.location_id,
            title: r.title,
            asset_object_key: r.asset_object_key,
            asset_url: r.asset_url,
            asset_size_bytes: r.asset_size_bytes,
            triangle_count: r.triangle_count,
            bounding_box: r.bounding_box.map(|j| j.0),
            scene_config: r.scene_config.map(|j| j.0),
            is_published: r.is_published,
            created_at: r.created_at,
            updated_at: r.updated_at,
        }
    }
}

struct ValidatedListParams {
    limit: i64,
    offset: i64,
    geo_filter: Option<(f64, f64, f64)>,
    search_pattern: Option<String>,
}

fn validate_list_query(query: &ListLocationsQuery) -> Result<ValidatedListParams, AppError> {
    let limit = query.limit.unwrap_or(DEFAULT_PAGE_LIMIT);
    if !(1..=MAX_PAGE_LIMIT).contains(&limit) {
        return Err(AppError::BadRequest(format!(
            "limit must be between 1 and {MAX_PAGE_LIMIT}"
        )));
    }
    let offset = query.offset.unwrap_or(0);
    if !(0..=MAX_PAGE_OFFSET).contains(&offset) {
        return Err(AppError::BadRequest(format!(
            "offset must be between 0 and {MAX_PAGE_OFFSET}"
        )));
    }

    let geo_filter = match (query.lat, query.lon, query.radius_m) {
        (None, None, None) => None,
        (Some(lat), Some(lon), Some(radius_m)) => {
            geo::validate_geo_point(&GeoPoint { lat, lon })?;
            let valid_radius = geo::validate_radius_meters(radius_m)?;
            Some((lat, lon, valid_radius))
        }
        _ => {
            return Err(AppError::BadRequest(
                "lat, lon, and radius_m must all be provided together".to_string(),
            ));
        }
    };

    let search_pattern = match query.q.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(q) => {
            if q.contains('\0') {
                return Err(AppError::BadRequest(
                    "search query must not contain NUL bytes".to_string(),
                ));
            }
            if q.chars().count() > MAX_SEARCH_LEN {
                return Err(AppError::BadRequest(format!(
                    "search query must not exceed {MAX_SEARCH_LEN} characters"
                )));
            }
            let escaped = q
                .replace('\\', "\\\\")
                .replace('%', "\\%")
                .replace('_', "\\_");
            Some(format!("%{escaped}%"))
        }
        None => None,
    };

    Ok(ValidatedListParams {
        limit,
        offset,
        geo_filter,
        search_pattern,
    })
}

fn validate_create_request(req: &CreateLocationRequest) -> Result<(), AppError> {
    validate_slug(&req.slug)?;

    if req.name.contains('\0') {
        return Err(AppError::UnprocessableEntity(
            "name must not contain NUL bytes".to_string(),
        ));
    }
    let name_len = req.name.trim().chars().count();
    if !(1..=MAX_NAME_LEN).contains(&name_len) {
        return Err(AppError::UnprocessableEntity(format!(
            "name must be between 1 and {MAX_NAME_LEN} characters"
        )));
    }

    if let Some(desc) = req.description.as_deref() {
        if desc.contains('\0') {
            return Err(AppError::UnprocessableEntity(
                "description must not contain NUL bytes".to_string(),
            ));
        }
        if desc.chars().count() > MAX_DESCRIPTION_LEN {
            return Err(AppError::UnprocessableEntity(format!(
                "description must not exceed {MAX_DESCRIPTION_LEN} characters"
            )));
        }
    }

    if let Some(film) = req.film_title.as_deref() {
        if film.contains('\0') {
            return Err(AppError::UnprocessableEntity(
                "film_title must not contain NUL bytes".to_string(),
            ));
        }
        if film.chars().count() > MAX_FILM_TITLE_LEN {
            return Err(AppError::UnprocessableEntity(format!(
                "film_title must not exceed {MAX_FILM_TITLE_LEN} characters"
            )));
        }
    }

    if let Some(code) = req.country_code.as_deref() {
        if code.len() != 2 || !code.bytes().all(|b| b.is_ascii_uppercase()) {
            return Err(AppError::UnprocessableEntity(
                "country_code must be a 2-letter uppercase ISO code".to_string(),
            ));
        }
    }
    if let Some(url) = req.thumbnail_url.as_deref() {
        validate_public_storage_url(url)?;
    }
    geo::validate_geo_point(&req.location)?;
    Ok(())
}

fn push_location_filters<'a>(qb: &mut QueryBuilder<'a, Postgres>, params: &'a ValidatedListParams) {
    let mut has_where = false;

    if let Some((lat, lon, radius_m)) = params.geo_filter {
        qb.push(" WHERE ST_DWithin(geom, ST_SetSRID(ST_MakePoint(");
        qb.push_bind(lon);
        qb.push(", ");
        qb.push_bind(lat);
        qb.push("), 4326)::geography, ");
        qb.push_bind(radius_m);
        qb.push(")");
        has_where = true;
    }

    if let Some(pattern) = params.search_pattern.as_deref() {
        qb.push(if has_where { " AND " } else { " WHERE " });
        qb.push("(name ILIKE ");
        qb.push_bind(pattern);
        qb.push(r" ESCAPE '\' OR film_title ILIKE ");
        qb.push_bind(pattern);
        qb.push(r" ESCAPE '\')");
    }
}

/// Lists locations with bounded pagination, optional PostGIS `ST_DWithin`, and search (`GET /api/v1/locations`).
pub async fn list_locations(
    State(state): State<AppState>,
    Query(query): Query<ListLocationsQuery>,
) -> Result<Json<PaginatedResponse<LocationDto>>, AppError> {
    let params = validate_list_query(&query)?;

    let mut data_qb: QueryBuilder<'_, Postgres> = QueryBuilder::new(
        "SELECT id, slug, name, description, film_title, country_code, \
         ST_Y(geom::geometry) AS lat, ST_X(geom::geometry) AS lon, \
         thumbnail_url, created_at, updated_at, COUNT(*) OVER() AS total_count FROM locations",
    );
    push_location_filters(&mut data_qb, &params);
    data_qb.push(" ORDER BY created_at DESC, id DESC LIMIT ");
    data_qb.push_bind(params.limit);
    data_qb.push(" OFFSET ");
    data_qb.push_bind(params.offset);

    let rows = data_qb
        .build_query_as::<LocationRow>()
        .fetch_all(&state.db)
        .await?;

    let total = if let Some(first) = rows.first() {
        first.total_count.unwrap_or(0)
    } else if params.offset > 0 {
        let mut count_qb: QueryBuilder<'_, Postgres> =
            QueryBuilder::new("SELECT COUNT(*) FROM locations");
        push_location_filters(&mut count_qb, &params);
        count_qb
            .build_query_scalar::<i64>()
            .fetch_one(&state.db)
            .await?
    } else {
        0
    };

    let items = rows.into_iter().map(LocationDto::from).collect();

    Ok(Json(PaginatedResponse {
        items,
        total,
        limit: params.limit,
        offset: params.offset,
    }))
}

/// Fetches a single location by slug along with its published scenes (`GET /api/v1/locations/:slug`).
pub async fn get_location_by_slug(
    State(state): State<AppState>,
    Path(slug): Path<String>,
) -> Result<Json<LocationWithScenesDto>, AppError> {
    validate_slug(&slug)?;

    let loc_row = sqlx::query_as::<_, LocationRow>(
        r#"
        SELECT
            id,
            slug,
            name,
            description,
            film_title,
            country_code,
            ST_Y(geom::geometry) AS lat,
            ST_X(geom::geometry) AS lon,
            thumbnail_url,
            created_at,
            updated_at,
            NULL::bigint AS total_count
        FROM locations
        WHERE slug = $1
        "#,
    )
    .bind(&slug)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("location '{slug}' not found")))?;

    let scene_rows = sqlx::query_as::<_, SceneRow>(
        r#"
        SELECT
            id,
            location_id,
            title,
            asset_object_key,
            asset_url,
            asset_size_bytes,
            triangle_count,
            bounding_box,
            scene_config,
            is_published,
            created_at,
            updated_at
        FROM scenes
        WHERE location_id = $1 AND is_published = TRUE
        ORDER BY created_at DESC
        LIMIT $2
        "#,
    )
    .bind(loc_row.id)
    .bind(MAX_SCENES_PER_LOCATION)
    .fetch_all(&state.db)
    .await?;

    Ok(Json(LocationWithScenesDto {
        location: LocationDto::from(loc_row),
        scenes: scene_rows.into_iter().map(SceneDto::from).collect(),
    }))
}

/// Creates a new cinema location (`POST /api/v1/locations`).
pub async fn create_location(
    State(state): State<AppState>,
    Json(req): Json<CreateLocationRequest>,
) -> Result<(StatusCode, Json<LocationDto>), AppError> {
    validate_create_request(&req)?;

    let row = sqlx::query_as::<_, LocationRow>(
        r#"
        INSERT INTO locations (slug, name, description, film_title, country_code, geom, thumbnail_url)
        VALUES (
            $1,
            $2,
            $3,
            $4,
            $5,
            ST_SetSRID(ST_MakePoint($6, $7), 4326)::geography,
            $8
        )
        RETURNING
            id,
            slug,
            name,
            description,
            film_title,
            country_code,
            ST_Y(geom::geometry) AS lat,
            ST_X(geom::geometry) AS lon,
            thumbnail_url,
            created_at,
            updated_at,
            NULL::bigint AS total_count
        "#,
    )
    .bind(&req.slug)
    .bind(req.name.trim())
    .bind(req.description.as_deref())
    .bind(req.film_title.as_deref())
    .bind(req.country_code.as_deref())
    .bind(req.location.lon)
    .bind(req.location.lat)
    .bind(req.thumbnail_url.as_deref())
    .fetch_one(&state.db)
    .await?;

    Ok((StatusCode::CREATED, Json(LocationDto::from(row))))
}

#[cfg(test)]
mod tests {
    use axum::body::Body;
    use axum::http::Request;
    use axum::routing::get;
    use axum::Router;
    use tower::ServiceExt;

    use super::*;

    fn empty_query() -> ListLocationsQuery {
        ListLocationsQuery {
            limit: None,
            offset: None,
            lat: None,
            lon: None,
            radius_m: None,
            q: None,
        }
    }

    #[test]
    fn validates_pagination_geo_and_search_query() {
        let valid = ListLocationsQuery {
            limit: Some(50),
            offset: Some(0),
            lat: Some(35.6595),
            lon: Some(139.7004),
            radius_m: Some(1000.0),
            q: Some("shibuya_100%".to_string()),
        };
        let parsed = validate_list_query(&valid).unwrap();
        assert_eq!(parsed.limit, 50);
        assert_eq!(parsed.search_pattern.as_deref(), Some("%shibuya\\_100\\%%"));

        // Pagination bounds
        for bad_limit in [0, 101] {
            let mut q = empty_query();
            q.limit = Some(bad_limit);
            assert!(matches!(
                validate_list_query(&q),
                Err(AppError::BadRequest(_))
            ));
        }
        for bad_offset in [-1, MAX_PAGE_OFFSET + 1] {
            let mut q = empty_query();
            q.offset = Some(bad_offset);
            assert!(matches!(
                validate_list_query(&q),
                Err(AppError::BadRequest(_))
            ));
        }

        // Partial geo filter
        let mut partial = empty_query();
        partial.lat = Some(35.0);
        partial.radius_m = Some(100.0);
        assert!(matches!(
            validate_list_query(&partial),
            Err(AppError::BadRequest(_))
        ));

        // Out-of-range lat/lon/radius
        for (lat, lon, radius_m) in [
            (95.0, 0.0, 100.0),
            (0.0, 185.0, 100.0),
            (0.0, 0.0, 0.0),
            (0.0, 0.0, -5.0),
            (0.0, 0.0, f64::NAN),
            (0.0, 0.0, f64::INFINITY),
            (0.0, 0.0, geo::MAX_SEARCH_RADIUS_METERS + 1.0),
        ] {
            let q = ListLocationsQuery {
                limit: None,
                offset: None,
                lat: Some(lat),
                lon: Some(lon),
                radius_m: Some(radius_m),
                q: None,
            };
            assert!(matches!(
                validate_list_query(&q),
                Err(AppError::UnprocessableEntity(_))
            ));
        }

        // Search query length and NUL byte
        let mut long_q = empty_query();
        long_q.q = Some("a".repeat(MAX_SEARCH_LEN + 1));
        assert!(matches!(
            validate_list_query(&long_q),
            Err(AppError::BadRequest(_))
        ));
        let mut nul_q = empty_query();
        nul_q.q = Some("abc\0def".to_string());
        assert!(matches!(
            validate_list_query(&nul_q),
            Err(AppError::BadRequest(_))
        ));
    }

    #[test]
    fn validates_create_location_request() {
        let base = CreateLocationRequest {
            slug: "shibuya-crossing".to_string(),
            name: "Shibuya".to_string(),
            description: Some("Famous crossing".to_string()),
            film_title: Some("Lost in Translation".to_string()),
            country_code: Some("JP".to_string()),
            location: GeoPoint {
                lat: 35.6595,
                lon: 139.7004,
            },
            thumbnail_url: Some("/storage/cinema-assets/public/thumbs/s.webp".to_string()),
        };
        assert!(validate_create_request(&base).is_ok());

        let mut bad_slug = base.clone();
        bad_slug.slug = "INVALID SLUG".to_string();
        assert!(matches!(
            validate_create_request(&bad_slug),
            Err(AppError::UnprocessableEntity(_))
        ));

        let mut bad_thumb = base.clone();
        bad_thumb.thumbnail_url = Some("https://evil.com/x.png".to_string());
        assert!(matches!(
            validate_create_request(&bad_thumb),
            Err(AppError::UnprocessableEntity(_))
        ));

        let mut bad_geo = base.clone();
        bad_geo.location.lon = 190.0;
        assert!(matches!(
            validate_create_request(&bad_geo),
            Err(AppError::UnprocessableEntity(_))
        ));

        let mut over_desc = base.clone();
        over_desc.description = Some("x".repeat(MAX_DESCRIPTION_LEN + 1));
        assert!(matches!(
            validate_create_request(&over_desc),
            Err(AppError::UnprocessableEntity(_))
        ));

        let mut nul_film = base;
        nul_film.film_title = Some("Film\0Title".to_string());
        assert!(matches!(
            validate_create_request(&nul_film),
            Err(AppError::UnprocessableEntity(_))
        ));
    }

    #[tokio::test]
    async fn oneshot_validates_slug_and_rejects_invalid_json_and_slugs() {
        use axum::extract::DefaultBodyLimit;

        async fn validate_loc_query(
            Query(q): Query<ListLocationsQuery>,
        ) -> Result<StatusCode, AppError> {
            validate_list_query(&q)?;
            Ok(StatusCode::OK)
        }
        async fn validate_loc_json(
            Json(req): Json<CreateLocationRequest>,
        ) -> Result<StatusCode, AppError> {
            validate_create_request(&req)?;
            Ok(StatusCode::CREATED)
        }
        async fn validate_slug_param(Path(slug): Path<String>) -> Result<StatusCode, AppError> {
            validate_slug(&slug)?;
            Ok(StatusCode::OK)
        }

        let app = Router::new()
            .route(
                "/api/v1/locations",
                get(validate_loc_query)
                    .post(validate_loc_json)
                    .layer(DefaultBodyLimit::max(32 * 1024)),
            )
            .route("/api/v1/locations/:slug", get(validate_slug_param));

        // Query validation via oneshot
        for uri in [
            "/api/v1/locations?limit=0",
            "/api/v1/locations?limit=101",
            "/api/v1/locations?offset=-1",
        ] {
            let resp = app
                .clone()
                .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
        }
        let resp_bad_lat = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/locations?lat=95&lon=0&radius_m=100")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_bad_lat.status(), StatusCode::UNPROCESSABLE_ENTITY);

        // Invalid geo coordinates in POST JSON -> 422
        let resp_bad_geo = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/locations")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        r#"{"slug":"tokyo","name":"X","location":{"lat":95.0,"lon":139.0}}"#,
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_bad_geo.status(), StatusCode::UNPROCESSABLE_ENTITY);

        // Oversized POST body (> 32 KiB) -> 413
        let resp_oversized = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/locations")
                    .header("content-type", "application/json")
                    .body(Body::from(vec![b'a'; 33 * 1024]))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_oversized.status(), StatusCode::PAYLOAD_TOO_LARGE);

        // Invalid slug in JSON payload -> 422
        let resp_bad_slug = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/locations")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        r#"{"slug":"BAD_SLUG","name":"X","location":{"lat":35.0,"lon":139.0}}"#,
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_bad_slug.status(), StatusCode::UNPROCESSABLE_ENTITY);

        // Malformed JSON syntax -> 400
        let resp_malformed = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/locations")
                    .header("content-type", "application/json")
                    .body(Body::from("{not valid json"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_malformed.status(), StatusCode::BAD_REQUEST);

        // Invalid :slug path param -> 422
        let resp_path_slug = app
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/v1/locations/BAD_SLUG")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_path_slug.status(), StatusCode::UNPROCESSABLE_ENTITY);
    }
}
