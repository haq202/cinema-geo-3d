export interface GeoPoint {
  lat: number;
  lon: number;
}

export interface BoundingBox {
  min: [number, number, number];
  max: [number, number, number];
}

export interface CameraKeyframe {
  position: [number, number, number];
  quaternion: [number, number, number, number];
  timestamp_sec: number;
  fov?: number | null;
}

export interface SceneConfig {
  keyframes?: CameraKeyframe[];
  ambient_intensity?: number | null;
  exposure?: number | null;
}

export interface AssetMetadata {
  byte_size: number;
  triangle_count: number;
  mesh_count: number;
  node_count: number;
  bounding_box: BoundingBox;
  glb_version: number;
}

export interface LocationDto {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  film_title: string | null;
  country_code: string | null;
  location: GeoPoint;
  thumbnail_url: string | null;
  created_at: string;
  updated_at: string;
}

export interface CreateLocationRequest {
  slug: string;
  name: string;
  description?: string | null;
  film_title?: string | null;
  country_code?: string | null;
  location: GeoPoint;
  thumbnail_url?: string | null;
}

export interface SceneDto {
  id: string;
  location_id: string;
  title: string;
  asset_object_key: string;
  asset_url: string;
  asset_size_bytes: number;
  triangle_count: number;
  bounding_box: BoundingBox | null;
  scene_config: SceneConfig | null;
  is_published: boolean;
  created_at: string;
  updated_at: string;
}

export interface LocationWithScenesDto extends LocationDto {
  scenes: SceneDto[];
}

export interface CreateSceneRequest {
  title: string;
  scene_config?: SceneConfig | null;
  is_published?: boolean | null;
}

export type JobStatus = "queued" | "processing" | "completed" | "failed";

export interface JobDto {
  id: string;
  location_id: string;
  scene_id: string | null;
  status: JobStatus;
  source_object_key: string;
  result_object_key: string | null;
  result_asset_url: string | null;
  error_message: string | null;
  metadata: AssetMetadata | null;
  attempts: number;
  created_at: string;
  updated_at: string;
}

export interface CreateJobJsonRequest {
  location_id: string;
  prompt?: string | null;
}

export interface PaginatedResponse<T> {
  items: T[];
  total: number;
  limit: number;
  offset: number;
}

export interface HealthResponse {
  status: string;
  service: string;
  details?: Record<string, unknown> | null;
}

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
  };
}
