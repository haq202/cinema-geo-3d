# TASK-008: PostgreSQL + PostGIS Initial Schema Migration (`0001_init.sql`)
- **Phase:** P2-CORE
- **Security Gate:** [SECURITY_HITL_REQUIRED]
- **Target Files:** apps/api-server/src/db/migrations/0001_init.sql

## Objective
Create the initial SQLx PostgreSQL 16 + PostGIS 3.4 migration defining the `locations`, `scenes`, and `jobs` tables, spatial GIST indexes, integrity constraints, and `updated_at` triggers.

## Acceptance Criteria
- [ ] Enables `postgis` and `pgcrypto` extensions (`CREATE EXTENSION IF NOT EXISTS`) and creates tables `locations`, `scenes`, and `jobs` with UUID primary keys (`gen_random_uuid()`), `TIMESTAMPTZ` audit columns, and a reusable `set_updated_at()` trigger function attached to all three tables.
- [ ] `locations` stores `slug` (`UNIQUE`, strict lowercase slug `CHECK`), `name`, `description`, `film_title`, `country_code`, `geom GEOGRAPHY(Point, 4326) NOT NULL`, and `thumbnail_url`, indexed with a PostGIS `GIST (geom)` index and pagination index `(created_at DESC, id DESC)`.
- [ ] `scenes` references `locations(id) ON DELETE CASCADE` and stores `title`, `asset_object_key`, relative `asset_url`, `asset_size_bytes > 0`, `triangle_count >= 0`, `bounding_box JSONB`, `scene_config JSONB`, and `is_published`, indexed on `(location_id, created_at DESC)`.
- [ ] `jobs` references `locations(id) ON DELETE CASCADE` and optional `scenes(id) ON DELETE SET NULL`, enforces `status IN ('queued', 'processing', 'completed', 'failed')`, tracks `source_object_key`, `result_object_key`, `result_asset_url`, `error_message`, `metadata JSONB`, and `attempts >= 0`, indexed on `(location_id, status, created_at DESC)` and `(status, created_at ASC)`.
- [ ] Security & Compatibility constraint (`SPEC.md`): Migration uses safe DDL (`IF NOT EXISTS`), zero hardcoded credentials or superuser-only role mutations, is compatible with `sqlx::migrate!("./src/db/migrations")` under `SQLX_OFFLINE=true`, and is verified against a live `postgis/postgis:16-3.4` container via `psql -v ON_ERROR_STOP=1` (testing both clean apply and constraint enforcement).
