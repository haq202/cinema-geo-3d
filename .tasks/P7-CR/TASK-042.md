# TASK-042: Generate & Verify Detailed 1:1 3D F-Ville 3 Real Model (`assets/f-ville-3/f-ville-3-real.glb`)
- **Phase:** P7-CR
- **Security Gate:** NONE
- **Target Files:** assets/f-ville-3/generate_fville3_real.py, assets/f-ville-3/f-ville-3-real.glb, assets/f-ville-3/verify_fville3_real.py

## Objective
Implement a deterministic procedural generator (`assets/f-ville-3/generate_fville3_real.py`) reading `assets/f-ville-3/footprint.json` to build `assets/f-ville-3/f-ville-3-real.glb` at `1:1` metric scale with detailed 4-story terraced organic architecture, explorable `1F–2F` interiors, outdoor campus landscape, full collision/interaction nodes, and automated GLB verification.

## Acceptance Criteria
- [ ] Procedural 1:1 glTF 2.0 Generator (`assets/f-ville-3/generate_fville3_real.py`, runnable via `.venv-ai/bin/python assets/f-ville-3/generate_fville3_real.py`):
  - Reads `assets/f-ville-3/footprint.json` directly (no hardcoded legacy figure-8 coordinates), outputting `assets/f-ville-3/f-ville-3-real.glb` in right-handed `+Y` Up, `1 unit = 1m`, ground at `Y = 0`, all node scales `[1, 1, 1]`, valid GLB v2 `< 100 MB` (target `< 25 MB` for fast streaming).
  - Uses balanced, non-glare high-contrast PBR materials (muted warm/cool off-white concrete & louvers with `baseColor <= 0.85` and `roughness >= 0.72` to avoid white blow-out, subtly reflective blue-tinted curtain glass, rich multi-tone grass/foliage, warm interior wood/slate floors, dark furniture accents) and batches/merges repeated elements by material so draw calls stay low (`<= 120` mesh primitives) and triangle count stays 60fps-friendly (`<= 300,000` triangles).
- [ ] Exterior Architecture:
  - Undulating 4-story organic terraced ring following `footprint.json` (`1F` through `4F`) with horizontal white facade louvers, blue-tinted curtain glass bands, green roof turf + parapet edges on each setback terrace, and white cylindrical/oval vertical circulation cores rising inside/along the central courtyard.
- [ ] Circulation & Interior Detail (Explorable `1F–2F` + Structural `3F–4F`):
  - Curved ring corridors with clear walking height (`>= 3.0m`), open pass-through exterior & interior doorways/frames (no invisible wall blocking doorway openings).
  - Walkable staircases linking `1F` to `2F` paired with smooth ramp collider meshes under `COLLIDER_Stairs`, plus multi-floor elevator shafts/doors with lobby markers on `1F`, `2F`, `3F`, and `4F`.
  - Furnished, visually distinct interior rooms on `1F–2F`:
    - **Office bays** (desks, chairs, monitors/PCs),
    - **Meeting rooms** (conference tables, chairs, wall-mounted large displays),
    - **Pantries** (bar counters, dining tables, fridge & coffee station),
    - **Restrooms (WC)** (cubicle partitions, vanity/sinks, WC signage).
  - Structural `3F` workspaces and `4F` canteen pavilion with accessible elevator lobbies and safety guardrails/colliders.
- [ ] Outdoor Campus Landscape & Collision/Interaction Conventions:
  - Curved pedestrian walkways encircling the building and concentric central courtyard rings, multi-size stylized trees (trunk + layered foliage canopies), outdoor recreation & sports zone (court markings, benches, planters), and riverside park with water plane along the site border.
  - Strictly emits all required P7-CR scene nodes:
    - `SPAWN_POINT` (empty node at exterior arrival forecourt facing Main Lobby G),
    - `COLLIDER_Ground`, `COLLIDER_Walls`, `COLLIDER_Stairs`, and `COLLIDER_Boundary` (perimeter fence/wall collider preventing walking off the terrain edge),
    - `INTERACT_*` nodes covering G-L-O-B-A-L lobbies, Auditorium O, meeting rooms, pantries, outdoor recreation area, and per-floor elevator banks (`INTERACT_elevator_1F`, `INTERACT_elevator_2F`, `INTERACT_elevator_3F`, `INTERACT_elevator_4F`).
- [ ] Automated Verification Suite (`assets/f-ville-3/verify_fville3_real.py`):
  - Validates `assets/f-ville-3/f-ville-3-real.glb`: GLB v2 magic bytes & length, file size `< 100 MB`, exact presence of `SPAWN_POINT`, `COLLIDER_Ground`, `COLLIDER_Walls`, `COLLIDER_Stairs`, `COLLIDER_Boundary`, `INTERACT_elevator_1F..4F`, and G-L-O-B-A-L / interior `INTERACT_*` nodes.
  - Verifies non-zero geometry & triangle/draw-call budgets, `1:1` metric bounding box matching `footprint.json`, `Y >= 0` spawn clearance above ground collider, and material roughness/albedo contrast bounds (zero overly reflective/pure-white glare materials).
- [ ] Deterministic Gate verification:
  - `.venv-ai/bin/python assets/f-ville-3/generate_fville3_real.py && .venv-ai/bin/python assets/f-ville-3/verify_fville3_real.py` exits `0`.
  - Verify `SceneNodeParser` compatibility via existing web test suite: `cd apps/web && npm test` exits `0`.
- [ ] GitHub Issue linkage: The PR description MUST include `Closes #53`.
