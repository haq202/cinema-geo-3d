#!/usr/bin/env python3
"""Deterministic validator for assets/f-ville-3/footprint.json (stdlib only)."""

from __future__ import annotations

import json
import math
import sys
from pathlib import Path

FOOTPRINT_PATH = Path(__file__).resolve().parent / "footprint.json"

REQUIRED_TOP_LEVEL_KEYS = (
    "name",
    "slug",
    "coordinate_system",
    "ground_size_m",
    "campus_boundary",
    "site_metrics",
    "levels",
    "green_roof_terraces",
    "functional_zones",
    "corridors",
    "stair_cores",
    "elevator_cores",
    "doorways",
    "interior_program",
    "landscape",
    "spawn_point",
    "interact_points",
)

TARGET_FLOOR_AREAS_M2 = {
    "1F": 7500.0,
    "2F": 6700.0,
    "3F": 5300.0,
    "4F": 1750.0,
}

AREA_TOLERANCE_RATIO = 0.12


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

    cb = data["campus_boundary"]
    min_x, min_z = float(cb["min"][0]), float(cb["min"][1])
    max_x, max_z = float(cb["max"][0]), float(cb["max"][1])
    if min_x >= max_x or min_z >= max_z:
        errors.append(f"Invalid campus_boundary: {cb}")

    # 2. Floors, polygons, areas, and setbacks
    floors = data["levels"]["floors"]
    if len(floors) != 4:
        errors.append(f"Expected 4 floors, got {len(floors)}")

    floor_elevations: dict[str, tuple[float, float]] = {}
    outer_polys: dict[str, list[list[float]]] = {}
    courtyard_polys: dict[str, list[list[float]]] = {}
    computed_net_areas: dict[str, float] = {}

    for floor in floors:
        code = floor["code"]
        emin = float(floor["elevation_min_m"])
        emax = float(floor["elevation_max_m"])
        if emax <= emin:
            errors.append(f"Floor {code}: elevation_max_m <= elevation_min_m")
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

    # Verify upper floor setbacks sit inside lower floor envelopes
    for lower, upper in (("1F", "2F"), ("2F", "3F"), ("3F", "4F")):
        if lower in outer_polys and upper in outer_polys:
            for idx, pt in enumerate(outer_polys[upper]):
                if not point_in_polygon_xz(pt, outer_polys[lower]):
                    errors.append(f"{upper}.outer_polygon[{idx}]={pt} steps outside {lower} envelope")
                    break
                if lower in courtyard_polys and point_in_polygon_xz(pt, courtyard_polys[lower]):
                    errors.append(f"{upper}.outer_polygon[{idx}]={pt} falls inside {lower} courtyard void")
                    break

    # 3. G-L-O-B-A-L Functional Zones
    zones = {z["code"]: z for z in data["functional_zones"]}
    for required_code in ("G", "O", "B", "A", "L", "SKY_2F_3F", "CANTEEN_4F"):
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

    # 4. Stair & Elevator Cores
    if not data["stair_cores"]:
        errors.append("stair_cores must be non-empty")
    walkable_stairs = [s for s in data["stair_cores"] if s.get("walkable_1f_to_2f")]
    if not walkable_stairs:
        errors.append("At least one stair_core must define walkable_1f_to_2f ramp coordinates")
    for s in data["stair_cores"]:
        check_in_campus(f"stair.{s['id']}.center", s["center"], min_x, max_x, min_z, max_z, floor_elevations, "1F", errors)
        check_in_campus(f"stair.{s['id']}.ramp_start", s["ramp_start"], min_x, max_x, min_z, max_z, floor_elevations, "1F", errors)
        check_in_campus(f"stair.{s['id']}.ramp_end", s["ramp_end"], min_x, max_x, min_z, max_z, floor_elevations, "2F", errors)

    elevator_interact_ids: set[str] = set()
    for el in data["elevator_cores"]:
        check_in_campus(f"elevator.{el['id']}.center", el["center"], min_x, max_x, min_z, max_z, floor_elevations, "1F", errors)
        for node in el.get("interact_nodes", []):
            elevator_interact_ids.add(node["id"])
            check_in_campus(f"elevator.{node['id']}", node["position"], min_x, max_x, min_z, max_z, floor_elevations, node["floor"], errors)

    for req_elev in ("INTERACT_elevator_1F", "INTERACT_elevator_2F", "INTERACT_elevator_3F", "INTERACT_elevator_4F"):
        if req_elev not in elevator_interact_ids:
            errors.append(f"Missing elevator core interact node: {req_elev}")

    # 5. Doorways & Interior Program (1F-2F)
    if not data["doorways"]:
        errors.append("doorways must be non-empty")
    for d in data["doorways"]:
        check_in_campus(f"doorway.{d['id']}", d["position"], min_x, max_x, min_z, max_z, floor_elevations, d["floor"], errors)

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

    # 6. Landscape
    land = data["landscape"]
    if not land.get("walkways") or not land.get("trees"):
        errors.append("landscape.walkways and landscape.trees must be non-empty")
    for idx, t in enumerate(land.get("trees", [])):
        check_in_campus(f"landscape.trees[{idx}]", t["position"], min_x, max_x, min_z, max_z, floor_elevations, None, errors)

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

    # 7. SPAWN_POINT & INTERACT_*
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

    for req_elev in ("INTERACT_elevator_1F", "INTERACT_elevator_2F", "INTERACT_elevator_3F", "INTERACT_elevator_4F"):
        if req_elev not in interact_by_id:
            errors.append(f"Missing {req_elev} in interact_points")

    if errors:
        print(f"VALIDATION FAILED ({len(errors)} error(s)):", file=sys.stderr)
        for err in errors:
            print(f"  - {err}", file=sys.stderr)
        return 1

    print("F-Ville 3 Footprint Validation PASSED")
    print(f"  Site: {metrics['land_area_ha']} ha | Total GFA: {metrics['total_gfa_m2']:.0f} m2")
    for code in ("1F", "2F", "3F", "4F"):
        area = computed_net_areas[code]
        target = TARGET_FLOOR_AREAS_M2[code]
        diff_pct = (area - target) / target * 100.0
        print(f"  {code}: {area:.2f} m2 (target {target:.0f} m2, diff {diff_pct:+.2f}%)")
    print(
        f"  Nodes: SPAWN_POINT + {len(interact_by_id)} INTERACT_* "
        f"| Zones: {len(zones)} | Stair cores: {len(data['stair_cores'])} "
        f"| Elevator cores: {len(data['elevator_cores'])} | Trees: {len(land['trees'])}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
