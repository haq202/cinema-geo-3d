# UAT Report — Phase 7 V2 (`P7-CR` Fix & Architectural Upgrade)

- **Date:** 2026-12-24
- **Branch:** `main` (synced with `origin/main`)
- **Location Slug:** `f-ville-3-hoa-lac`
- **Quick Tunnel Viewer URL:** `https://columnists-promoting-reaction-editorial.trycloudflare.com/locations/f-ville-3-hoa-lac`
- **Overall Result:** **PASS (100%)**

---

## 1. GitHub Issues Closure (`P7-CR`)
All 4 Phase 7 V2 issues are verified **`closed`** on `haq202/cinema-geo-3d`:
- `#58` — `[P7-CR] Fix whiteout lighting/bloom, add daytime sky & Aerial Overview camera mode (key O)` (`TASK-043`) — **CLOSED**
- `#59` — `[P7-FIX] Fix BVH anti-clipping (world matrix + InstancedMesh + sub-stepping) & smooth stair climbing` (`TASK-044`) — **CLOSED**
- `#60` — `[P7-CR] Update F-Ville 3 real architectural footprint spec from complete KienViet TTT Architects reference set` (`TASK-045`) — **CLOSED**
- `#61` — `[P7-CR] Rebuild F-Ville 3 GLB with solid/louver/glass facade, passable 1F-4F stairs, full TTT interiors, WC & 5 tree types` (`TASK-046`) — **CLOSED**

---

## 2. Automated Test, Build & Security Gates
- **Web Unit Tests (`cd apps/web && npm test`):** **PASS** — `14/14` test files, `116/116` tests passed.
- **Next.js Production Build (`cd apps/web && npm run build`):** **PASS** — TypeScript, ESLint, and standalone production build exited `0`.
- **E2E & Security Script Suite (`./scripts/test-e2e-scripts.sh`):** **PASS** — `80 passed, 0 failed`.
- **Footprint Validator (`python3 assets/f-ville-3/validate_footprint.py`):** **PASS** (`1F: 7,499.38 m²`, `2F: 6,718.45 m²`, `3F: 5,266.39 m²`, `4F: 1,801.75 m²`; all within `±2%` of TTT Architects targets).
- **GLB Model Verifier (`.venv-ai/bin/python assets/f-ville-3/verify_fville3_real.py`):** **PASS**.

---

## 3. Docker Compose Stack & Network Exposure
- **Command:** `docker compose up --build -d` & `docker compose ps`
- **Health:** **100% Healthy** (`api-server`, `cloudflared`, `gateway`, `minio`, `pipeline-ai`, `postgres`, `recon-worker`, `redis`, `web` all `Up (healthy)`, `minio-init` exited `0`).
- **Host Port Exposure:** **`0` internal ports exposed** (`PORTS` column empty across all services; public access strictly via Cloudflare Quick Tunnel -> `gateway`).
- **Health Ready Endpoint:** `GET /api/v1/health/ready` -> `HTTP 200 OK` (`postgres: ok`, `redis: ok`, `minio: ok`).

---

## 4. Published 3D Model (`f-ville-3-real.glb`) & Storage Verification
- **Upload Endpoint:** `POST /api/v1/locations/f-ville-3-hoa-lac/scenes` -> **`HTTP 201 Created`**
- **Published Scene ID:** `52b680a1-9f76-4538-afba-6ba3ea2c5356` (`is_published: true`, ranked `#1` default scene on `/locations/f-ville-3-hoa-lac`)
- **Storage Asset URL:** `/storage/cinema-assets/public/scenes/52b680a1-9f76-4538-afba-6ba3ea2c5356.glb`
- **Storage Download Check:** **`HTTP 200 OK`**, `4,381,616` bytes (`4.179 MB`), verified `glTF` v2 magic header (`b'glTF'`, version `2`, length `4,381,616`).
- **Viewer SSR Check:** `GET /locations/f-ville-3-hoa-lac` -> **`HTTP 200 OK`**.

---

## 5. Architectural, 3D Asset & Engine Verification Summary
- **Reference Set (`assets/f-ville-3/references/manifest.json`):** **43 unique high-resolution boards** (deduplicated from 75 KienViet article & gallery URLs: `17` lobby, `8` interior, `7` floorplan, `6` exterior, `4` section, `1` courtyard).
- **GLB Geometry & Performance:**
  - File size: **`4.179 MB`** (`4,381,616` bytes, well under `35 MB` target / `100 MB` cap).
  - Triangles: **`136,082` rendered triangles** (`135,362` indexed via Rust `asset-optimizer`), **`103` rendered primitives**, **`44` PBR materials** (zero `#FFFFFF` glare albedo; facade glass ratio `0.46 < 0.70`, solid walls + `#cfd3d6` horizontal balcony bands + recessed `#46677a` ribbon glass + `5` beige-grey `#b8b1a6` perforated louver cores).
  - Metric Bounding Box (`1:1`): `[-110.8, -0.8, -100.8]` to `[110.8, 18.3, 100.8]` m.
- **Passable Multi-Floor Stairs (`0.0 -> 3.9 -> 7.8 -> 11.7 m`):**
  - Verified **`15` stair flights** across **`5` circulation cores** paired with **`15` upper-slab `stairwell_cutout` openings** (`headroom >= 2.4 m`, ramp slope `<= 32°`).
- **G-L-O-B-A-L Lobbies, Doorways & Interiors:**
  - **`7` functional zones** covering all G-L-O-B-A-L lobbies (`Sảnh G`, `Sảnh VIP 1F–2F`, `Sảnh L` & 4-continent Guesthouse, `Sảnh O` & `400 m²` tiered Auditorium, `Sảnh B` & VIP Lounge / Co-working / CXO, `Sảnh A` Reception & `328 m²` SSC, `4F` Canteen & terraced green roofs).
  - **`72` unobstructed compartment doorways** (`>= 1.6 m × 2.3 m` clear opening with 75–90° open doors).
  - **Interiors & WC:** Detailed TTT Architects office bays & Co-working (dark ceiling, ring LEDs, column swings, planter dividers, PC workstations, poufs), VIP Lounge (circular reflective LED cove, curved wood-slat bar & buffet), VIP Meeting rooms, Canteen 4F & Pantries, and **WC Nam/Nữ** inside circulation cores (signage, stone vanities/mirrors/faucets, partitioned stalls with doors, 3D toilets & urinals).
  - **Interactive Nodes:** `SPAWN_POINT` + **`21` `INTERACT_*` nodes** (including `INTERACT_elevator_1F`, `INTERACT_elevator_2F`, `INTERACT_elevator_3F`, `INTERACT_elevator_4F` and all G-L-O-B-A-L lobbies/amenities).
- **Courtyard L & 5 Tree Types:**
  - Verified concentric stepped green mound + **white Infinity sculpture** at Courtyard L center.
  - Verified **`5` distinct instanced tree/foliage types** (`multi_tier_shade`, `tall_palm_columnar`, `trimmed_shrub_hedge`, `indoor_planter_pot`, `riverside_flower_reed` — `29` instances/clusters).
- **Engine Upgrades Confirmed (`apps/web`):**
  - **Anti-Glare Lighting & Bloom Removal:** `UnrealBloomPass` completely removed from `PostProcessing.ts` (direct render by default), `DEFAULT_EXPOSURE = 0.82`, `ACESFilmicToneMapping`, daytime sky `#9ec5e6` + `THREE.FogExp2`, soft `HemisphereLight` & `PCFSoftShadowMap` (`2048×2048`).
  - **Aerial Overview Mode (Key `O`):** `SceneManager.ts` (`KeyO` + `viewer:toggle-overview` + `OVERVIEW_MIN_CAMERA_Y >= 1`) and compact top-right HUD button in `GameHUD.tsx`, preserving Pochacco's walk position/orientation when returning to Walk Mode.
  - **BVH Anti-Clipping & Stair Physics:** `SceneNodeParser.ts` merges `COLLIDER_*` + all solid visible meshes (excluding `NOCOL_*`, `INTERACT_*`, `SPAWN_POINT`, avatar); `PlayerController.ts` uses `updateWorldMatrix(true, false)`, `InstancedMesh` expansion, `MIN_COLLISION_SUBSTEPS = 4`, and `MAX_STEP_UP_HEIGHT = 0.35 m`.
