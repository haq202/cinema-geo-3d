use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct GeoPoint {
    pub lat: f64,
    pub lon: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct BoundingBox {
    pub min: [f64; 3],
    pub max: [f64; 3],
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct CameraKeyframe {
    pub position: [f64; 3],
    pub quaternion: [f64; 4],
    pub timestamp_sec: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fov: Option<f32>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct SceneConfig {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub keyframes: Vec<CameraKeyframe>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ambient_intensity: Option<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exposure: Option<f32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct AssetMetadata {
    pub byte_size: u64,
    pub triangle_count: u64,
    pub mesh_count: u32,
    pub node_count: u32,
    pub bounding_box: BoundingBox,
    pub glb_version: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LocationDto {
    pub id: Uuid,
    pub slug: String,
    pub name: String,
    pub description: Option<String>,
    pub film_title: Option<String>,
    pub country_code: Option<String>,
    pub location: GeoPoint,
    pub thumbnail_url: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CreateLocationRequest {
    pub slug: String,
    pub name: String,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub film_title: Option<String>,
    #[serde(default)]
    pub country_code: Option<String>,
    pub location: GeoPoint,
    #[serde(default)]
    pub thumbnail_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SceneDto {
    pub id: Uuid,
    pub location_id: Uuid,
    pub title: String,
    pub asset_object_key: String,
    pub asset_url: String,
    pub asset_size_bytes: i64,
    pub triangle_count: i64,
    pub bounding_box: Option<BoundingBox>,
    pub scene_config: Option<SceneConfig>,
    pub is_published: bool,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CreateSceneRequest {
    pub title: String,
    #[serde(default)]
    pub scene_config: Option<SceneConfig>,
    #[serde(default)]
    pub is_published: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PaginatedResponse<T> {
    pub items: Vec<T>,
    pub total: i64,
    pub limit: i64,
    pub offset: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct HealthResponse {
    pub status: String,
    pub service: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub details: Option<serde_json::Value>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dto_json_round_trip() {
        let now = Utc::now();
        let bbox = BoundingBox {
            min: [-1.0, 0.0, -2.0],
            max: [1.0, 3.5, 2.0],
        };
        let scene_cfg = SceneConfig {
            keyframes: vec![CameraKeyframe {
                position: [0.0, 1.5, 5.0],
                quaternion: [0.0, 0.0, 0.0, 1.0],
                timestamp_sec: 0.0,
                fov: Some(50.0),
            }],
            ambient_intensity: Some(0.8),
            exposure: Some(1.0),
        };
        let location = LocationDto {
            id: Uuid::new_v4(),
            slug: "shibuya-crossing".to_string(),
            name: "Shibuya Crossing".to_string(),
            description: Some("Tokyo scramble intersection".to_string()),
            film_title: Some("Lost in Translation".to_string()),
            country_code: Some("JP".to_string()),
            location: GeoPoint {
                lat: 35.6595,
                lon: 139.7004,
            },
            thumbnail_url: Some("/storage/cinema-assets/public/thumbs/shibuya.webp".to_string()),
            created_at: now,
            updated_at: now,
        };
        let scene = SceneDto {
            id: Uuid::new_v4(),
            location_id: location.id,
            title: "Night Rain".to_string(),
            asset_object_key: "public/scenes/shibuya.glb".to_string(),
            asset_url: "/storage/cinema-assets/public/scenes/shibuya.glb".to_string(),
            asset_size_bytes: 2048,
            triangle_count: 1500,
            bounding_box: Some(bbox),
            scene_config: Some(scene_cfg),
            is_published: true,
            created_at: now,
            updated_at: now,
        };
        let metadata = AssetMetadata {
            byte_size: 2048,
            triangle_count: 1500,
            mesh_count: 2,
            node_count: 3,
            bounding_box: bbox,
            glb_version: 2,
        };
        let page = PaginatedResponse {
            items: vec![location],
            total: 1,
            limit: 20,
            offset: 0,
        };
        let health = HealthResponse {
            status: "ok".to_string(),
            service: "api-server".to_string(),
            details: Some(serde_json::json!({ "postgres": "ok", "redis": "ok" })),
        };
        let create_loc = CreateLocationRequest {
            slug: "shibuya-crossing".to_string(),
            name: "Shibuya Crossing".to_string(),
            description: None,
            film_title: Some("Lost in Translation".to_string()),
            country_code: Some("JP".to_string()),
            location: GeoPoint {
                lat: 35.6595,
                lon: 139.7004,
            },
            thumbnail_url: Some("/storage/cinema-assets/public/thumbs/shibuya.webp".to_string()),
        };
        let create_scene = CreateSceneRequest {
            title: "Night Rain".to_string(),
            scene_config: Some(scene.scene_config.clone().unwrap()),
            is_published: Some(true),
        };

        assert_eq!(
            serde_json::from_str::<SceneDto>(&serde_json::to_string(&scene).unwrap()).unwrap(),
            scene
        );
        assert_eq!(
            serde_json::from_str::<AssetMetadata>(&serde_json::to_string(&metadata).unwrap())
                .unwrap(),
            metadata
        );
        assert_eq!(
            serde_json::from_str::<PaginatedResponse<LocationDto>>(
                &serde_json::to_string(&page).unwrap()
            )
            .unwrap(),
            page
        );
        assert_eq!(
            serde_json::from_str::<HealthResponse>(&serde_json::to_string(&health).unwrap())
                .unwrap(),
            health
        );
        assert_eq!(
            serde_json::from_str::<CreateLocationRequest>(
                &serde_json::to_string(&create_loc).unwrap()
            )
            .unwrap(),
            create_loc
        );
        assert_eq!(
            serde_json::from_str::<CreateSceneRequest>(
                &serde_json::to_string(&create_scene).unwrap()
            )
            .unwrap(),
            create_scene
        );

        let minimal_loc: CreateLocationRequest = serde_json::from_str(
            r#"{"slug":"tokyo","name":"Tokyo","location":{"lat":35.6,"lon":139.7}}"#,
        )
        .unwrap();
        assert_eq!(minimal_loc.description, None);
        assert_eq!(minimal_loc.thumbnail_url, None);

        let minimal_scene: CreateSceneRequest =
            serde_json::from_str(r#"{"title":"Daylight"}"#).unwrap();
        assert_eq!(minimal_scene.scene_config, None);
        assert_eq!(minimal_scene.is_published, None);
    }
}
