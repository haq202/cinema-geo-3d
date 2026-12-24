# TASK-046: Rebuild F-Ville 3 GLB with Solid/Louver/Glass Facade, Passable 1F–4F Stairs, Full TTT Interiors, WC & 5 Tree Types
- **Phase:** P7-CR
- **Security Gate:** NONE
- **Target Files:** assets/f-ville-3/generate_fville3_real.py, assets/f-ville-3/f-ville-3-real.glb, assets/f-ville-3/verify_fville3_real.py

## Objective
Rebuild `assets/f-ville-3/f-ville-3-real.glb` from the upgraded KienViet / TTT Architects `footprint.json` with realistic solid/louver/glass facades (zero `#FFFFFF` albedo), 100% passable `1F->4F` staircases with real upper-slab cutouts, distinct G-L-O-B-A-L lobbies & full TTT Architects interiors (including WC Nam/Nữ), Courtyard L Infinity sculpture, 5 instanced tree types, and automated geometric/structural validation.

## Acceptance Criteria
- [ ] **Realistic Facade & 5 Perforated Louver Cores (`assets/f-ville-3/generate_fville3_real.py`):**
  - Read all geometry, elevations (`0.0 / 3.9 / 7.8 / 11.7 / 15.6 / 18.3m`), zones, doorways, cutouts, and landscape definitions strictly from `assets/f-ville-3/footprint.json` (`1:1` metric, `+Y` Up, `1 unit = 1m`, all node scales `[1, 1, 1]`, valid GLB v2 `< 100 MB`, targeting `< 35 MB` and 60fps draw-call/triangle budget).
  - Build realistic non-full-glass facades: cantilevered off-white slab/balcony bands (`#cfd3d6`), solid matte concrete/painted wall piers, recessed dark-framed (`#2f363d`) ribbon glazing (`#46677a`, `roughness = 0.15`), **5 cylindrical/oval cores** clad in beige-grey vertical louvers/perforated panels (`#b8b1a6`), and 3F–4F terraced green roofs with walkways and seating benches.
  - **Strictly forbid pure `#FFFFFF` albedo** on every material (enforce `max(R, G, B) <= 0.88` in sRGB / no pure-white blow-out materials).
- [ ] **Passable `1F -> 4F` Stairs & Real Upper-Slab `stairwell_cutout` Openings:**
  - Construct multi-floor staircases connecting `0.0m -> 3.9m -> 7.8m -> 11.7m` with visible steps, mid-landings, handrails, and smooth ramp `COLLIDER_Stairs` (`slope <= 32°`).
  - Punch **real geometric cutouts (`stairwell_cutout`)** into upper floor slabs and `COLLIDER_Ground`/floor colliders matching 100% of every stair exit, guaranteeing unobstructed vertical headroom `>= 2.4m` so Pochacco walks smoothly from 1F all the way to 4F without hitting an invisible ceiling slab.
- [ ] **Dedicated G-L-O-B-A-L Lobbies & Open Doorways (`75–90°`) for Every Compartment:**
  - Reproduce signature TTT Architects architectural features from `assets/f-ville-3/references/` in every lobby: Sảnh G (13 triangular ceiling light panels, faceted bench, Coder statue), Sảnh VIP 1F–2F (sculptural white helical staircase), Sảnh L (concentric ceiling rings & suspended mirror pebbles), Sảnh O (metallic butterfly cocoon & suspended butterflies), Sảnh B (stepped stair with nested white/brass portal frames), Sảnh A & Reception (vertical oak slats vs matte grey wall, faceted white FPT counter), and SSC (`328 m²` curved slatted screen).
  - Give every compartment (office bays, VIP meeting rooms, Auditorium, VIP Lounge, Co-working, SSC, Guesthouse/Gym/Yoga, Pantries, Canteen 4F, WC Nam/Nữ, and rooftop terrace exits) partition walls, door frames, and door leaves swung open `75–90°` leaving a clear unobstructed opening `>= 1.6m wide x 2.3m high` (zero collider blocking doorway openings).
- [ ] **Detailed TTT Architects Interiors & WC Nam/Nữ:**
  - *Office Bays & Co-working:* dark exposed ceiling, ring LED pendants + central column with hanging swings, white planter cabinets dividing zones, partitioned workstation clusters (`2400×1200mm` desks, PC monitors with stands, keyboards, mice, ergonomic chairs), grey-blue carpet, and colorful poufs.
  - *VIP Lounge & Auditorium (`400 m²`):* circular recessed reflective LED ceiling cove, curved vertical wood-slat bar & buffet counters, bar stools, VIP dining table; double-height tiered stadium Auditorium with stage, LED backdrop, navy-blue seating banks, stepped aisles, and wood acoustic walls.
  - *VIP Meeting Rooms:* curved/long light-oak conference tables, tan leather / navy chairs, wood-slat + grey acoustic panel walls, dual wall screens, and FPT Software logo signage.
  - *Canteen 4F & Pantries:* serving/buffet lines, kitchen cabinetry, sinks, coffee machine/fridge, indoor dining tables/chairs, and rooftop terrace outdoor seating.
  - *Restrooms (WC Nam/Nữ inside circulation cores):* distinct signage, stone vanity counters + mirrors + faucets, partitioned toilet stalls with open/ajar doors + recognizable 3D toilets, urinals, and tiled floor finish.
- [ ] **Courtyard L & 5 Distinct Instanced Tree Types:**
  - Build Courtyard L with its 3-tier concentric stepped green mound + **white Infinity sculpture** at center, plus secondary concentric circular plaza and walkways.
  - Build **5 clearly differentiated tree/foliage types** using batched/instanced geometry for 60fps: (1) multi-tier shade canopy trees, (2) tall palm/columnar trees, (3) trimmed shrubs/hedges, (4) indoor lobby/office potted & planter-cabinet plants, and (5) flower beds/riverside reeds.
- [ ] **Automated Validation (`generate_fville3_real.py` self-check + `assets/f-ville-3/verify_fville3_real.py`):**
  - Verify valid `glTF` v2 header & file size `< 100 MB`.
  - Verify every stair flight connects exact floor elevations `0.0 / 3.9 / 7.8 / 11.7m` with slope `<= 32°` AND that upper floor slabs contain real `stairwell_cutout` clearance (`headroom >= 2.4m`, zero slab triangles obstructing the stair landing column).
  - Verify every compartment doorway opening (`>= 1.6m x 2.3m`) is unobstructed by wall colliders.
  - Verify zero `#FFFFFF` albedo materials, `>= 5` distinct tree types present, Courtyard L white Infinity sculpture present, and exact presence of `SPAWN_POINT`, `COLLIDER_*` (`COLLIDER_Ground`, `COLLIDER_Walls`, `COLLIDER_Stairs`, `COLLIDER_Boundary`), and all `INTERACT_*` nodes (including `INTERACT_elevator_1F..4F` and every G-L-O-B-A-L lobby).
- [ ] **Deterministic Gate verification:**
  - `.venv-ai/bin/python assets/f-ville-3/generate_fville3_real.py && .venv-ai/bin/python assets/f-ville-3/verify_fville3_real.py` exits `0`.
  - `cd apps/web && npm test` exits `0`.
- [ ] **GitHub Issue linkage:** The PR description MUST include `Closes #61`.
