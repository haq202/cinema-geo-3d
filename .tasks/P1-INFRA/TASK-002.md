# TASK-002: Environment Variable Template (.env.example)
- **Phase:** P1-INFRA
- **Security Gate:** [SECURITY_HITL_REQUIRED]
- **Target Files:** .env.example

## Objective
Create `.env.example` defining all required environment variables for PostgreSQL/PostGIS, Redis, MinIO/S3, Nginx CORS, Rust services, AI pipeline, and Next.js frontend using safe placeholder values.

## Acceptance Criteria
- [ ] Documents all required variables grouped by service: Postgres/PostGIS (`POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`, `DATABASE_URL`), Redis (`REDIS_URL`), MinIO/S3 (`MINIO_ROOT_USER`, `MINIO_ROOT_PASSWORD`, `S3_ENDPOINT`, `S3_BUCKET`, `S3_REGION`), API/Worker (`API_HOST`, `API_PORT`, `MAX_UPLOAD_BYTES`), AI Pipeline (`AI_PIPELINE_URL`), and Gateway CORS (`CORS_ALLOWED_ORIGIN`).
- [ ] Security constraint (`SPEC.md`): Contains zero real credentials, API keys, or hardcoded production secrets; only clearly marked placeholder values.
- [ ] Scalability constraint (`SPEC.md`): Frontend API configuration uses relative paths (`/api/v1`) with no hardcoded hostnames or ports.
- [ ] Verification: Shell validation confirms every non-comment line is a valid `KEY=VALUE` pair (`set -a && source .env.example && set +a` exits `0`) and `git check-ignore .env.example` confirms the file is not ignored.
