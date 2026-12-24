# TASK-041: Update `assets/f-ville-3/footprint.json` to Real-World F-Ville 3 Architecture & Campus Spec
- **Phase:** P7-CR
- **Security Gate:** NONE
- **Target Files:** assets/f-ville-3/footprint.json, assets/f-ville-3/validate_footprint.py

## Objective
Replace the legacy figure-8 blockout in `assets/f-ville-3/footprint.json` with a complete, metric `1:1` real-world architectural and landscape specification of FPT F-Ville 3 (`4.4 ha`, `46,240 m²` GFA, organic 4-story terraced green-roof ring, G-L-O-B-A-L zones, interior program, and outdoor campus) accompanied by a deterministic validation script.

## Acceptance Criteria
- [ ] Real-world F-Ville 3 site metrics & 4-story terraced organic ring (`assets/f-ville-3/footprint.json`):
  - Preserve `1:1` metric coordinate system (`+Y` Up, `+X` East, `+Z` South, `1 unit = 1m`, ground at `Y = 0`) and accurate site metadata (`land_area_ha: 4.4`, `total_gfa_m2: 46240`).
  - Define closed, smooth, undulating organic outer & inner courtyard polygons per level (`1F` through `4F`) reflecting terraced green-roof setbacks matching real target areas: `1F: ~7,500 m²`, `2F: ~6,700 m²`, `3F: ~5,300 m²`, and `4F: ~1,750 m²` (Canteen/Sky Pavilion), enclosing a single large central concentric courtyard plus circular/oval vertical circulation cores rising within/adjacent to the courtyard.
  - Define exact floor elevations and heights (`1F` through `4F`) and green roof terrace zones on each setback tier.
- [ ] Full **G-L-O-B-A-L** functional zoning & interior program (`assets/f-ville-3/footprint.json`):
  - Define all **G-L-O-B-A-L** zones with angular/2D footprints, floor assignments, and labels:
    - **G**: Main Lobby (`Sảnh chính G`),
    - **O**: Auditorium (`Hội trường O`, `~400 m²`),
    - **B**: Lounge & Co-working (`B`),
    - **A**: Reception & Offices (`Sảnh lễ tân & văn phòng A`),
    - **L**: Guesthouse / Gym / Amenities (`L`),
    - `2F–3F`: Sky/VIP Lobby plus Open, Floating, and ODC office bays,
    - `4F`: Canteen (`Căng-tin 4F`, `~1,750 m²`).
  - Define curved ring corridors, stair core locations (including walkable 1F->2F stair flights with ramp start/end coordinates), elevator bank cores with per-floor `INTERACT_elevator_*` nodes (`1F`, `2F`, `3F`, `4F`), exterior & interior doorways (open pass-through openings), partitioned **office bays**, **meeting rooms**, **pantries**, and **restrooms (WC)** on explorable floors (`1F–2F`).
- [ ] Outdoor campus & landscape layout (`assets/f-ville-3/footprint.json`):
  - Define curved pedestrian walkways encircling the building and concentric central courtyard rings, tree clusters/rows with size tiers, outdoor recreation & sports zone (court, seating/benches, planters), riverside park & water feature along the campus edge, and explicit walkable campus boundary extents (for `COLLIDER_Boundary` and `PlayerController` Out-of-Bounds Auto-Respawn).
  - Define `spawn_point` (`SPAWN_POINT`) and `interact_points` (`INTERACT_*`) covering G-L-O-B-A-L lobbies, meeting rooms, pantries, outdoor recreation zone, and `INTERACT_elevator_1F` / `INTERACT_elevator_2F` / `INTERACT_elevator_3F` / `INTERACT_elevator_4F`.
- [ ] Deterministic validator (`assets/f-ville-3/validate_footprint.py`, Python 3 standard library only — zero external package assumptions):
  - Validates JSON syntax, required top-level sections, metric bounds, non-empty closed rings with valid winding (outer CCW, inner courtyard CW) and zero degenerate/self-intersecting edges.
  - Verifies computed polygon areas align within reasonable tolerance (`±12%`) of `1F: 7,500 m²`, `2F: 6,700 m²`, `3F: 5,300 m²`, `4F: 1,750 m²` and that upper floors step back inside/within the lower floor envelope cleanly.
  - Verifies all G-L-O-B-A-L zones, Auditorium `400 m²` spec, stair/elevator cores, interior rooms (office bays, meeting rooms, pantries, WC), landscape elements, `SPAWN_POINT`, and `INTERACT_elevator_1F..4F` coordinates lie inside the campus bounds and on valid floor elevations.
- [ ] Deterministic Gate verification: `python3 assets/f-ville-3/validate_footprint.py` exits `0` with a printed area & node audit summary.
- [ ] GitHub Issue linkage: The PR description MUST include `Closes #52`.
