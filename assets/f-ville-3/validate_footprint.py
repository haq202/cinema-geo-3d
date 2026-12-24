#!/usr/bin/env python3
"""Deterministic validator for assets/f-ville-3/footprint.json (Python 3 stdlib only)."""

from __future__ import annotations

import json
import math
import re
import sys
from pathlib import Path
from typing import Any

FOOTPRINT_PATH = Path(__file__).resolve().parent / "footprint.json"

REQUIRED_TOP_LEVEL_KEYS = (
    "name",
    "slug",
    "coordinate_system",
    "ground_size_m",
    "campus_boundary",
    "site_metrics",
    "materials_palette",
    "levels",
    "green_roof_terraces",
    "facade_segmentation",
    "circulation_cores",
    "functional_zones",
    "corridors",
    "stair_cores",
    "elevator_cores",
    "doorways",
    "interior_program",
    "courtyard_l",
    "landscape",
    "spawn_point",
    "interact_points",
)

EXPECTED_ELEVATIONS_M = {
    "basement": -3.9,
    "1F": 0.0,
    "2F": 3.9,
    "3F": 7.8,
    "4F": 11.7,
    "stair_core_tum_thang": 15.6,
    "roof_top": 18.3,
}

EXPECTED_FLOOR_BOUNDS_M = {
    "1F": (0.0, 3.9),
    "2F": (3.9, 7.8),
    "3F": (7.8, 11.7),
    "4F": (11.7, 15.6),
}

TARGET_FLOOR_AREAS_M2 = {
    "1F": 7500.0,
    "2F": 6700.0,
    "3F": 5300.0,
    "4F": 1836.0,
}

AREA_TOLERANCE_RATIO = 0.10
MAX_GLASS_RATIO = 0.70
MAX_STAIR_SLOPE_DEG = 32.0
MIN_STAIRWELL_HEADROOM_M = 2.4
MIN_DOOR_WIDTH_M = 1.6
MIN_DOOR_HEIGHT_M = 2.3
MIN_DOOR_SWING_DEG = 75.0
MAX_DOOR_SWING_DEG = 90.0

REQUIRED_TREE_TYPES = (
    "multi_tier_shade",
    "tall_palm_columnar",
    "trimmed_shrub_hedge",
    "indoor_planter_pot",
    "riverside_flower_reed",
)

REQUIRED_INTERACT_IDS = (
    "INTERACT_elevator_1F",
    "INTERACT_elevator_2F",
    "INTERACT_elevator_3F",
    "INTERACT_elevator_4F",
    "INTERACT_lobby_g",
    "INTERACT_lobby_l",
    "INTERACT_lobby_o",
    "INTERACT_lobby_b",
    "INTERACT_reception_a",
    "INTERACT_auditorium_o",
    "INTERACT_lounge_b",
    "INTERACT_coworking_b",
    "INTERACT_ssc_a",
    "INTERACT_amenities_l",
    "INTERACT_meeting_1f",
    "INTERACT_meeting_2f",
    "INTERACT_pantry_1f",
    "INTERACT_pantry_2f",
    "INTERACT_canteen_4f",
    "INTERACT_courtyard_l",
    "INTERACT_recreation_zone",
)

HEX_COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")


def signed_area_xz(pts: list[list[float]]) -> float:
    total = 0.0
    n = len(pts)
    for i in range(n):
        x1, z1 = pts[i]
        x2, z2 = pts[(i + 1) % n]
        total += x1 * z2 - x2 * z1
    return 0.5 * total


def _orient(a: list[float], b: list[float], c: list[float]) -> float:
    return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])


def _on_segment(a: list[float], b: list[float], c: list[float]) -> bool:
    return (
        min(a[0], b[0]) - 1e-9 <= c[0] <= max(a[0], b[0]) + 1e-9
        and min(a[1], b[1]) - 1e-9 <= c[1] <= max(a[1], b[1]) + 1e-9
    )


def segments_intersect(a1: list[float], a2: list[float], b1: list[float], b2: list[float]) -> bool:
    o1 = _orient(a1, a2, b1)
    o2 = _orient(a1, a2, b2)
    o3 = _orient(b1, b2, a1)
    o4 = _orient(b1, b2, a2)
    if (o1 > 1e-9 and o2 < -1e-9 or o1 < -1e-9 and o2 > 1e-9) and (
        o3 > 1e-9 and o4 < -1e-9 or o3 < -1e-9 and o4 > 1e-9
    ):
        return True
    if abs(o1) <= 1e-9 and _on_segment(a1, a2, b1):
        return True
    if abs(o2) <= 1e-9 and _on_segment(a1, a2, b2):
        return True
    if abs(o3) <= 1e-9 and _on_segment(b1, b2, a1):
        return True
    if abs(o4) <= 1e-9 and _on_segment(b1, b2, a2):
        return True
    return False


def point_in_polygon_xz(pt: list[float], poly: list[list[float]]) -> bool:
    x, z = pt[0], pt[1]
    inside = False
    n = len(poly)
    for i in range(n):
        x1, z1 = poly[i]
        x2, z2 = poly[(i + 1) % n]
        if ((z1 > z) != (z2 > z)) and (x < (x2 - x1) * (z - z1) / (z2 - z1 + 1e-18) + x1):
            inside = not inside
    return inside


def validate_polygon(
    label: str,
    pts: list[list[float]],
    expected_winding: str,
    errors: list[str],
) -> float:
    if not isinstance(pts, list) or len(pts) < 3:
        errors.append(f"{label}: polygon must have at least 3 vertices")
        return 0.0

    n = len(pts)
    for i in range(n):
        p1 = pts[i]
        p2 = pts[(i + 1) % n]
        if len(p1) != 2 or not all(isinstance(v, (int, float)) for v in p1):
            errors.append(f"{label}: invalid vertex at index {i}: {p1}")
            return 0.0
        dist = math.hypot(p2[0] - p1[0], p2[1] - p1[1])
        if dist < 0.01:
            errors.append(f"{label}: degenerate edge {i}->{(i + 1) % n} (length={dist:.4f}m)")

    for i in range(n):
        a1, a2 = pts[i], pts[(i + 1) % n]
        for j in range(i + 2, n):
            if i == 0 and j == n - 1:
                continue
            b1, b2 = pts[j], pts[(j + 1) % n]
            if segments_intersect(a1, a2, b1, b2):
                errors.append(f"{label}: self-intersection between edges {i} and {j}")
                break

    sa = signed_area_xz(pts)
    if expected_winding == "ccw_xz" and sa <= 0:
        errors.append(f"{label}: expected ccw_xz (signed_area > 0), got {sa:.2f}")
    elif expected_winding == "cw_xz" and sa >= 0:
        errors.append(f"{label}: expected cw_xz (signed_area < 0), got {sa:.2f}")

    return abs(sa)


def check_in_campus(
    label: str,
    pos: list[float],
    min_x: float,
    max_x: float,
    min_z: float,
    max_z: float,
    valid_elevations: dict[str, tuple[float, float]],
    floor_code: str | None,
    errors: list[str],
) -> None:
    if len(pos) != 3:
        errors.append(f"{label}: expected 3D [x, y, z] position, got {pos}")
        return
    x, y, z = pos
    if not (min_x <= x <= max_x and min_z <= z <= max_z):
        errors.append(
            f"{label}: XZ ({x}, {z}) outside campus bounds [{min_x}, {max_x}] x [{min_z}, {max_z}]"
        )
    if y < 0.0 or y > 25.0:
        errors.append(f"{label}: Y={y} out of valid building/campus height [0, 25]")
    if floor_code and floor_code in valid_elevations:
        emin, emax = valid_elevations[floor_code]
        if not (emin - 0.05 <= y <= emax + 0.05):
            errors.append(
                f"{label}: Y={y} not within floor {floor_code} elevation [{emin}, {emax}]"
            )


def check_no_pure_white(obj: Any, path: str, errors: list[str]) -> None:
    """Recursively verifies zero #FFFFFF albedo colors exist anywhere in the spec."""
    if isinstance(obj, dict):
        for k, v in obj.items():
            check_no_pure_white(v, f"{path}.{k}", errors)
    elif isinstance(obj, list):
        for idx, item in enumerate(obj):
            check_no_pure_white(item, f"{path}[{idx}]", errors)
    elif isinstance(obj, str):
        if "#ffffff" in obj.lower():
            errors.append(f"{path}: forbidden pure white #FFFFFF color found ({obj})")


def validate_materials_palette(palette: dict[str, Any], errors: list[str]) -> None:
    if not palette.get("forbid_pure_white"):
        errors.append("materials_palette.forbid_pure_white must be true")
    for group in ("exterior", "interior"):
        mats = palette.get(group, {})
        if not mats:
            errors.append(f"materials_palette.{group} must be non-empty")
            continue
        for mname, mat in mats.items():
            hex_val = mat.get("albedo_hex", "")
            if not HEX_COLOR_RE.match(hex_val):
                errors.append(f"materials_palette.{group}.{mname}: invalid albedo_hex '{hex_val}'")
            elif hex_val.lower() == "#ffffff":
                errors.append(f"materials_palette.{group}.{mname}: #FFFFFF albedo is forbidden")
            rough = mat.get("roughness")
            if not isinstance(rough, (int, float)) or not (0.0 <= rough <= 1.0):
                errors.append(f"materials_palette.{group}.{mname}: invalid roughness {rough}")


def validate_facade_segmentation(fseg: dict[str, Any], errors: list[str]) -> None:
    for ratio_key in ("outer_glass_ratio", "courtyard_glass_ratio", "overall_glass_ratio"):
        ratio = fseg.get(ratio_key)
        if not isinstance(ratio, (int, float)) or not (0.0 < ratio < MAX_GLASS_RATIO):
            errors.append(
                f"facade_segmentation.{ratio_key} must be in (0, {MAX_GLASS_RATIO}), got {ratio}"
            )

    floors_seg = fseg.get("floors", {})
    for fcode in ("1F", "2F", "3F", "4F"):
        if fcode not in floors_seg:
            errors.append(f"facade_segmentation.floors missing {fcode}")
            continue
        for side in ("outer_segments", "courtyard_segments"):
            segs = floors_seg[fcode].get(side, [])
            if not segs:
                errors.append(f"facade_segmentation.floors.{fcode}.{side} must be non-empty")
                continue
            total_span = 0.0
            glass_span = 0.0
            types_seen: set[str] = set()
            for seg in segs:
                rng = seg.get("angle_deg_range", [])
                if len(rng) != 2 or rng[1] <= rng[0]:
                    errors.append(f"facade_segmentation.{fcode}.{side}: invalid angle_deg_range {rng}")
                    continue
                span = float(rng[1]) - float(rng[0])
                total_span += span
                stype = seg.get("type", "")
                types_seen.add(stype)
                if stype in ("ribbon_window", "entrance_glazing"):
                    glass_span += span
            if "solid_wall" not in types_seen or "ribbon_window" not in types_seen:
                errors.append(
                    f"facade_segmentation.{fcode}.{side} must separate solid_wall and ribbon_window segments"
                )
            if total_span > 0 and (glass_span / total_span) >= MAX_GLASS_RATIO:
                errors.append(
                    f"facade_segmentation.{fcode}.{side} glass ratio {glass_span / total_span:.2f} >= {MAX_GLASS_RATIO}"
                )


def main() -> int:
    if not FOOTPRINT_PATH.exists():
        print(f"ERROR: Missing {FOOTPRINT_PATH}", file=sys.stderr)
        return 1

    try:
        data = json.loads(FOOTPRINT_PATH.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        print(f"ERROR: Invalid JSON in {FOOTPRINT_PATH}: {exc}", file=sys.stderr)
        return 1

    errors: list[str] = []

    for key in REQUIRED_TOP_LEVEL_KEYS:
        if key not in data:
            errors.append(f"Missing required top-level key: {key}")

    if errors:
        for err in errors:
            print(f"ERROR: {err}", file=sys.stderr)
        return 1

    # 0. Zero #FFFFFF anywhere + PBR materials check
    check_no_pure_white(data, "footprint", errors)
    validate_materials_palette(data["materials_palette"], errors)

    # 1. Coordinate system & site metrics
    cs = data["coordinate_system"]
    if cs.get("scale") != "1:1" or cs.get("units") != "meters":
        errors.append(f"Invalid coordinate_system scale/units: {cs}")
    if cs.get("axes", {}).get("y") != "+Up":
        errors.append(f"Expected +Up Y axis, got {cs.get('axes')}")

    metrics = data["site_metrics"]
    if abs(float(metrics.get("land_area_ha", 0)) - 4.4) > 1e-6:
        errors.append(f"land_area_ha must be 4.4, got {metrics.get('land_area_ha')}")
    if abs(float(metrics.get("total_gfa_m2", 0)) - 46240.0) > 1e-6:
        errors.append(f"total_gfa_m2 must be 46240, got {metrics.get('total_gfa_m2')}")
    if abs(float(metrics.get("floor_to_floor_height_m", 0)) - 3.9) > 1e-6:
        errors.append(f"floor_to_floor_height_m must be 3.9, got {metrics.get('floor_to_floor_height_m')}")

    cb = data["campus_boundary"]
    min_x, min_z = float(cb["min"][0]), float(cb["min"][1])
    max_x, max_z = float(cb["max"][0]), float(cb["max"][1])
    if min_x >= max_x or min_z >= max_z:
        errors.append(f"Invalid campus_boundary: {cb}")

    # 2. Exact elevations & floor polygons/areas/setbacks
    levels = data["levels"]
    if abs(float(levels.get("floor_to_floor_height_m", 0)) - 3.9) > 1e-6:
        errors.append(f"levels.floor_to_floor_height_m must be 3.9, got {levels.get('floor_to_floor_height_m')}")
    if abs(float(levels.get("total_height_m", 0)) - 18.3) > 1e-6:
        errors.append(f"levels.total_height_m must be 18.3, got {levels.get('total_height_m')}")

    elevs = levels.get("elevations_m", {})
    for ek, ev in EXPECTED_ELEVATIONS_M.items():
        if ek not in elevs or abs(float(elevs[ek]) - ev) > 1e-4:
            errors.append(f"levels.elevations_m[{ek}] must be {ev}, got {elevs.get(ek)}")

    floors = levels["floors"]
    if len(floors) != 4:
        errors.append(f"Expected 4 floors, got {len(floors)}")

    floor_elevations: dict[str, tuple[float, float]] = {}
    outer_polys: dict[str, list[list[float]]] = {}
    courtyard_polys: dict[str, list[list[float]]] = {}
    computed_net_areas: dict[str, float] = {}
    cutouts_by_id: dict[str, tuple[str, dict[str, Any]]] = {}

    for floor in floors:
        code = floor["code"]
        emin = float(floor["elevation_min_m"])
        emax = float(floor["elevation_max_m"])
        exp_min, exp_max = EXPECTED_FLOOR_BOUNDS_M[code]
        if abs(emin - exp_min) > 1e-4 or abs(emax - exp_max) > 1e-4:
            errors.append(f"Floor {code}: expected elevations [{exp_min}, {exp_max}], got [{emin}, {emax}]")
        floor_elevations[code] = (emin, emax)

        outer = floor["outer_polygon"]
        outer_pts = outer["vertices_2d"]
        outer_area = validate_polygon(f"{code}.outer_polygon", outer_pts, "ccw_xz", errors)
        outer_polys[code] = outer_pts

        for idx, pt in enumerate(outer_pts):
            if not (min_x <= pt[0] <= max_x and min_z <= pt[1] <= max_z):
                errors.append(f"{code}.outer_polygon[{idx}]={pt} outside campus_boundary")
                break

        cy = floor.get("courtyard_polygon")
        cy_area = 0.0
        if cy is not None:
            cy_pts = cy["vertices_2d"]
            cy_area = validate_polygon(f"{code}.courtyard_polygon", cy_pts, "cw_xz", errors)
            courtyard_polys[code] = cy_pts
            for idx, pt in enumerate(cy_pts):
                if not point_in_polygon_xz(pt, outer_pts):
                    errors.append(f"{code}.courtyard_polygon[{idx}]={pt} not inside outer_polygon")
                    break

        net_area = outer_area - cy_area
        computed_net_areas[code] = net_area
        target = TARGET_FLOOR_AREAS_M2[code]
        diff_ratio = abs(net_area - target) / target
        if diff_ratio > AREA_TOLERANCE_RATIO:
            errors.append(
                f"{code}: net area {net_area:.2f} m2 deviates {diff_ratio * 100:.1f}% from target {target:.2f} m2"
            )

        for cut in floor.get("stairwell_cutouts", []):
            cid = cut["id"]
            cut_poly = cut.get("polygon_2d", [])
            validate_polygon(f"{code}.stairwell_cutout.{cid}", cut_poly, "ccw_xz", errors)
            if float(cut.get("headroom_m", 0)) < MIN_STAIRWELL_HEADROOM_M:
                errors.append(f"{code}.stairwell_cutout.{cid}: headroom_m < {MIN_STAIRWELL_HEADROOM_M}m")
            for idx, pt in enumerate(cut_poly):
                if not point_in_polygon_xz(pt, outer_pts) or (cy is not None and point_in_polygon_xz(pt, cy_pts)):
                    errors.append(f"{code}.stairwell_cutout.{cid}[{idx}]={pt} outside floor slab")
                    break
            cutouts_by_id[cid] = (code, cut)

    for cut in levels.get("rooftop_stairwell_cutouts", []):
        cid = cut["id"]
        validate_polygon(f"rooftop_stairwell_cutout.{cid}", cut.get("polygon_2d", []), "ccw_xz", errors)
        if float(cut.get("headroom_m", 0)) < MIN_STAIRWELL_HEADROOM_M:
            errors.append(f"rooftop_stairwell_cutout.{cid}: headroom_m < {MIN_STAIRWELL_HEADROOM_M}m")
        cutouts_by_id[cid] = (cut.get("floor", "4F"), cut)

    for lower, upper in (("1F", "2F"), ("2F", "3F"), ("3F", "4F")):
        if lower in outer_polys and upper in outer_polys:
            for idx, pt in enumerate(outer_polys[upper]):
                if not point_in_polygon_xz(pt, outer_polys[lower]):
                    errors.append(f"{upper}.outer_polygon[{idx}]={pt} steps outside {lower} envelope")
                    break
                if lower in courtyard_polys and point_in_polygon_xz(pt, courtyard_polys[lower]):
                    errors.append(f"{upper}.outer_polygon[{idx}]={pt} falls inside {lower} courtyard void")
                    break

    # Green roof terraces
    terraces = data["green_roof_terraces"]
    if not terraces:
        errors.append("green_roof_terraces must be non-empty")
    terrace_labels = {int(round(float(t.get("area_m2", 0)))) for t in terraces}
    for req_area in (273, 308, 271, 483):
        if req_area not in terrace_labels:
            errors.append(f"green_roof_terraces missing TTT reference terrace area {req_area} m2")
    for t in terraces:
        validate_polygon(f"green_roof.{t['id']}", t.get("polygon_2d", []), "ccw_xz", errors)

    # 3. Facade segmentation
    validate_facade_segmentation(data["facade_segmentation"], errors)

    # 4. 5 Distinct Circulation & WC Cores protruding into Courtyard L
    circ_cores = data["circulation_cores"]
    if len(circ_cores) != 5:
        errors.append(f"circulation_cores must contain exactly 5 cores, got {len(circ_cores)}")
    cy1_pts = courtyard_polys.get("1F", [])
    for c in circ_cores:
        cid = c["id"]
        cx, _, cz = c["center"]
        check_in_campus(f"circulation_core.{cid}", c["center"], min_x, max_x, min_z, max_z, floor_elevations, "1F", errors)
        if cy1_pts and not point_in_polygon_xz([cx, cz], cy1_pts):
            errors.append(f"circulation_core.{cid}: center ({cx}, {cz}) does not protrude into 1F courtyard")
        cladding = c.get("cladding", {})
        if cladding.get("albedo_hex", "").lower() != "#b8b1a6":
            errors.append(f"circulation_core.{cid}: expected #b8b1a6 louver cladding, got {cladding.get('albedo_hex')}")
        if not c.get("lobes"):
            errors.append(f"circulation_core.{cid}: lobes must be non-empty")
        if int(c.get("elevator_shafts", 0)) < 1:
            errors.append(f"circulation_core.{cid}: elevator_shafts must be >= 1")
        wc = c.get("wc_layout", {})
        if "wc_male" not in wc or "wc_female" not in wc:
            errors.append(f"circulation_core.{cid}: wc_layout must define wc_male and wc_female")

    # 5. G-L-O-B-A-L Functional Zones
    zones = {z["code"]: z for z in data["functional_zones"]}
    for required_code in ("G", "L", "O", "B", "A", "SKY_2F_3F", "CANTEEN_4F"):
        if required_code not in zones:
            errors.append(f"Missing functional zone: {required_code}")
        else:
            z = zones[required_code]
            check_in_campus(
                f"zone.{required_code}",
                z["center"],
                min_x,
                max_x,
                min_z,
                max_z,
                floor_elevations,
                z["floors"][0],
                errors,
            )

    if "O" in zones and abs(float(zones["O"]["area_m2"]) - 400.0) > 1.0:
        errors.append(f"Zone O (Auditorium) must be ~400 m2, got {zones['O']['area_m2']}")

    all_subspace_names = {
        sub["name"]
        for z in data["functional_zones"]
        for sub in z.get("sub_spaces", [])
    }
    for req_sub in (
        "Sảnh chính G",
        "Sảnh phụ L",
        "Sảnh phụ O",
        "Hội trường",
        "Sảnh B",
        "VIP Lounge",
        "Co-working",
        "Sảnh lễ tân",
        "Shared Services Center (SSC)",
    ):
        if req_sub not in all_subspace_names:
            errors.append(f"Missing required G-L-O-B-A-L sub-space: {req_sub}")

    # 6. Multi-floor Stair Cores (1F->4F, slope <= 32 deg, stairwell_cutout containment) & Elevator Cores
    if len(data["stair_cores"]) < 5:
        errors.append(f"Expected >= 5 stair_cores, got {len(data['stair_cores'])}")
    total_flights = 0
    for s in data["stair_cores"]:
        check_in_campus(f"stair.{s['id']}.center", s["center"], min_x, max_x, min_z, max_z, floor_elevations, "1F", errors)
        flights = s.get("flights", [])
        pairs_seen = {(fl["from_floor"], fl["to_floor"]) for fl in flights}
        for req_pair in (("1F", "2F"), ("2F", "3F"), ("3F", "4F")):
            if req_pair not in pairs_seen:
                errors.append(f"stair.{s['id']}: missing multi-floor flight {req_pair[0]}->{req_pair[1]}")
        for fl in flights:
            total_flights += 1
            fid = fl["id"]
            f_from, f_to = fl["from_floor"], fl["to_floor"]
            start, end = fl["start"], fl["end"]
            check_in_campus(f"flight.{fid}.start", start, min_x, max_x, min_z, max_z, floor_elevations, f_from, errors)
            check_in_campus(f"flight.{fid}.end", end, min_x, max_x, min_z, max_z, floor_elevations, f_to, errors)
            rise = end[1] - start[1]
            run = math.hypot(end[0] - start[0], end[2] - start[2])
            if run <= 0.1:
                errors.append(f"flight.{fid}: zero horizontal run")
            else:
                slope_calc = math.degrees(math.atan2(rise, run))
                if slope_calc > MAX_STAIR_SLOPE_DEG + 1e-3:
                    errors.append(f"flight.{fid}: slope {slope_calc:.2f} deg > {MAX_STAIR_SLOPE_DEG} deg")
            if float(fl.get("headroom_m", 0)) < MIN_STAIRWELL_HEADROOM_M:
                errors.append(f"flight.{fid}: headroom_m < {MIN_STAIRWELL_HEADROOM_M}m")
            cid = fl.get("stairwell_cutout_id")
            if cid not in cutouts_by_id:
                errors.append(f"flight.{fid}: missing stairwell_cutout '{cid}'")
            else:
                _, cut = cutouts_by_id[cid]
                cpoly = cut["polygon_2d"]
                if not point_in_polygon_xz([end[0], end[2]], cpoly):
                    errors.append(f"flight.{fid}: stair exit {[end[0], end[2]]} not inside stairwell_cutout '{cid}'")
                if not point_in_polygon_xz([start[0], start[2]], cpoly):
                    errors.append(f"flight.{fid}: stair start {[start[0], start[2]]} not inside stairwell_cutout '{cid}'")

    elevator_interact_ids: set[str] = set()
    for el in data["elevator_cores"]:
        check_in_campus(f"elevator.{el['id']}.center", el["center"], min_x, max_x, min_z, max_z, floor_elevations, "1F", errors)
        for node in el.get("interact_nodes", []):
            elevator_interact_ids.add(node["id"])
            check_in_campus(f"elevator.{node['id']}", node["position"], min_x, max_x, min_z, max_z, floor_elevations, node["floor"], errors)

    for req_elev in ("INTERACT_elevator_1F", "INTERACT_elevator_2F", "INTERACT_elevator_3F", "INTERACT_elevator_4F"):
        if req_elev not in elevator_interact_ids:
            errors.append(f"Missing elevator core interact node: {req_elev}")

    # 7. Doorways (>= 1.6m x 2.3m, 75-90 deg) & Interior Program
    doorways = data["doorways"]
    if not doorways:
        errors.append("doorways must be non-empty")
    door_types_seen: set[str] = set()
    for d in doorways:
        did = d["id"]
        door_types_seen.add(d.get("type", ""))
        check_in_campus(f"doorway.{did}", d["position"], min_x, max_x, min_z, max_z, floor_elevations, d["floor"], errors)
        if float(d.get("width_m", 0)) < MIN_DOOR_WIDTH_M:
            errors.append(f"doorway.{did}: width_m {d.get('width_m')} < {MIN_DOOR_WIDTH_M}m")
        if float(d.get("height_m", 0)) < MIN_DOOR_HEIGHT_M:
            errors.append(f"doorway.{did}: height_m {d.get('height_m')} < {MIN_DOOR_HEIGHT_M}m")
        swing = float(d.get("swing_angle_deg", 0))
        if not (MIN_DOOR_SWING_DEG <= swing <= MAX_DOOR_SWING_DEG):
            errors.append(f"doorway.{did}: swing_angle_deg {swing} not in [{MIN_DOOR_SWING_DEG}, {MAX_DOOR_SWING_DEG}]")
    for req_dtype in ("exterior", "interior", "restroom", "rooftop_exit"):
        if req_dtype not in door_types_seen:
            errors.append(f"doorways missing category '{req_dtype}'")

    prog = data["interior_program"]
    for category in ("office_bays", "meeting_rooms", "pantries", "restrooms"):
        items = prog.get(category, [])
        if not items:
            errors.append(f"interior_program.{category} must be non-empty")
        for item in items:
            check_in_campus(
                f"interior_program.{category}.{item['id']}",
                item["center"],
                min_x,
                max_x,
                min_z,
                max_z,
                floor_elevations,
                item["floor"],
                errors,
            )

    # 8. Courtyard L & Outdoor Landscape (>= 5 distinct tree types)
    cyl = data["courtyard_l"]
    mound = cyl.get("primary_mound", {})
    if int(mound.get("tiers", 0)) < 3:
        errors.append(f"courtyard_l.primary_mound.tiers must be >= 3, got {mound.get('tiers')}")
    mc = mound.get("center", [])
    check_in_campus("courtyard_l.primary_mound.center", mc, min_x, max_x, min_z, max_z, floor_elevations, "1F", errors)
    if cy1_pts and len(mc) == 3 and not point_in_polygon_xz([mc[0], mc[2]], cy1_pts):
        errors.append("courtyard_l.primary_mound.center not inside 1F courtyard")
    inf = mound.get("infinity_sculpture", {})
    if float(inf.get("height_m", 0)) <= 0 or not HEX_COLOR_RE.match(inf.get("albedo_hex", "")):
        errors.append(f"courtyard_l.primary_mound.infinity_sculpture invalid: {inf}")

    land = data["landscape"]
    if not land.get("walkways") or not land.get("trees"):
        errors.append("landscape.walkways and landscape.trees must be non-empty")

    tree_types = land.get("tree_types", {})
    if len(tree_types) < 5:
        errors.append(f"landscape.tree_types must define >= 5 types, got {len(tree_types)}")
    for req_tt in REQUIRED_TREE_TYPES:
        if req_tt not in tree_types:
            errors.append(f"landscape.tree_types missing '{req_tt}'")

    used_tree_types: set[str] = set()
    for idx, t in enumerate(land.get("trees", [])):
        tt = t.get("tree_type")
        if tt not in tree_types:
            errors.append(f"landscape.trees[{idx}]: unknown tree_type '{tt}'")
        else:
            used_tree_types.add(tt)
        check_in_campus(f"landscape.trees[{idx}]", t["position"], min_x, max_x, min_z, max_z, floor_elevations, None, errors)

    for req_tt in REQUIRED_TREE_TYPES:
        if req_tt not in used_tree_types:
            errors.append(f"landscape.trees has zero instances of '{req_tt}'")

    rec = land.get("recreation_zone", {})
    if not rec.get("court"):
        errors.append("landscape.recreation_zone.court missing")
    else:
        check_in_campus("landscape.recreation_zone.court", rec["court"]["center"], min_x, max_x, min_z, max_z, floor_elevations, None, errors)

    riv = land.get("riverside_park", {})
    if not riv.get("water_feature"):
        errors.append("landscape.riverside_park.water_feature missing")
    else:
        check_in_campus("landscape.riverside_park.water_feature", riv["water_feature"]["center"], min_x, max_x, min_z, max_z, floor_elevations, None, errors)

    # 9. SPAWN_POINT & INTERACT_*
    sp = data["spawn_point"]
    if sp.get("node_name") != "SPAWN_POINT":
        errors.append(f"spawn_point.node_name must be SPAWN_POINT, got {sp.get('node_name')}")
    check_in_campus("SPAWN_POINT", sp["position"], min_x, max_x, min_z, max_z, floor_elevations, "1F", errors)

    interact_by_id = {pt["id"]: pt for pt in data["interact_points"]}
    for pt in data["interact_points"]:
        if not pt["id"].startswith("INTERACT_"):
            errors.append(f"Interact point id must start with INTERACT_: {pt['id']}")
        check_in_campus(
            pt["id"],
            pt["position"],
            min_x,
            max_x,
            min_z,
            max_z,
            floor_elevations,
            pt.get("floor"),
            errors,
        )

    for req_id in REQUIRED_INTERACT_IDS:
        if req_id not in interact_by_id:
            errors.append(f"Missing required interact point: {req_id}")

    if errors:
        print(f"VALIDATION FAILED ({len(errors)} error(s)):", file=sys.stderr)
        for err in errors:
            print(f"  - {err}", file=sys.stderr)
        return 1

    print("F-Ville 3 Footprint Validation PASSED")
    print(
        f"  Site: {metrics['land_area_ha']} ha | Total GFA: {metrics['total_gfa_m2']:.0f} m2 "
        f"| Floor Height: {levels['floor_to_floor_height_m']} m | Roof Top: +{elevs['roof_top']} m"
    )
    for code in ("1F", "2F", "3F", "4F"):
        area = computed_net_areas[code]
        target = TARGET_FLOOR_AREAS_M2[code]
        diff_pct = (area - target) / target * 100.0
        print(f"  {code}: {area:.2f} m2 (target {target:.0f} m2, diff {diff_pct:+.2f}%)")
    print(
        f"  Cores: {len(circ_cores)} perforated cores | Stair flights: {total_flights} (1F->4F) "
        f"| Cutouts: {len(cutouts_by_id)} | Doorways: {len(doorways)}"
    )
    print(
        f"  Facade glass ratio: {data['facade_segmentation']['overall_glass_ratio']:.2f} (< {MAX_GLASS_RATIO}) "
        f"| Tree types: {len(used_tree_types)} ({len(land['trees'])} trees) "
        f"| Nodes: SPAWN_POINT + {len(interact_by_id)} INTERACT_*"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
