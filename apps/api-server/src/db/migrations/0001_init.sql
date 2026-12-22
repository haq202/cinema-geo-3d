-- Initial PostgreSQL 16 + PostGIS 3.4 schema for cinema-geo-3d
-- Safe, idempotent DDL compatible with sqlx::migrate!("./src/db/migrations")

CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER
AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TABLE IF NOT EXISTS locations (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    slug          TEXT NOT NULL UNIQUE CHECK (
                      char_length(slug) BETWEEN 1 AND 64
                      AND slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'
                  ),
    name          TEXT NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 200),
    description   TEXT,
    film_title    TEXT,
    country_code  CHAR(2) CHECK (country_code IS NULL OR country_code ~ '^[A-Z]{2}$'),
    geom          GEOGRAPHY(Point, 4326) NOT NULL CHECK (NOT ST_IsEmpty(geom::geometry)),
    thumbnail_url TEXT CHECK (
                      thumbnail_url IS NULL
                      OR (
                          thumbnail_url ~ '^/storage/[a-z0-9][a-z0-9-]{1,61}[a-z0-9]/public/[A-Za-z0-9._-]+(?:/[A-Za-z0-9._-]+)*$'
                          AND thumbnail_url !~ '(?:^|/)\.\.?(?:/|$)'
                          AND char_length(regexp_replace(thumbnail_url, '^/storage/[^/]+/', '')) <= 512
                      )
                  ),
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_locations_geom_gist
    ON locations USING GIST (geom);

CREATE INDEX IF NOT EXISTS idx_locations_created_at_id
    ON locations (created_at DESC, id DESC);

CREATE OR REPLACE TRIGGER trg_locations_updated_at
    BEFORE UPDATE ON locations
    FOR EACH ROW
    EXECUTE FUNCTION set_updated_at();

CREATE TABLE IF NOT EXISTS scenes (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    location_id       UUID NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
    title             TEXT NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 200),
    asset_object_key  TEXT NOT NULL CHECK (
                          asset_object_key ~ '^public/[A-Za-z0-9._-]+(?:/[A-Za-z0-9._-]+)*$'
                          AND asset_object_key !~ '(?:^|/)\.\.?(?:/|$)'
                          AND char_length(asset_object_key) <= 512
                      ),
    asset_url         TEXT NOT NULL CHECK (
                          asset_url ~ '^/storage/[a-z0-9][a-z0-9-]{1,61}[a-z0-9]/public/[A-Za-z0-9._-]+(?:/[A-Za-z0-9._-]+)*$'
                          AND asset_url !~ '(?:^|/)\.\.?(?:/|$)'
                          AND char_length(regexp_replace(asset_url, '^/storage/[^/]+/', '')) <= 512
                      ),
    asset_size_bytes  BIGINT NOT NULL CHECK (asset_size_bytes > 0),
    triangle_count    BIGINT NOT NULL DEFAULT 0 CHECK (triangle_count >= 0),
    bounding_box      JSONB,
    scene_config      JSONB,
    is_published      BOOLEAN NOT NULL DEFAULT TRUE,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_scenes_location_created_at
    ON scenes (location_id, created_at DESC);

CREATE OR REPLACE TRIGGER trg_scenes_updated_at
    BEFORE UPDATE ON scenes
    FOR EACH ROW
    EXECUTE FUNCTION set_updated_at();

CREATE TABLE IF NOT EXISTS jobs (
    id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    location_id        UUID NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
    scene_id           UUID REFERENCES scenes(id) ON DELETE SET NULL,
    status             TEXT NOT NULL DEFAULT 'queued' CHECK (
                           status IN ('queued', 'processing', 'completed', 'failed')
                       ),
    source_object_key  TEXT NOT NULL CHECK (
                           source_object_key ~ '^staging/[A-Za-z0-9._-]+(?:/[A-Za-z0-9._-]+)*$'
                           AND source_object_key !~ '(?:^|/)\.\.?(?:/|$)'
                           AND char_length(source_object_key) <= 512
                       ),
    result_object_key  TEXT CHECK (
                           result_object_key IS NULL
                           OR (
                               result_object_key ~ '^public/[A-Za-z0-9._-]+(?:/[A-Za-z0-9._-]+)*$'
                               AND result_object_key !~ '(?:^|/)\.\.?(?:/|$)'
                               AND char_length(result_object_key) <= 512
                           )
                       ),
    result_asset_url   TEXT CHECK (
                           result_asset_url IS NULL
                           OR (
                               result_asset_url ~ '^/storage/[a-z0-9][a-z0-9-]{1,61}[a-z0-9]/public/[A-Za-z0-9._-]+(?:/[A-Za-z0-9._-]+)*$'
                               AND result_asset_url !~ '(?:^|/)\.\.?(?:/|$)'
                               AND char_length(regexp_replace(result_asset_url, '^/storage/[^/]+/', '')) <= 512
                           )
                       ),
    error_message      TEXT,
    metadata           JSONB,
    attempts           INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_jobs_location_status_created
    ON jobs (location_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_jobs_status_created_asc
    ON jobs (status, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_jobs_scene_id
    ON jobs (scene_id)
    WHERE scene_id IS NOT NULL;

CREATE OR REPLACE TRIGGER trg_jobs_updated_at
    BEFORE UPDATE ON jobs
    FOR EACH ROW
    EXECUTE FUNCTION set_updated_at();
