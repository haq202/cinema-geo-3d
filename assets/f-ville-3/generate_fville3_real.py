#!/usr/bin/env python3
"""Procedural 1:1 glTF 2.0 (.glb) real-world generator for FPT F-Ville 3 (Hoa Lac).

Calibrated strictly against `assets/f-ville-3/footprint.json` (KienViet / TTT Architects
43-board archive):
  - 1:1 metric scale (+Y Up, 1 unit = 1m, ground at Y = 0, all node scales = [1, 1, 1])
  - Exact floor elevations: 1F (0.0m), 2F (3.9m), 3F (7.8m), 4F (11.7m),
    tum thang (15.6m), roof top (18.3m)
  - Non-full-glass facade segmentation: cantilevered #cfd3d6 slab bands, solid
    #c4c7c9 walls, recessed #2f363d framed #46677a ribbon glazing (roughness = 0.15),
    horizontal #d6d9dc louvers, and 5 multi-lobe #b8b1a6 perforated-louver cores
  - Strictly zero #FFFFFF albedo on every material (max sRGB channel <= 0.88)
  - Passable 1F->4F staircases across all 5 cores with real upper-slab
    `stairwell_cutout` openings (headroom >= 2.4m), arrival landings, and guardrails
  - Dedicated G-L-O-B-A-L lobbies, full TTT Architects interiors, WC Nam/Nu in all
    cores, and 75-90 deg open doorways (>= 1.6m x 2.3m unobstructed)
  - Courtyard L 3-tier green mound + white Infinity sculpture + 5 instanced tree types
  - Required P7-CR scene nodes (`SPAWN_POINT`, `COLLIDER_Ground`, `COLLIDER_Walls`,
    `COLLIDER_Stairs`, `COLLIDER_Boundary`, `INTERACT_*`)

Outputs `assets/f-ville-3/f-ville-3-real.glb`.
"""

from __future__ import annotations

import json
import math
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable, Sequence

import numpy as np
import pygltflib
import trimesh

SCRIPT_DIR = Path(__file__).resolve().parent
FOOTPRINT_PATH = SCRIPT_DIR / "footprint.json"
OUTPUT_GLB_PATH = SCRIPT_DIR / "f-ville-3-real.glb"

EPS = 1e-7
SLAB_THICKNESS_M = 0.35
MAX_SRGB_ALBEDO = 0.875
Point2D = tuple[float, float]


@dataclass(frozen=True)
class DoorOpening:
    """2D oriented doorway cutout applied to facades, partition walls, and colliders."""

    id: str
    center_x: float
    center_z: float
    normal_x: float
    normal_z: float
    half_width: float
    half_depth: float
    y_min: float
    y_top: float


# ---------------------------------------------------------------------------
# Color & PBR Utilities (Strictly Zero #FFFFFF)
# ---------------------------------------------------------------------------


def hex_to_linear_rgba(hex_str: str, opacity: float = 1.0) -> list[float]:
    """Converts #RRGGBB hex to linear RGB + alpha, clamping sRGB channels <= 0.875."""
    s = hex_str.lstrip("#")
    r_s = min(MAX_SRGB_ALBEDO, int(s[0:2], 16) / 255.0)
    g_s = min(MAX_SRGB_ALBEDO, int(s[2:4], 16) / 255.0)
    b_s = min(MAX_SRGB_ALBEDO, int(s[4:6], 16) / 255.0)

    def _lin(c: float) -> float:
        return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4

    return [round(_lin(r_s), 5), round(_lin(g_s), 5), round(_lin(b_s), 5), float(opacity)]


# ---------------------------------------------------------------------------
# 2D Polygon, Cutout Clipping & Segment Geometry Helpers (x, z plane)
# ---------------------------------------------------------------------------


def signed_area_xz(pts: Sequence[Point2D]) -> float:
    n = len(pts)
    return 0.5 * sum(
        pts[i][0] * pts[(i + 1) % n][1] - pts[(i + 1) % n][0] * pts[i][1]
        for i in range(n)
    )


def ensure_ccw(pts: Sequence[Point2D]) -> list[Point2D]:
    return list(pts) if signed_area_xz(pts) > 0 else list(reversed(pts))


def ensure_cw(pts: Sequence[Point2D]) -> list[Point2D]:
    return list(pts) if signed_area_xz(pts) < 0 else list(reversed(pts))


def dedupe_ring(pts: Sequence[Point2D], tol: float = 1e-4) -> list[Point2D]:
    out: list[Point2D] = []
    for x, z in pts:
        if not out or math.hypot(x - out[-1][0], z - out[-1][1]) > tol:
            out.append((float(x), float(z)))
    if len(out) > 1 and math.hypot(out[0][0] - out[-1][0], out[0][1] - out[-1][1]) <= tol:
        out.pop()
    return out


def offset_polygon_ccw(pts_ccw: Sequence[Point2D], inward_dist: float) -> list[Point2D]:
    """Offsets a smooth CCW polygon inward by `inward_dist` (negative = outward)."""
    n = len(pts_ccw)
    res: list[Point2D] = []
    for i in range(n):
        p_prev = pts_ccw[(i - 1) % n]
        p_curr = pts_ccw[i]
        p_next = pts_ccw[(i + 1) % n]

        e1 = (p_curr[0] - p_prev[0], p_curr[1] - p_prev[1])
        e2 = (p_next[0] - p_curr[0], p_next[1] - p_curr[1])
        l1 = math.hypot(*e1) or 1.0
        l2 = math.hypot(*e2) or 1.0
        n1 = (-e1[1] / l1, e1[0] / l1)
        n2 = (-e2[1] / l2, e2[0] / l2)

        nx, nz = n1[0] + n2[0], n1[1] + n2[1]
        nl = math.hypot(nx, nz)
        if nl < EPS:
            bx, bz = n1
            scale = 1.0
        else:
            bx, bz = nx / nl, nz / nl
            dot = max(0.35, bx * n1[0] + bz * n1[1])
            scale = 1.0 / dot
        res.append((p_curr[0] + bx * inward_dist * scale, p_curr[1] + bz * inward_dist * scale))
    return res


def point_in_tri_xz(p: Point2D, a: Point2D, b: Point2D, c: Point2D) -> bool:
    def sign(p1: Point2D, p2: Point2D, p3: Point2D) -> float:
        return (p1[0] - p3[0]) * (p2[1] - p3[1]) - (p2[0] - p3[0]) * (p1[1] - p3[1])

    d1 = sign(p, a, b)
    d2 = sign(p, b, c)
    d3 = sign(p, c, a)
    has_neg = (d1 < -1e-9) or (d2 < -1e-9) or (d3 < -1e-9)
    has_pos = (d1 > 1e-9) or (d2 > 1e-9) or (d3 > 1e-9)
    return not (has_neg and has_pos)


def point_in_poly_xz(pt: Point2D, poly: Sequence[Point2D]) -> bool:
    x, z = pt
    inside = False
    n = len(poly)
    for i in range(n):
        x1, z1 = poly[i]
        x2, z2 = poly[(i + 1) % n]
        if ((z1 > z) != (z2 > z)) and (x < (x2 - x1) * (z - z1) / (z2 - z1 + 1e-18) + x1):
            inside = not inside
    return inside


def seg_intersect_proper(a: Point2D, b: Point2D, c: Point2D, d: Point2D) -> bool:
    def cross(u: Point2D, v: Point2D, w: Point2D) -> float:
        return (v[0] - u[0]) * (w[1] - u[1]) - (v[1] - u[1]) * (w[0] - u[0])

    c1, c2 = cross(a, b, c), cross(a, b, d)
    c3, c4 = cross(c, d, a), cross(c, d, b)
    return (c1 * c2 < -1e-9) and (c3 * c4 < -1e-9)


def bridge_holes_ccw(
    outer_ring: Sequence[Point2D], holes: Sequence[Sequence[Point2D]]
) -> list[Point2D]:
    """Bridges CW holes into a CCW outer ring to produce a single simple CCW polygon."""
    poly = ensure_ccw(dedupe_ring(outer_ring))
    sorted_holes = sorted(
        [ensure_cw(dedupe_ring(h)) for h in holes],
        key=lambda h: max(p[0] for p in h),
        reverse=True,
    )
    for hole in sorted_holes:
        m_idx = max(range(len(hole)), key=lambda i: (hole[i][0], -hole[i][1]))
        m_pt = hole[m_idx]
        best_v = None
        best_dist = 1e18
        for vi, v_pt in enumerate(poly):
            if v_pt[0] < m_pt[0] - 1e-9:
                continue
            ok = True
            for i in range(len(poly)):
                if vi in (i, (i + 1) % len(poly)):
                    continue
                if seg_intersect_proper(m_pt, v_pt, poly[i], poly[(i + 1) % len(poly)]):
                    ok = False
                    break
            if ok:
                for i in range(len(hole)):
                    if m_idx in (i, (i + 1) % len(hole)):
                        continue
                    if seg_intersect_proper(m_pt, v_pt, hole[i], hole[(i + 1) % len(hole)]):
                        ok = False
                        break
            if ok:
                d = math.hypot(v_pt[0] - m_pt[0], v_pt[1] - m_pt[1])
                if d < best_dist:
                    best_dist = d
                    best_v = vi
        if best_v is None:
            raise RuntimeError("Failed to find bridge vertex for hole cutout")
        hole_reordered = hole[m_idx:] + hole[:m_idx]
        poly = (
            poly[: best_v + 1]
            + hole_reordered
            + [hole_reordered[0], poly[best_v]]
            + poly[best_v + 1 :]
        )
    return poly


def ear_clip_ccw(poly_pts: Sequence[Point2D]) -> list[tuple[int, int, int]]:
    """Ear-clipping triangulation of a simple CCW polygon in (x, z)."""
    indices = list(range(len(poly_pts)))
    tris: list[tuple[int, int, int]] = []
    guard = 0
    while len(indices) > 3 and guard < 60000:
        guard += 1
        found = False
        m = len(indices)
        for k in range(m):
            i0 = indices[(k - 1) % m]
            i1 = indices[k]
            i2 = indices[(k + 1) % m]
            a, b, c = poly_pts[i0], poly_pts[i1], poly_pts[i2]
            cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
            if cross <= 1e-8:
                continue
            inside = False
            for j in indices:
                if j in (i0, i1, i2):
                    continue
                p = poly_pts[j]
                if p == a or p == b or p == c:
                    continue
                if point_in_tri_xz(p, a, b, c):
                    inside = True
                    break
            if not inside:
                tris.append((i0, i1, i2))
                indices.pop(k)
                found = True
                break
        if not found:
            raise RuntimeError(f"Ear clipping stalled with {len(indices)} vertices remaining")
    if len(indices) == 3:
        tris.append((indices[0], indices[1], indices[2]))
    return tris


def _clip_poly_halfplane(
    poly: Sequence[Point2D],
    a: Point2D,
    b: Point2D,
    keep_left: bool,
) -> list[Point2D]:
    """Clips a 2D polygon against line a->b. Left side has cross(a, b, p) >= 0."""
    if len(poly) < 3:
        return []
    dx = b[0] - a[0]
    dz = b[1] - a[1]
    sign = 1.0 if keep_left else -1.0

    def sd(p: Point2D) -> float:
        return sign * (dx * (p[1] - a[1]) - dz * (p[0] - a[0]))

    out: list[Point2D] = []
    n = len(poly)
    for i in range(n):
        p0 = poly[i]
        p1 = poly[(i + 1) % n]
        d0 = sd(p0)
        d1 = sd(p1)
        in0 = d0 >= -1e-7
        in1 = d1 >= -1e-7
        if in0 and in1:
            out.append(p1)
        elif in0 and not in1:
            t = d0 / (d0 - d1 + 1e-18)
            out.append((p0[0] + t * (p1[0] - p0[0]), p0[1] + t * (p1[1] - p0[1])))
        elif not in0 and in1:
            t = d0 / (d0 - d1 + 1e-18)
            out.append((p0[0] + t * (p1[0] - p0[0]), p0[1] + t * (p1[1] - p0[1])))
            out.append(p1)
    return dedupe_ring(out, tol=1e-5)


def subtract_convex_poly_from_tris(
    tris_2d: Sequence[tuple[Point2D, Point2D, Point2D]],
    convex_ccw: Sequence[Point2D],
) -> list[tuple[Point2D, Point2D, Point2D]]:
    """Subtracts a convex CCW polygon from a list of 2D CCW triangles cleanly."""
    cut_edges = [(convex_ccw[i], convex_ccw[(i + 1) % len(convex_ccw)]) for i in range(len(convex_ccw))]
    cxs = [p[0] for p in convex_ccw]
    czs = [p[1] for p in convex_ccw]
    c_min_x, c_max_x = min(cxs) - 1e-4, max(cxs) + 1e-4
    c_min_z, c_max_z = min(czs) - 1e-4, max(czs) + 1e-4

    out_tris: list[tuple[Point2D, Point2D, Point2D]] = []
    for tri in tris_2d:
        txs = (tri[0][0], tri[1][0], tri[2][0])
        tzs = (tri[0][1], tri[1][1], tri[2][1])
        if max(txs) < c_min_x or min(txs) > c_max_x or max(tzs) < c_min_z or min(tzs) > c_max_z:
            out_tris.append(tri)
            continue

        rem: list[Point2D] = list(tri)
        for ea, eb in cut_edges:
            if len(rem) < 3:
                break
            outside_piece = _clip_poly_halfplane(rem, ea, eb, keep_left=False)
            if len(outside_piece) >= 3 and abs(signed_area_xz(outside_piece)) > 1e-5:
                outside_ccw = ensure_ccw(outside_piece)
                for k in range(1, len(outside_ccw) - 1):
                    t_new = (outside_ccw[0], outside_ccw[k], outside_ccw[k + 1])
                    if abs(signed_area_xz(t_new)) > 1e-6:
                        out_tris.append(t_new)
            rem = _clip_poly_halfplane(rem, ea, eb, keep_left=True)
    return out_tris


def _clip_1d_slab(a: float, b: float, limit: float) -> tuple[float, float] | None:
    if abs(b) < 1e-9:
        return (0.0, 1.0) if abs(a) <= limit else None
    t1 = (-limit - a) / b
    t2 = (limit - a) / b
    lo, hi = (t1, t2) if t1 <= t2 else (t2, t1)
    lo = max(0.0, lo)
    hi = min(1.0, hi)
    return (lo, hi) if hi - lo > 1e-5 else None


def split_segment_by_openings(
    p0: Point2D,
    p1: Point2D,
    openings: Sequence[DoorOpening],
    y0: float,
    y1: float,
) -> tuple[list[tuple[float, float]], list[tuple[float, float, float]]]:
    """Splits segment t in [0, 1] into solid intervals and doorway lintel intervals."""
    dx = p1[0] - p0[0]
    dz = p1[1] - p0[1]
    cuts: list[tuple[float, float, float]] = []

    for op in openings:
        if op.y_top <= y0 + 0.05 or op.y_min >= y1 - 0.05:
            continue
        nl = math.hypot(op.normal_x, op.normal_z) or 1.0
        nx, nz = op.normal_x / nl, op.normal_z / nl
        tx, tz = -nz, nx
        rx = p0[0] - op.center_x
        rz = p0[1] - op.center_z

        iv_n = _clip_1d_slab(rx * nx + rz * nz, dx * nx + dz * nz, op.half_depth)
        if iv_n is None:
            continue
        iv_t = _clip_1d_slab(rx * tx + rz * tz, dx * tx + dz * tz, op.half_width)
        if iv_t is None:
            continue

        lo = max(iv_n[0], iv_t[0])
        hi = min(iv_n[1], iv_t[1])
        if hi - lo > 1e-4:
            cuts.append((lo, hi, op.y_top))

    if not cuts:
        return [(0.0, 1.0)], []

    cuts.sort(key=lambda c: c[0])
    merged_cuts: list[tuple[float, float, float]] = []
    for lo, hi, y_top in cuts:
        if merged_cuts and lo <= merged_cuts[-1][1] + 1e-4:
            prev_lo, prev_hi, prev_y = merged_cuts[-1]
            merged_cuts[-1] = (prev_lo, max(prev_hi, hi), max(prev_y, y_top))
        else:
            merged_cuts.append((lo, hi, y_top))

    solids: list[tuple[float, float]] = []
    cursor = 0.0
    for lo, hi, _ in merged_cuts:
        if lo - cursor > 1e-4:
            solids.append((cursor, lo))
        cursor = max(cursor, hi)
    if 1.0 - cursor > 1e-4:
        solids.append((cursor, 1.0))

    return solids, merged_cuts


# ---------------------------------------------------------------------------
# 3D Mesh Builders (+Y Up, Right-Handed glTF 2.0)
# ---------------------------------------------------------------------------


def extrude_tris_to_slab(
    outer_ring: Sequence[Point2D],
    holes: Sequence[Sequence[Point2D]],
    convex_cutouts: Sequence[Sequence[Point2D]],
    y_min: float,
    y_max: float,
) -> trimesh.Trimesh:
    """Extrudes a footprint with optional holes & arbitrary convex cutouts into a 3D slab."""
    outer_ccw = ensure_ccw(dedupe_ring(outer_ring))
    holes_cw = [ensure_cw(dedupe_ring(h)) for h in holes]
    merged = bridge_holes_ccw(outer_ccw, holes_cw) if holes_cw else outer_ccw
    raw_tris = ear_clip_ccw(merged)
    tris_2d: list[tuple[Point2D, Point2D, Point2D]] = [
        (merged[a], merged[b], merged[c]) for a, b, c in raw_tris
    ]

    cutouts_ccw = [ensure_ccw(dedupe_ring(q)) for q in convex_cutouts]
    for q in cutouts_ccw:
        tris_2d = subtract_convex_poly_from_tris(tris_2d, q)

    vertices: list[list[float]] = []
    faces: list[list[int]] = []

    for a, b, c in tris_2d:
        idx = len(vertices)
        vertices.extend(
            [
                [a[0], y_max, a[1]],
                [b[0], y_max, b[1]],
                [c[0], y_max, c[1]],
                [a[0], y_min, a[1]],
                [b[0], y_min, b[1]],
                [c[0], y_min, c[1]],
            ]
        )
        faces.append([idx, idx + 2, idx + 1])
        faces.append([idx + 3, idx + 4, idx + 5])

    # Boundary side faces on outer ring, holes, and cutout edges
    for ring in [outer_ccw, *holes_cw]:
        m = len(ring)
        for i in range(m):
            x0, z0 = ring[i]
            x1, z1 = ring[(i + 1) % m]
            idx = len(vertices)
            vertices.extend(
                [[x0, y_min, z0], [x1, y_min, z1], [x1, y_max, z1], [x0, y_max, z0]]
            )
            faces.append([idx, idx + 2, idx + 1])
            faces.append([idx, idx + 3, idx + 2])

    for q in cutouts_ccw:
        q_cw = ensure_cw(q)
        m = len(q_cw)
        for i in range(m):
            x0, z0 = q_cw[i]
            x1, z1 = q_cw[(i + 1) % m]
            # Only add wall if midpoint is actually inside outer & outside holes
            mx, mz = 0.5 * (x0 + x1), 0.5 * (z0 + z1)
            if point_in_poly_xz((mx, mz), outer_ccw) and not any(
                point_in_poly_xz((mx, mz), h) for h in holes_cw
            ):
                idx = len(vertices)
                vertices.extend(
                    [[x0, y_min, z0], [x1, y_min, z1], [x1, y_max, z1], [x0, y_max, z0]]
                )
                faces.append([idx, idx + 2, idx + 1])
                faces.append([idx, idx + 3, idx + 2])

    if not faces:
        return trimesh.Trimesh(vertices=np.zeros((0, 3), dtype=np.float32), faces=np.zeros((0, 3), dtype=np.uint32))

    return trimesh.Trimesh(
        vertices=np.asarray(vertices, dtype=np.float32),
        faces=np.asarray(faces, dtype=np.uint32),
        process=False,
    )


def make_box(x0: float, x1: float, y0: float, y1: float, z0: float, z1: float) -> trimesh.Trimesh:
    if x1 < x0:
        x0, x1 = x1, x0
    if y1 < y0:
        y0, y1 = y1, y0
    if z1 < z0:
        z0, z1 = z1, z0
    box = trimesh.creation.box(
        extents=(max(x1 - x0, 1e-4), max(y1 - y0, 1e-4), max(z1 - z0, 1e-4))
    )
    box.apply_translation(((x0 + x1) * 0.5, (y0 + y1) * 0.5, (z0 + z1) * 0.5))
    return box


def make_oriented_box(
    cx: float,
    cz: float,
    y0: float,
    y1: float,
    length_x: float,
    depth_z: float,
    yaw_rad: float = 0.0,
) -> trimesh.Trimesh:
    box = trimesh.creation.box(
        extents=(max(length_x, 1e-4), max(y1 - y0, 1e-4), max(depth_z, 1e-4))
    )
    if abs(yaw_rad) > 1e-6:
        box.apply_transform(trimesh.transformations.rotation_matrix(yaw_rad, [0.0, 1.0, 0.0]))
    box.apply_translation((cx, (y0 + y1) * 0.5, cz))
    return box


def make_wall_segment(
    p0: Point2D,
    p1: Point2D,
    y0: float,
    y1: float,
    thickness: float,
    overlap: float = 0.06,
) -> trimesh.Trimesh:
    dx = p1[0] - p0[0]
    dz = p1[1] - p0[1]
    length = math.hypot(dx, dz)
    if length < 1e-4:
        return make_box(p0[0], p0[0] + 0.01, y0, y1, p0[1], p0[1] + 0.01)
    yaw = math.atan2(-dz, dx)
    cx = (p0[0] + p1[0]) * 0.5
    cz = (p0[1] + p1[1]) * 0.5
    return make_oriented_box(cx, cz, y0, y1, length + overlap, thickness, yaw)


def make_cylinder_y(
    cx: float,
    cz: float,
    y0: float,
    y1: float,
    radius: float,
    segments: int = 16,
) -> trimesh.Trimesh:
    cyl = trimesh.creation.cylinder(radius=radius, height=max(y1 - y0, 1e-4), sections=segments)
    cyl.apply_transform(trimesh.transformations.rotation_matrix(math.pi * 0.5, [1.0, 0.0, 0.0]))
    cyl.apply_translation((cx, (y0 + y1) * 0.5, cz))
    return cyl


def make_cone_y(
    cx: float,
    cz: float,
    y0: float,
    y1: float,
    radius: float,
    segments: int = 10,
) -> trimesh.Trimesh:
    cone = trimesh.creation.cone(radius=radius, height=max(y1 - y0, 1e-4), sections=segments)
    cone.apply_transform(trimesh.transformations.rotation_matrix(-math.pi * 0.5, [1.0, 0.0, 0.0]))
    cone.apply_translation((cx, y0, cz))
    return cone


def make_icosphere(cx: float, cy: float, cz: float, radius: float, subdivisions: int = 1) -> trimesh.Trimesh:
    sph = trimesh.creation.icosphere(subdivisions=subdivisions, radius=radius)
    sph.apply_translation((cx, cy, cz))
    return sph


def make_ring_band(
    cx: float,
    cz: float,
    r_in: float,
    r_out: float,
    y0: float,
    y1: float,
    segments: int = 48,
) -> trimesh.Trimesh:
    outer_pts = [
        (cx + r_out * math.cos(2.0 * math.pi * i / segments), cz - r_out * math.sin(2.0 * math.pi * i / segments))
        for i in range(segments)
    ]
    inner_pts = [
        (cx + r_in * math.cos(2.0 * math.pi * i / segments), cz - r_in * math.sin(2.0 * math.pi * i / segments))
        for i in range(segments)
    ]
    return extrude_tris_to_slab(outer_pts, [inner_pts], [], y0, y1)


def make_tube_sweep(
    points: Sequence[tuple[float, float, float]],
    radius: float,
    radial_segments: int = 8,
    closed: bool = False,
) -> trimesh.Trimesh:
    """Sweeps a circular cross-section along a 3D polyline."""
    pts = [np.asarray(p, dtype=np.float64) for p in points]
    n = len(pts)
    if n < 2:
        return make_box(0, 0.01, 0, 0.01, 0, 0.01)

    rings: list[list[np.ndarray]] = []
    up = np.array([0.0, 1.0, 0.0])
    alt = np.array([0.0, 0.0, 1.0])

    for i in range(n):
        if closed:
            t = pts[(i + 1) % n] - pts[(i - 1) % n]
        elif i == 0:
            t = pts[1] - pts[0]
        elif i == n - 1:
            t = pts[-1] - pts[-2]
        else:
            t = pts[i + 1] - pts[i - 1]
        tl = np.linalg.norm(t)
        t = t / tl if tl > 1e-8 else np.array([1.0, 0.0, 0.0])
        ref = up if abs(np.dot(t, up)) < 0.92 else alt
        b1 = np.cross(t, ref)
        b1 /= np.linalg.norm(b1) + 1e-9
        b2 = np.cross(t, b1)
        ring = []
        for k in range(radial_segments):
            ang = 2.0 * math.pi * k / radial_segments
            offset = (math.cos(ang) * b1 + math.sin(ang) * b2) * radius
            ring.append(pts[i] + offset)
        rings.append(ring)

    verts: list[np.ndarray] = []
    for ring in rings:
        verts.extend(ring)

    faces: list[list[int]] = []
    seg_count = n if closed else n - 1
    for i in range(seg_count):
        i_next = (i + 1) % n
        b0 = i * radial_segments
        b1 = i_next * radial_segments
        for k in range(radial_segments):
            k_next = (k + 1) % radial_segments
            faces.append([b0 + k, b1 + k, b1 + k_next])
            faces.append([b0 + k, b1 + k_next, b0 + k_next])

    return trimesh.Trimesh(
        vertices=np.asarray(verts, dtype=np.float32),
        faces=np.asarray(faces, dtype=np.uint32),
        process=False,
    )


def concat_meshes(parts: Iterable[trimesh.Trimesh]) -> trimesh.Trimesh:
    part_list = [p for p in parts if p is not None and len(p.faces) > 0]
    if not part_list:
        raise ValueError("Cannot concatenate empty mesh list")
    return trimesh.util.concatenate(part_list)


# ---------------------------------------------------------------------------
# glTF 2.0 Direct GLB Assembly
# ---------------------------------------------------------------------------


def _pad4(data: bytes, fill: bytes = b"\x00") -> bytes:
    rem = len(data) % 4
    return data if rem == 0 else data + fill * (4 - rem)


class GlbBuilder:
    """Assembles a clean, self-contained glTF 2.0 binary (.glb) container."""

    def __init__(self) -> None:
        self.gltf = pygltflib.GLTF2(
            asset=pygltflib.Asset(version="2.0", generator="cinema-geo-3d/generate_fville3_real.py"),
            scene=0,
            scenes=[pygltflib.Scene(name="F_Ville_3_Real_Scene", nodes=[])],
            nodes=[],
            meshes=[],
            materials=[],
            accessors=[],
            bufferViews=[],
            buffers=[],
        )
        self._bin = bytearray()
        self.material_indices: dict[str, int] = {}

    def add_material(
        self,
        name: str,
        base_color: list[float],
        metallic: float,
        roughness: float,
        alpha_mode: str = "OPAQUE",
        alpha_cutoff: float | None = None,
        double_sided: bool = False,
    ) -> int:
        mat = pygltflib.Material(
            name=name,
            pbrMetallicRoughness=pygltflib.PbrMetallicRoughness(
                baseColorFactor=base_color,
                metallicFactor=metallic,
                roughnessFactor=roughness,
            ),
            alphaMode=alpha_mode,
            alphaCutoff=alpha_cutoff,
            doubleSided=double_sided,
        )
        self.gltf.materials.append(mat)
        idx = len(self.gltf.materials) - 1
        self.material_indices[name] = idx
        return idx

    def _append_buffer(self, raw: bytes, target: int) -> int:
        while len(self._bin) % 4 != 0:
            self._bin.append(0)
        offset = len(self._bin)
        self._bin.extend(raw)
        bv = pygltflib.BufferView(
            buffer=0,
            byteOffset=offset,
            byteLength=len(raw),
            target=target,
        )
        self.gltf.bufferViews.append(bv)
        return len(self.gltf.bufferViews) - 1

    def _add_primitive(self, mesh: trimesh.Trimesh, material_idx: int) -> pygltflib.Primitive:
        verts = np.asarray(mesh.vertices, dtype=np.float32)
        faces_2d = np.asarray(mesh.faces, dtype=np.uint32)
        faces = faces_2d.reshape(-1)

        v0 = verts[faces_2d[:, 0]]
        v1 = verts[faces_2d[:, 1]]
        v2 = verts[faces_2d[:, 2]]
        face_normals = np.cross(v1 - v0, v2 - v0)
        norms = np.zeros_like(verts, dtype=np.float32)
        np.add.at(norms, faces_2d[:, 0], face_normals)
        np.add.at(norms, faces_2d[:, 1], face_normals)
        np.add.at(norms, faces_2d[:, 2], face_normals)

        lens = np.linalg.norm(norms, axis=1, keepdims=True)
        lens = np.where(lens < 1e-8, 1.0, lens)
        norms = (norms / lens).astype(np.float32)

        pos_bv = self._append_buffer(verts.tobytes(), pygltflib.ARRAY_BUFFER)
        nrm_bv = self._append_buffer(norms.tobytes(), pygltflib.ARRAY_BUFFER)

        use_u16 = int(verts.shape[0]) <= 65535
        idx_arr = faces.astype(np.uint16 if use_u16 else np.uint32)
        idx_ctype = pygltflib.UNSIGNED_SHORT if use_u16 else pygltflib.UNSIGNED_INT
        idx_bv = self._append_buffer(idx_arr.tobytes(), pygltflib.ELEMENT_ARRAY_BUFFER)

        vmin = verts.min(axis=0).astype(float).tolist()
        vmax = verts.max(axis=0).astype(float).tolist()

        pos_acc = len(self.gltf.accessors)
        self.gltf.accessors.append(
            pygltflib.Accessor(
                bufferView=pos_bv,
                componentType=pygltflib.FLOAT,
                count=int(verts.shape[0]),
                type=pygltflib.VEC3,
                min=vmin,
                max=vmax,
            )
        )
        nrm_acc = len(self.gltf.accessors)
        self.gltf.accessors.append(
            pygltflib.Accessor(
                bufferView=nrm_bv,
                componentType=pygltflib.FLOAT,
                count=int(norms.shape[0]),
                type=pygltflib.VEC3,
            )
        )
        idx_acc = len(self.gltf.accessors)
        self.gltf.accessors.append(
            pygltflib.Accessor(
                bufferView=idx_bv,
                componentType=idx_ctype,
                count=int(idx_arr.shape[0]),
                type=pygltflib.SCALAR,
                min=[int(idx_arr.min())],
                max=[int(idx_arr.max())],
            )
        )

        return pygltflib.Primitive(
            attributes=pygltflib.Attributes(POSITION=pos_acc, NORMAL=nrm_acc),
            indices=idx_acc,
            material=material_idx,
            mode=pygltflib.TRIANGLES,
        )

    def create_mesh(self, name: str, primitives: Sequence[tuple[trimesh.Trimesh, int]]) -> int:
        gl_prims = [self._add_primitive(m, mat_id) for m, mat_id in primitives]
        self.gltf.meshes.append(pygltflib.Mesh(name=name, primitives=gl_prims))
        return len(self.gltf.meshes) - 1

    def add_node_with_mesh(
        self,
        name: str,
        mesh_idx: int,
        translation: list[float] | None = None,
        rotation: list[float] | None = None,
    ) -> int:
        node = pygltflib.Node(
            name=name,
            mesh=mesh_idx,
            translation=translation or [0.0, 0.0, 0.0],
            rotation=rotation or [0.0, 0.0, 0.0, 1.0],
            scale=[1.0, 1.0, 1.0],
        )
        self.gltf.nodes.append(node)
        node_idx = len(self.gltf.nodes) - 1
        self.gltf.scenes[0].nodes.append(node_idx)
        return node_idx

    def add_mesh_node(
        self,
        name: str,
        primitives: Sequence[tuple[trimesh.Trimesh, int]],
        translation: list[float] | None = None,
        rotation: list[float] | None = None,
    ) -> int:
        mesh_idx = self.create_mesh(name, primitives)
        return self.add_node_with_mesh(name, mesh_idx, translation, rotation)

    def add_empty_node(
        self,
        name: str,
        translation: list[float],
        rotation: list[float],
    ) -> int:
        node = pygltflib.Node(
            name=name,
            translation=translation,
            rotation=rotation,
            scale=[1.0, 1.0, 1.0],
        )
        self.gltf.nodes.append(node)
        node_idx = len(self.gltf.nodes) - 1
        self.gltf.scenes[0].nodes.append(node_idx)
        return node_idx

    def save_glb(self, path: Path) -> bytes:
        bin_padded = _pad4(bytes(self._bin), b"\x00")
        self.gltf.buffers = [pygltflib.Buffer(byteLength=len(bin_padded))]
        self.gltf.set_binary_blob(bin_padded)
        glb_bytes = b"".join(self.gltf.save_to_bytes())
        path.write_bytes(glb_bytes)
        return glb_bytes


class MaterialBucket:
    """Accumulates trimesh parts by material name so draw calls stay low."""

    def __init__(self) -> None:
        self.parts: dict[str, list[trimesh.Trimesh]] = {}

    def add(self, mat_name: str, mesh: trimesh.Trimesh) -> None:
        if len(mesh.faces) > 0:
            self.parts.setdefault(mat_name, []).append(mesh)

    def to_primitives(self, builder: GlbBuilder) -> list[tuple[trimesh.Trimesh, int]]:
        return [
            (concat_meshes(meshes), builder.material_indices[mat_name])
            for mat_name, meshes in self.parts.items()
            if meshes
        ]


# ---------------------------------------------------------------------------
# Materials Registry (Derived from footprint.json materials_palette)
# ---------------------------------------------------------------------------


def build_materials(builder: GlbBuilder, footprint: dict) -> None:
    """Registers non-glare PBR materials directly from footprint.json (zero #FFFFFF)."""
    ext_pal = footprint["materials_palette"]["exterior"]
    int_pal = footprint["materials_palette"]["interior"]

    # Exterior palette
    sb = ext_pal["cantilevered_slab_band"]
    builder.add_material("Mat_Slab_Band", hex_to_linear_rgba(sb["albedo_hex"]), sb["metalness"], sb["roughness"])

    sw = ext_pal["solid_concrete_wall"]
    builder.add_material("Mat_Concrete", hex_to_linear_rgba(sw["albedo_hex"]), sw["metalness"], sw["roughness"])

    wf = ext_pal["ribbon_window_frame"]
    builder.add_material("Mat_Mullion_Slate", hex_to_linear_rgba(wf["albedo_hex"]), wf["metalness"], wf["roughness"])

    wg = ext_pal["ribbon_window_glass"]
    builder.add_material(
        "Mat_Glass_Curtain",
        hex_to_linear_rgba(wg["albedo_hex"], wg.get("opacity", 0.58)),
        wg["metalness"],
        wg["roughness"],
        alpha_mode="BLEND",
        double_sided=True,
    )

    hl = ext_pal["horizontal_louver"]
    builder.add_material("Mat_Louver_Horiz", hex_to_linear_rgba(hl["albedo_hex"]), hl["metalness"], hl["roughness"])

    pc = ext_pal["perforated_core_cladding"]
    builder.add_material("Mat_Core_Perforated", hex_to_linear_rgba(pc["albedo_hex"]), pc["metalness"], pc["roughness"])

    gr = ext_pal["green_roof_turf"]
    builder.add_material("Mat_GreenRoof", hex_to_linear_rgba(gr["albedo_hex"]), gr["metalness"], gr["roughness"])

    inf = ext_pal["infinity_sculpture"]
    builder.add_material("Mat_Infinity_Sculpture", hex_to_linear_rgba(inf["albedo_hex"]), inf["metalness"], inf["roughness"])

    # Interior palette
    for m_key, mat_name in (
        ("terrazzo_warm", "Mat_Floor_Terrazzo"),
        ("carpet_tile_grey", "Mat_Carpet_Grey"),
        ("carpet_accent_blue", "Mat_Carpet_Blue"),
        ("light_oak_slat", "Mat_Wood_Warm"),
        ("matte_grey_panel", "Mat_Wall_Interior"),
        ("off_white_gypsum", "Mat_OffWhite_Gypsum"),
        ("brushed_champagne_metal", "Mat_Champagne_Metal"),
        ("anodized_black_frame", "Mat_Dark_Accent"),
        ("acoustic_felt_grey", "Mat_Acoustic_Grey"),
        ("auditorium_navy_fabric", "Mat_Auditorium_Navy"),
        ("tan_leather_chair", "Mat_Tan_Leather"),
        ("marble_veined_stone", "Mat_Marble_Stone"),
    ):
        spec = int_pal[m_key]
        builder.add_material(
            mat_name,
            hex_to_linear_rgba(spec["albedo_hex"]),
            spec["metalness"],
            spec["roughness"],
        )

    # Interior accents & signage
    builder.add_material("Mat_Screen_Display", hex_to_linear_rgba("#2d6da3"), 0.12, 0.35)
    builder.add_material("Mat_LED_Warm", hex_to_linear_rgba("#ded6be"), 0.05, 0.40)
    builder.add_material("Mat_WC_Tile", hex_to_linear_rgba("#90a5b0"), 0.02, 0.68)
    builder.add_material("Mat_WC_Sign_Male", hex_to_linear_rgba("#255787"), 0.10, 0.45)
    builder.add_material("Mat_WC_Sign_Female", hex_to_linear_rgba("#a8485c"), 0.10, 0.45)
    builder.add_material("Mat_Pouf_Coral", hex_to_linear_rgba("#c85d47"), 0.0, 0.85)
    builder.add_material("Mat_Pouf_Amber", hex_to_linear_rgba("#cf953e"), 0.0, 0.85)
    builder.add_material("Mat_Pouf_Teal", hex_to_linear_rgba("#3b7f7e"), 0.0, 0.85)

    # Landscape & 5 distinct tree types
    builder.add_material("Mat_Ground_Asphalt", hex_to_linear_rgba("#3d424a"), 0.0, 0.88)
    builder.add_material("Mat_Walkway_Stone", hex_to_linear_rgba("#9e998e"), 0.0, 0.84)
    builder.add_material("Mat_Grass_Lawn", hex_to_linear_rgba("#4b783e"), 0.0, 0.90)
    builder.add_material("Mat_Water", hex_to_linear_rgba("#235c7a", 0.86), 0.10, 0.28, alpha_mode="BLEND")
    builder.add_material("Mat_Court_Surface", hex_to_linear_rgba("#8f4536"), 0.0, 0.80)
    builder.add_material("Mat_Court_Lines", hex_to_linear_rgba("#cfd3d6"), 0.0, 0.78)

    tt = footprint["landscape"]["tree_types"]
    builder.add_material("Mat_Bark_Shade", hex_to_linear_rgba(tt["multi_tier_shade"]["trunk_hex"]), 0.0, 0.90)
    builder.add_material("Mat_Foliage_Shade", hex_to_linear_rgba(tt["multi_tier_shade"]["foliage_hex"]), 0.0, 0.85)
    builder.add_material("Mat_Bark_Palm", hex_to_linear_rgba(tt["tall_palm_columnar"]["trunk_hex"]), 0.0, 0.88)
    builder.add_material("Mat_Foliage_Palm", hex_to_linear_rgba(tt["tall_palm_columnar"]["foliage_hex"]), 0.0, 0.84)
    builder.add_material("Mat_Foliage_Shrub", hex_to_linear_rgba(tt["trimmed_shrub_hedge"]["foliage_hex"]), 0.0, 0.88)
    builder.add_material("Mat_Foliage_Indoor", hex_to_linear_rgba(tt["indoor_planter_pot"]["foliage_hex"]), 0.0, 0.84)
    builder.add_material("Mat_Pot_Ceramic", hex_to_linear_rgba(tt["indoor_planter_pot"]["pot_hex"]), 0.05, 0.55)
    builder.add_material("Mat_Foliage_Reed", hex_to_linear_rgba(tt["riverside_flower_reed"]["foliage_hex"]), 0.0, 0.86)
    builder.add_material("Mat_Blossom_Pink", hex_to_linear_rgba(tt["riverside_flower_reed"]["blossom_hex"]), 0.0, 0.78)

    builder.add_material(
        "Mat_Collider_Invisible",
        [0.0, 0.0, 0.0, 0.0],
        0.0,
        1.0,
        alpha_mode="MASK",
        alpha_cutoff=0.5,
    )


# ---------------------------------------------------------------------------
# Doorway & Clear-Zone Helpers
# ---------------------------------------------------------------------------


def collect_door_openings(footprint: dict) -> dict[str, list[DoorOpening]]:
    """Collects all 72 doorways grouped by floor."""
    by_floor: dict[str, list[DoorOpening]] = {"1F": [], "2F": [], "3F": [], "4F": []}
    for dw in footprint["doorways"]:
        fl = dw["floor"]
        dx, dy, dz = float(dw["position"][0]), float(dw["position"][1]), float(dw["position"][2])
        nx, _, nz = float(dw["normal"][0]), float(dw["normal"][1]), float(dw["normal"][2])
        w = float(dw["width_m"])
        h = float(dw["height_m"])
        dtype = dw["type"]
        half_depth = 1.9 if dtype in ("exterior", "courtyard_portal", "rooftop_exit") else 0.85
        by_floor.setdefault(fl, []).append(
            DoorOpening(
                id=dw["id"],
                center_x=dx,
                center_z=dz,
                normal_x=nx,
                normal_z=nz,
                half_width=w * 0.5 + 0.08,
                half_depth=half_depth,
                y_min=dy,
                y_top=dy + h,
            )
        )
    return by_floor


def is_near_doorway_or_cutout(
    x: float,
    z: float,
    floor: str,
    footprint: dict,
    door_margin: float = 1.6,
    interact_margin: float = 1.25,
) -> bool:
    """Checks whether (x, z) is too close to a doorway, stairwell cutout, or INTERACT_*."""
    for dw in footprint["doorways"]:
        if dw["floor"] != floor:
            continue
        dx, _, dz = dw["position"]
        if math.hypot(x - dx, z - dz) < dw["width_m"] * 0.5 + door_margin:
            return True

    for fl_obj in footprint["levels"]["floors"]:
        if fl_obj["code"] != floor:
            continue
        for cut in fl_obj.get("stairwell_cutouts", []):
            poly = cut["polygon_2d"]
            xs = [p[0] for p in poly]
            zs = [p[1] for p in poly]
            if min(xs) - 0.8 <= x <= max(xs) + 0.8 and min(zs) - 0.8 <= z <= max(zs) + 0.8:
                return True

    for pt in footprint["interact_points"]:
        if pt.get("floor") != floor:
            continue
        if math.hypot(x - pt["position"][0], z - pt["position"][2]) < interact_margin:
            return True

    return False


# ---------------------------------------------------------------------------
# Campus Landscape, Courtyard L & 5 Instanced Tree Types
# ---------------------------------------------------------------------------


def _build_infinity_sculpture(cx: float, cy: float, cz: float, width_m: float, height_m: float) -> trimesh.Trimesh:
    """Builds the signature white Infinity (∞) sculpture at Courtyard L center."""
    parts: list[trimesh.Trimesh] = []
    # Low plinth keeping center arch walkable
    parts.append(make_cylinder_y(cx - 1.25, cz, cy, cy + 0.35, 0.38, segments=12))
    parts.append(make_cylinder_y(cx + 1.25, cz, cy, cy + 0.35, 0.38, segments=12))

    # Swept 3D figure-8 lemniscate rising vertically in X-Y with subtle Z weave
    pts: list[tuple[float, float, float]] = []
    steps = 64
    a = width_m * 0.52
    b_y = (height_m - 0.55) * 0.48
    y_center = cy + 0.45 + b_y
    for i in range(steps):
        t = 2.0 * math.pi * i / steps
        denom = 1.0 + math.sin(t) ** 2
        lx = a * math.cos(t) / denom * 1.12
        ly = y_center + b_y * (math.sin(t) * math.cos(t) * 2.0 / denom) + 0.35 * abs(math.sin(t))
        lz = 0.28 * math.sin(t)
        pts.append((cx + lx, ly, cz + lz))

    parts.append(make_tube_sweep(pts, radius=0.22, radial_segments=10, closed=True))
    return concat_meshes(parts)


def build_tree_type_meshes(
    footprint: dict,
    col_walls: list[trimesh.Trimesh],
) -> dict[str, MaterialBucket]:
    """Builds 5 clearly differentiated batched/instanced tree & foliage types."""
    buckets: dict[str, MaterialBucket] = {
        "multi_tier_shade": MaterialBucket(),
        "tall_palm_columnar": MaterialBucket(),
        "trimmed_shrub_hedge": MaterialBucket(),
        "indoor_planter_pot": MaterialBucket(),
        "riverside_flower_reed": MaterialBucket(),
    }

    for t in footprint["landscape"]["trees"]:
        ttype = t["tree_type"]
        tx, ty, tz = float(t["position"][0]), float(t["position"][1]), float(t["position"][2])
        h = float(t["height_m"])
        r = float(t["canopy_radius_m"])
        b = buckets[ttype]

        if ttype == "multi_tier_shade":
            trunk_h = h * 0.46
            trunk_r = max(0.20, r * 0.10)
            trunk = make_cylinder_y(tx, tz, ty, ty + trunk_h, trunk_r, segments=8)
            b.add("Mat_Bark_Shade", trunk)
            col_walls.append(make_cylinder_y(tx, tz, ty, ty + 2.4, trunk_r + 0.08, segments=8))
            # 3 stacked canopy tiers
            b.add("Mat_Foliage_Shade", make_icosphere(tx, ty + trunk_h + r * 0.35, tz, r * 0.92, subdivisions=1))
            b.add("Mat_Foliage_Shade", make_icosphere(tx + r * 0.24, ty + trunk_h + r * 0.72, tz - r * 0.18, r * 0.70, subdivisions=1))
            b.add("Mat_Foliage_Shade", make_icosphere(tx - r * 0.22, ty + trunk_h + r * 0.95, tz + r * 0.16, r * 0.54, subdivisions=1))

        elif ttype == "tall_palm_columnar":
            trunk_h = h * 0.78
            trunk = make_cylinder_y(tx, tz, ty, ty + trunk_h, 0.22, segments=8)
            b.add("Mat_Bark_Palm", trunk)
            col_walls.append(make_cylinder_y(tx, tz, ty, ty + 2.4, 0.26, segments=8))
            # 8 radiating arched palm fronds
            top_y = ty + trunk_h
            for fi in range(8):
                ang = 2.0 * math.pi * fi / 8.0
                fx = tx + math.cos(ang) * (r * 0.65)
                fz = tz + math.sin(ang) * (r * 0.65)
                frond = make_oriented_box(fx, fz, top_y - 0.18, top_y + 0.25, r * 1.15, 0.42, -ang)
                b.add("Mat_Foliage_Palm", frond)
            b.add("Mat_Foliage_Palm", make_icosphere(tx, top_y + 0.35, tz, 0.65, subdivisions=1))

        elif ttype == "trimmed_shrub_hedge":
            # Sculpted low rounded & hedged shrubs
            b.add("Mat_Foliage_Shrub", make_icosphere(tx, ty + h * 0.45, tz, r * 0.75, subdivisions=1))
            b.add("Mat_Foliage_Shrub", make_box(tx - r * 0.75, tx + r * 0.75, ty, ty + h * 0.72, tz - r * 0.65, tz + r * 0.65))

        elif ttype == "indoor_planter_pot":
            pot_h = 0.68
            pot = make_cylinder_y(tx, tz, ty, ty + pot_h, 0.52, segments=12)
            b.add("Mat_Pot_Ceramic", pot)
            if not is_near_doorway_or_cutout(tx, tz, "1F", footprint, door_margin=1.8, interact_margin=1.5):
                col_walls.append(pot)
            b.add("Mat_Bark_Shade", make_cylinder_y(tx, tz, ty + pot_h * 0.8, ty + h * 0.58, 0.08, segments=6))
            b.add("Mat_Foliage_Indoor", make_icosphere(tx, ty + h * 0.68, tz, r * 0.75, subdivisions=1))
            b.add("Mat_Foliage_Indoor", make_icosphere(tx + 0.25, ty + h * 0.84, tz - 0.2, r * 0.52, subdivisions=1))

        elif ttype == "riverside_flower_reed":
            # Multi-stem reeds + pink/blossom ornamental canopy
            for si in range(5):
                ang = 2.0 * math.pi * si / 5.0
                rx = tx + math.cos(ang) * (r * 0.25)
                rz = tz + math.sin(ang) * (r * 0.25)
                b.add("Mat_Foliage_Reed", make_cylinder_y(rx, rz, ty, ty + h * 0.78, 0.07, segments=6))
            b.add("Mat_Foliage_Reed", make_icosphere(tx, ty + h * 0.65, tz, r * 0.72, subdivisions=1))
            b.add("Mat_Blossom_Pink", make_icosphere(tx + 0.22, ty + h * 0.82, tz - 0.15, r * 0.52, subdivisions=1))
            b.add("Mat_Blossom_Pink", make_icosphere(tx - 0.20, ty + h * 0.76, tz + 0.22, r * 0.44, subdivisions=1))

    return buckets


def build_campus_landscape(
    footprint: dict,
    col_ground: list[trimesh.Trimesh],
    col_walls: list[trimesh.Trimesh],
    col_boundary: list[trimesh.Trimesh],
) -> tuple[MaterialBucket, MaterialBucket, dict[str, MaterialBucket]]:
    """Builds terrain, walkways, Courtyard L mound + Infinity sculpture, sports court, river & 5 tree types."""
    land_bucket = MaterialBucket()
    sculpture_bucket = MaterialBucket()

    cb = footprint["campus_boundary"]
    min_x, min_z = float(cb["min"][0]), float(cb["min"][1])
    max_x, max_z = float(cb["max"][0]), float(cb["max"][1])

    land = footprint["landscape"]
    riv = land["riverside_park"]
    wf = riv["water_feature"]
    rx0 = wf["center"][0] - wf["width_x_m"] * 0.5
    rx1 = wf["center"][0] + wf["width_x_m"] * 0.5
    rz0 = wf["center"][2] - wf["length_z_m"] * 0.5
    rz1 = wf["center"][2] + wf["length_z_m"] * 0.5

    # Ground terrain split around the sunken West river channel
    land_bucket.add("Mat_Grass_Lawn", make_box(min_x, rx0, -0.5, 0.0, min_z, max_z))
    land_bucket.add("Mat_Grass_Lawn", make_box(rx1, max_x, -0.5, 0.0, min_z, max_z))
    land_bucket.add("Mat_Grass_Lawn", make_box(rx0, rx1, -0.5, 0.0, min_z, rz0))
    land_bucket.add("Mat_Grass_Lawn", make_box(rx0, rx1, -0.5, 0.0, rz1, max_z))
    land_bucket.add("Mat_Ground_Asphalt", make_box(rx0, rx1, -0.8, -0.45, rz0, rz1))
    land_bucket.add("Mat_Water", make_box(rx0 + 0.2, rx1 - 0.2, -0.25, -0.15, rz0 + 0.2, rz1 - 0.2))

    curb_w = 0.6
    land_bucket.add("Mat_Slab_Band", make_box(rx0 - curb_w, rx0, -0.3, 0.10, rz0 - curb_w, rz1 + curb_w))
    land_bucket.add("Mat_Slab_Band", make_box(rx1, rx1 + curb_w, -0.3, 0.10, rz0 - curb_w, rz1 + curb_w))
    land_bucket.add("Mat_Slab_Band", make_box(rx0, rx1, -0.3, 0.10, rz0 - curb_w, rz0))
    land_bucket.add("Mat_Slab_Band", make_box(rx0, rx1, -0.3, 0.10, rz1, rz1 + curb_w))

    # Full walkable campus ground collider at Y = 0
    col_ground.append(make_box(min_x, max_x, -0.5, 0.0, min_z, max_z))

    # Perimeter COLLIDER_Boundary (3.5m tall invisible fence along campus_boundary)
    b_thick = 0.8
    col_boundary.extend(
        [
            make_box(min_x - b_thick, min_x, -0.5, 3.5, min_z - b_thick, max_z + b_thick),
            make_box(max_x, max_x + b_thick, -0.5, 3.5, min_z - b_thick, max_z + b_thick),
            make_box(min_x, max_x, -0.5, 3.5, min_z - b_thick, min_z),
            make_box(min_x, max_x, -0.5, 3.5, max_z, max_z + b_thick),
        ]
    )
    land_bucket.add("Mat_Slab_Band", make_box(min_x, min_x + 0.4, 0.0, 0.32, min_z, max_z))
    land_bucket.add("Mat_Slab_Band", make_box(max_x - 0.4, max_x, 0.0, 0.32, min_z, max_z))
    land_bucket.add("Mat_Slab_Band", make_box(min_x, max_x, 0.0, 0.32, min_z, min_z + 0.4))
    land_bucket.add("Mat_Slab_Band", make_box(min_x, max_x, 0.0, 0.32, max_z - 0.4, max_z))

    # Central courtyard turf pad
    f1 = next(f for f in footprint["levels"]["floors"] if f["code"] == "1F")
    cy_1f = [tuple(p) for p in f1["courtyard_polygon"]["vertices_2d"]]
    land_bucket.add("Mat_Grass_Lawn", extrude_tris_to_slab(cy_1f, [], [], 0.0, 0.02))

    # Courtyard L: 3-tier concentric stepped green mound + white Infinity sculpture
    cyl = footprint["courtyard_l"]
    mound = cyl["primary_mound"]
    mcx, mcy, mcz = float(mound["center"][0]), float(mound["center"][1]), float(mound["center"][2])
    radii = mound["tier_radii_m"]
    heights = mound["tier_heights_m"]
    for idx, (rad, h_top) in enumerate(zip(radii, heights)):
        y_prev = 0.0 if idx == 0 else float(heights[idx - 1])
        # Retaining concrete ring curb + stepped green turf plateau
        land_bucket.add("Mat_Slab_Band", make_ring_band(mcx, mcz, rad - 0.25, rad, y_prev, h_top, segments=48))
        tier_disk = make_cylinder_y(mcx, mcz, y_prev, h_top, rad - 0.22, segments=48)
        land_bucket.add("Mat_GreenRoof", tier_disk)
        col_ground.append(tier_disk)

    # Accessible stepped ramp up the SE side of the 3-tier mound
    for step_i in range(6):
        st_y = (step_i + 1) * (heights[-1] / 6.0)
        st_r = radii[0] - (step_i / 6.0) * (radii[0] - radii[-1] + 1.0)
        sx = mcx + st_r * 0.707
        sz = mcz + st_r * 0.707
        step_blk = make_oriented_box(sx, sz, 0.0, st_y, 2.6, 1.3, math.pi * 0.25)
        land_bucket.add("Mat_Walkway_Stone", step_blk)
        col_ground.append(step_blk)

    inf = mound["infinity_sculpture"]
    ip = inf["position"]
    sculpture_bucket.add(
        "Mat_Infinity_Sculpture",
        _build_infinity_sculpture(float(ip[0]), float(ip[1]), float(ip[2]), float(inf["width_m"]), float(inf["height_m"])),
    )

    # Secondary concentric circular plaza in Courtyard L
    plaza = cyl["secondary_plaza"]
    pcx, _, pcz = float(plaza["center"][0]), float(plaza["center"][1]), float(plaza["center"][2])
    prad = float(plaza["radius_m"])
    land_bucket.add("Mat_Walkway_Stone", make_cylinder_y(pcx, pcz, 0.0, 0.035, prad, segments=48))
    land_bucket.add("Mat_Slab_Band", make_ring_band(pcx, pcz, prad * 0.55, prad * 0.62, 0.035, 0.055, segments=40))
    land_bucket.add("Mat_Slab_Band", make_ring_band(pcx, pcz, prad * 0.24, prad * 0.30, 0.035, 0.055, segments=32))

    # Walkways (linear & circular rings) + Riverside promenade
    walkways = list(land["walkways"]) + [
        {
            "id": "riverside_promenade",
            "type": "linear",
            "start": riv["promenade"]["start"],
            "end": riv["promenade"]["end"],
            "width_m": riv["promenade"]["width_m"],
        }
    ]
    for wk in walkways:
        w = float(wk["width_m"])
        if wk["type"] == "linear":
            s, e = wk["start"], wk["end"]
            land_bucket.add(
                "Mat_Walkway_Stone",
                make_wall_segment((s[0], s[2]), (e[0], e[2]), 0.0, 0.035, w, overlap=0.2),
            )
        elif wk["type"] == "ring":
            cx, _, cz = wk["center"]
            r = float(wk["radius_m"])
            land_bucket.add(
                "Mat_Walkway_Stone",
                make_ring_band(cx, cz, r - w * 0.5, r + w * 0.5, 0.0, 0.035, segments=64),
            )

    # Outdoor Recreation & Sports Zone (NE quadrant)
    rec = land["recreation_zone"]
    court = rec["court"]
    ccx, _, ccz = float(court["center"][0]), float(court["center"][1]), float(court["center"][2])
    cw, cd = float(court["size_m"][0]), float(court["size_m"][1])
    land_bucket.add("Mat_Court_Surface", make_box(ccx - cw * 0.5, ccx + cw * 0.5, 0.0, 0.04, ccz - cd * 0.5, ccz + cd * 0.5))

    lw = 0.16
    for y_box in (
        make_box(ccx - cw * 0.5, ccx + cw * 0.5, 0.04, 0.055, ccz - cd * 0.5, ccz - cd * 0.5 + lw),
        make_box(ccx - cw * 0.5, ccx + cw * 0.5, 0.04, 0.055, ccz + cd * 0.5 - lw, ccz + cd * 0.5),
        make_box(ccx - cw * 0.5, ccx - cw * 0.5 + lw, 0.04, 0.055, ccz - cd * 0.5, ccz + cd * 0.5),
        make_box(ccx + cw * 0.5 - lw, ccx + cw * 0.5, 0.04, 0.055, ccz - cd * 0.5, ccz + cd * 0.5),
        make_box(ccx - lw * 0.5, ccx + lw * 0.5, 0.04, 0.055, ccz - cd * 0.5, ccz + cd * 0.5),
        make_ring_band(ccx, ccz, 1.8, 1.98, 0.04, 0.055, segments=32),
    ):
        land_bucket.add("Mat_Court_Lines", y_box)

    for end_x, dir_s in ((ccx - cw * 0.5 + 0.6, 1.0), (ccx + cw * 0.5 - 0.6, -1.0)):
        pole = make_box(end_x - 0.1, end_x + 0.1, 0.0, 3.3, ccz - 0.1, ccz + 0.1)
        land_bucket.add("Mat_Mullion_Slate", pole)
        col_walls.append(pole)
        land_bucket.add(
            "Mat_Slab_Band",
            make_box(end_x + dir_s * 0.35 - 0.06, end_x + dir_s * 0.35 + 0.06, 2.7, 3.6, ccz - 0.9, ccz + 0.9),
        )

    for bx, _, bz in rec["benches"]:
        land_bucket.add("Mat_Wood_Warm", make_box(bx - 1.0, bx + 1.0, 0.40, 0.48, bz - 0.32, bz + 0.32))
        land_bucket.add("Mat_Wood_Warm", make_box(bx - 1.0, bx + 1.0, 0.55, 0.90, bz - 0.32, bz - 0.24))
        land_bucket.add("Mat_Dark_Accent", make_box(bx - 0.85, bx - 0.72, 0.0, 0.40, bz - 0.28, bz + 0.28))
        land_bucket.add("Mat_Dark_Accent", make_box(bx + 0.72, bx + 0.85, 0.0, 0.40, bz - 0.28, bz + 0.28))

    tree_buckets = build_tree_type_meshes(footprint, col_walls)
    for px, _, pz in rec["planters"]:
        land_bucket.add("Mat_Slab_Band", make_box(px - 1.1, px + 1.1, 0.0, 0.55, pz - 1.1, pz + 1.1))
        land_bucket.add("Mat_GreenRoof", make_box(px - 0.9, px + 0.9, 0.45, 0.60, pz - 0.9, pz + 0.9))
        tree_buckets["trimmed_shrub_hedge"].add("Mat_Foliage_Shrub", make_icosphere(px, 0.85, pz, 0.75, subdivisions=1))

    return land_bucket, sculpture_bucket, tree_buckets


# ---------------------------------------------------------------------------
# Facade Segmentation, Terraced Green Roofs & 72 Open Doorways
# ---------------------------------------------------------------------------


def _classify_facade_segment(
    mid_x: float,
    mid_z: float,
    segments: Sequence[dict],
) -> tuple[str, float, float]:
    """Looks up segment type ('solid_wall' vs 'ribbon_window') by atan2(z, x) deg."""
    ang = math.degrees(math.atan2(mid_z, mid_x)) % 360.0
    for seg in segments:
        a0, a1 = float(seg["angle_deg_range"][0]), float(seg["angle_deg_range"][1])
        if a0 <= ang <= a1 or (a1 > 360.0 and ang <= a1 - 360.0):
            stype = seg.get("type", "solid_wall")
            sill = float(seg.get("sill_m", 0.85))
            head = float(seg.get("head_m", 3.15))
            return stype, sill, head
    return "solid_wall", 0.85, 3.15


def _build_segmented_facade_ring(
    ring_pts: Sequence[Point2D],
    y0: float,
    y1: float,
    segments_spec: Sequence[dict],
    openings: Sequence[DoorOpening],
    bucket: MaterialBucket,
    col_walls: list[trimesh.Trimesh],
) -> None:
    """Builds realistic solid-wall + recessed dark-framed ribbon-window facade."""
    n = len(ring_pts)
    wall_thick = 0.32
    glass_thick = 0.12
    col_thick = 0.42
    floor_h = y1 - y0

    for i in range(n):
        p0 = ring_pts[i]
        p1 = ring_pts[(i + 1) % n]
        dx = p1[0] - p0[0]
        dz = p1[1] - p0[1]
        seg_len = math.hypot(dx, dz)
        if seg_len < 1e-3:
            continue

        mid_x = 0.5 * (p0[0] + p1[0])
        mid_z = 0.5 * (p0[1] + p1[1])
        stype, sill_rel, head_rel = _classify_facade_segment(mid_x, mid_z, segments_spec)

        solids, lintels = split_segment_by_openings(p0, p1, openings, y0, y1)

        for t0, t1 in solids:
            sp0 = (p0[0] + t0 * dx, p0[1] + t0 * dz)
            sp1 = (p0[0] + t1 * dx, p0[1] + t1 * dz)

            if stype == "solid_wall":
                bucket.add("Mat_Concrete", make_wall_segment(sp0, sp1, y0, y1, wall_thick, overlap=0.06))
                col_walls.append(make_wall_segment(sp0, sp1, y0, y1, col_thick, overlap=0.10))
            else:
                # Ribbon window: solid concrete sill + solid header + recessed dark-framed glazing + horizontal louver
                sill_y = y0 + min(sill_rel, floor_h * 0.4)
                head_y = y0 + min(head_rel, floor_h - 0.15)
                if sill_y > y0 + 0.05:
                    bucket.add("Mat_Concrete", make_wall_segment(sp0, sp1, y0, sill_y, wall_thick, overlap=0.06))
                if head_y < y1 - 0.05:
                    bucket.add("Mat_Concrete", make_wall_segment(sp0, sp1, head_y, y1, wall_thick, overlap=0.06))

                # Recessed glazing + dark mullions
                bucket.add("Mat_Glass_Curtain", make_wall_segment(sp0, sp1, sill_y, head_y, glass_thick, overlap=0.04))
                bucket.add("Mat_Mullion_Slate", make_wall_segment(sp0, sp1, sill_y - 0.04, sill_y + 0.06, 0.22, overlap=0.04))
                bucket.add("Mat_Mullion_Slate", make_wall_segment(sp0, sp1, head_y - 0.06, head_y + 0.04, 0.22, overlap=0.04))
                # Horizontal louver fin mid-window
                mid_ly = 0.5 * (sill_y + head_y)
                nx, nz = dz / seg_len, -dx / seg_len
                lp0 = (sp0[0] + nx * 0.24, sp0[1] + nz * 0.24)
                lp1 = (sp1[0] + nx * 0.24, sp1[1] + nz * 0.24)
                bucket.add("Mat_Louver_Horiz", make_wall_segment(lp0, lp1, mid_ly, mid_ly + 0.12, 0.22, overlap=0.05))
                col_walls.append(make_wall_segment(sp0, sp1, y0, y1, col_thick, overlap=0.10))

        for t0, t1, door_y_top in lintels:
            if door_y_top < y1 - 0.1:
                lp0 = (p0[0] + t0 * dx, p0[1] + t0 * dz)
                lp1 = (p0[0] + t1 * dx, p0[1] + t1 * dz)
                bucket.add("Mat_Concrete", make_wall_segment(lp0, lp1, door_y_top, y1, wall_thick, overlap=0.06))
                col_walls.append(make_wall_segment(lp0, lp1, door_y_top, y1, col_thick, overlap=0.10))

        if stype == "ribbon_window" and i % 2 == 0:
            inside_door = any((t0 <= 0.02 and t1 >= 0.0) or abs(t0) < 0.02 for t0, t1, _ in lintels)
            if not inside_door:
                bucket.add(
                    "Mat_Mullion_Slate",
                    make_box(p0[0] - 0.10, p0[0] + 0.10, y0, y1, p0[1] - 0.10, p0[1] + 0.10),
                )


def _build_cantilevered_slab_band(
    ring_pts: Sequence[Point2D],
    y_top: float,
    band_height: float,
    outward_offset: float,
    bucket: MaterialBucket,
) -> None:
    """Builds the cantilevered #cfd3d6 slab fascia band at each floor line."""
    band_pts = offset_polygon_ccw(ensure_ccw(ring_pts), -outward_offset)
    n = len(band_pts)
    for i in range(n):
        p0 = band_pts[i]
        p1 = band_pts[(i + 1) % n]
        bucket.add(
            "Mat_Slab_Band",
            make_wall_segment(p0, p1, y_top - band_height, y_top, 0.42, overlap=0.08),
        )


def _build_guardrail_ring(
    ring_pts: Sequence[Point2D],
    y_base: float,
    height: float,
    openings: Sequence[DoorOpening],
    bucket: MaterialBucket,
    col_walls: list[trimesh.Trimesh],
) -> None:
    n = len(ring_pts)
    for i in range(n):
        p0 = ring_pts[i]
        p1 = ring_pts[(i + 1) % n]
        dx = p1[0] - p0[0]
        dz = p1[1] - p0[1]
        solids, _ = split_segment_by_openings(p0, p1, openings, y_base, y_base + height)
        for t0, t1 in solids:
            sp0 = (p0[0] + t0 * dx, p0[1] + t0 * dz)
            sp1 = (p0[0] + t1 * dx, p0[1] + t1 * dz)
            bucket.add("Mat_Glass_Curtain", make_wall_segment(sp0, sp1, y_base, y_base + height - 0.08, 0.08))
            bucket.add("Mat_Mullion_Slate", make_wall_segment(sp0, sp1, y_base + height - 0.08, y_base + height, 0.12))
            col_walls.append(make_wall_segment(sp0, sp1, y_base, y_base + height, 0.28, overlap=0.08))


def build_doorway_portals(
    footprint: dict,
    bucket: MaterialBucket,
    col_walls: list[trimesh.Trimesh],
) -> None:
    """Builds dark anodized door frames + 75-90 deg open door leaves for non-restroom doorways."""
    for dw in footprint["doorways"]:
        # Restroom enclosures & their open doorways are built by _build_restrooms() clear of stairwells
        if dw.get("type") == "restroom":
            continue
        dx, dy, dz = float(dw["position"][0]), float(dw["position"][1]), float(dw["position"][2])
        nx, _, nz = float(dw["normal"][0]), float(dw["normal"][1]), float(dw["normal"][2])
        nl = math.hypot(nx, nz) or 1.0
        nx, nz = nx / nl, nz / nl
        tx, tz = -nz, nx

        w = float(dw["width_m"])
        h = float(dw["height_m"])
        swing_deg = float(dw.get("swing_angle_deg", 85.0))
        swing_rad = math.radians(swing_deg)
        yaw_frame = math.atan2(-nz, nx) + math.pi * 0.5

        # Door jambs (strictly outside clear width_m opening) & transom header
        for side in (-1.0, 1.0):
            jx = dx + tx * (w * 0.5 + 0.08) * side
            jz = dz + tz * (w * 0.5 + 0.08) * side
            jamb = make_oriented_box(jx, jz, dy, dy + h, 0.14, 0.34, yaw_frame)
            bucket.add("Mat_Dark_Accent", jamb)
            col_walls.append(jamb)

        header = make_oriented_box(dx, dz, dy + h, dy + h + 0.22, w + 0.32, 0.36, yaw_frame)
        bucket.add("Mat_Dark_Accent", header)
        col_walls.append(header)

        # Door leaf(s) swung open 75-90 deg from the jamb(s) leaving >= 1.6m x 2.3m clear
        leaf_mat = "Mat_Glass_Curtain" if dw["type"] in ("exterior", "courtyard_portal", "rooftop_exit") else "Mat_Wood_Warm"
        if w >= 2.2:
            leaf_w = w * 0.48
            for side in (-1.0, 1.0):
                hx = dx + tx * (w * 0.5) * side
                hz = dz + tz * (w * 0.5) * side
                # Swing inward/outward perpendicular to doorway plane
                dir_x = -tx * side * math.cos(swing_rad) + nx * math.sin(swing_rad)
                dir_z = -tz * side * math.cos(swing_rad) + nz * math.sin(swing_rad)
                lcx = hx + dir_x * (leaf_w * 0.5)
                lcz = hz + dir_z * (leaf_w * 0.5)
                leaf_yaw = math.atan2(-dir_z, dir_x)
                bucket.add(leaf_mat, make_oriented_box(lcx, lcz, dy + 0.02, dy + h - 0.04, leaf_w, 0.05, leaf_yaw))
        else:
            leaf_w = w * 0.94
            hx = dx - tx * (w * 0.5)
            hz = dz - tz * (w * 0.5)
            dir_x = tx * math.cos(swing_rad) + nx * math.sin(swing_rad)
            dir_z = tz * math.cos(swing_rad) + nz * math.sin(swing_rad)
            lcx = hx + dir_x * (leaf_w * 0.5)
            lcz = hz + dir_z * (leaf_w * 0.5)
            leaf_yaw = math.atan2(-dir_z, dir_x)
            bucket.add(leaf_mat, make_oriented_box(lcx, lcz, dy + 0.02, dy + h - 0.04, leaf_w, 0.05, leaf_yaw))


def build_exterior_architecture(
    footprint: dict,
    openings_by_floor: dict[str, list[DoorOpening]],
    col_ground: list[trimesh.Trimesh],
    col_walls: list[trimesh.Trimesh],
) -> tuple[MaterialBucket, MaterialBucket]:
    """Builds 4-story slabs with real stairwell cutouts, segmented facades, green roofs, and 18.3m crown."""
    ext_bucket = MaterialBucket()
    roof_bucket = MaterialBucket()

    floors = {f["code"]: f for f in footprint["levels"]["floors"]}
    fseg = footprint["facade_segmentation"]["floors"]

    outer_1f = ensure_ccw([tuple(p) for p in floors["1F"]["outer_polygon"]["vertices_2d"]])
    cy_1f = ensure_cw([tuple(p) for p in floors["1F"]["courtyard_polygon"]["vertices_2d"]])
    outer_2f = ensure_ccw([tuple(p) for p in floors["2F"]["outer_polygon"]["vertices_2d"]])
    cy_2f = ensure_cw([tuple(p) for p in floors["2F"]["courtyard_polygon"]["vertices_2d"]])
    outer_3f = ensure_ccw([tuple(p) for p in floors["3F"]["outer_polygon"]["vertices_2d"]])
    outer_4f = ensure_ccw([tuple(p) for p in floors["4F"]["outer_polygon"]["vertices_2d"]])

    y1_top = float(floors["1F"]["elevation_max_m"])  # 3.9
    y2_top = float(floors["2F"]["elevation_max_m"])  # 7.8
    y3_top = float(floors["3F"]["elevation_max_m"])  # 11.7
    y4_top = float(floors["4F"]["elevation_max_m"])  # 15.6
    y_roof_top = float(footprint["levels"]["total_height_m"])  # 18.3

    # Cutouts per floor + special architectural voids (Auditorium O double-height, VIP helical stair)
    cutouts_2f = [c["polygon_2d"] for c in floors["2F"].get("stairwell_cutouts", [])]
    cutouts_2f.append([[24.2, -16.2], [35.5, -16.2], [35.5, -8.5], [24.2, -8.5]])  # Auditorium O double-height void
    cutouts_2f.append([[-24.8, 17.8], [-20.4, 17.8], [-20.4, 21.8], [-24.8, 21.8]])  # Sảnh VIP helical stair void

    cutouts_3f = [c["polygon_2d"] for c in floors["3F"].get("stairwell_cutouts", [])]
    rooftop_3f_cutouts = [
        c["polygon_2d"]
        for c in footprint["levels"].get("rooftop_stairwell_cutouts", [])
        if c.get("floor") == "3F"
    ]
    cutouts_4f = [c["polygon_2d"] for c in floors["4F"].get("stairwell_cutouts", [])]
    rooftop_4f_cutouts = [
        c["polygon_2d"]
        for c in footprint["levels"].get("rooftop_stairwell_cutouts", [])
        if c.get("floor") == "4F"
    ]

    # Floor & Ceiling Slabs (all punched with stairwell cutouts; continuous outer_2f/outer_3f avoid concave cutout overlap)
    slab_2f = extrude_tris_to_slab(outer_2f, [cy_2f], cutouts_2f, y1_top - SLAB_THICKNESS_M, y1_top)
    slab_3f = extrude_tris_to_slab(
        outer_2f, [cy_2f], [*cutouts_3f, *rooftop_3f_cutouts], y2_top - SLAB_THICKNESS_M, y2_top
    )
    slab_4f = extrude_tris_to_slab(
        outer_3f, [], [*cutouts_4f, *rooftop_4f_cutouts], y3_top - SLAB_THICKNESS_M, y3_top
    )
    slab_4f_roof = extrude_tris_to_slab(outer_4f, [], [], y4_top - SLAB_THICKNESS_M, y4_top)

    for s in (slab_2f, slab_3f, slab_4f, slab_4f_roof):
        ext_bucket.add("Mat_Concrete", s)
    for walkable in (slab_2f, slab_3f, slab_4f):
        col_ground.append(walkable)

    # 1F->2F perimeter roof setback where 2F steps inward from 1F
    terrace_1f_setback = extrude_tris_to_slab(outer_1f, [ensure_cw(outer_2f)], [], y1_top - SLAB_THICKNESS_M, y1_top)
    ext_bucket.add("Mat_Concrete", terrace_1f_setback)
    roof_bucket.add(
        "Mat_GreenRoof",
        extrude_tris_to_slab(
            offset_polygon_ccw(outer_1f, 0.35),
            [ensure_cw(offset_polygon_ccw(outer_2f, -0.35))],
            [],
            y1_top,
            y1_top + 0.06,
        ),
    )

    # 3F & 4F Terraced Green Roofs from footprint["green_roof_terraces"] (punched with rooftop_stairwell_cutouts!)
    all_4f_cutouts = [*cutouts_4f, *rooftop_4f_cutouts]
    for t in footprint["green_roof_terraces"]:
        tpoly = [tuple(p) for p in t["polygon_2d"]]
        ty = float(t["elevation_m"])
        t_cuts = [*cutouts_3f, *rooftop_3f_cutouts] if t["floor"] == "3F" else all_4f_cutouts

        # Only emit a structural concrete deck where the terrace extends outside slab_3f (outer_2f) / slab_4f (outer_3f)
        covered_by_main_slab = (
            all(point_in_poly_xz(p, outer_2f) and not point_in_poly_xz(p, cy_2f) for p in tpoly)
            if t["floor"] == "3F"
            else all(point_in_poly_xz(p, outer_3f) for p in tpoly)
        )
        if not covered_by_main_slab:
            deck = extrude_tris_to_slab(tpoly, [], t_cuts, ty - SLAB_THICKNESS_M, ty)
            roof_bucket.add("Mat_Concrete", deck)
            col_ground.append(deck)

        turf = extrude_tris_to_slab(offset_polygon_ccw(ensure_ccw(tpoly), 0.35), [], t_cuts, ty + 0.002, ty + 0.052)
        roof_bucket.add("Mat_GreenRoof", turf)

        # Stone walkway & seating bench on terrace
        xs = [p[0] for p in tpoly]
        zs = [p[1] for p in tpoly]
        cx, cz = 0.5 * (min(xs) + max(xs)), 0.5 * (min(zs) + max(zs))
        if not any(point_in_poly_xz((cx, cz), q) for q in t_cuts):
            roof_bucket.add("Mat_Walkway_Stone", make_box(cx - 2.2, cx + 2.2, ty + 0.04, ty + 0.07, cz - 1.4, cz + 1.4))
            roof_bucket.add("Mat_Wood_Warm", make_box(cx - 1.0, cx + 1.0, ty + 0.44, ty + 0.52, cz - 0.30, cz + 0.30))
            roof_bucket.add("Mat_Dark_Accent", make_box(cx - 0.85, cx - 0.72, ty + 0.05, ty + 0.44, cz - 0.25, cz + 0.25))
            roof_bucket.add("Mat_Dark_Accent", make_box(cx + 0.72, cx + 0.85, ty + 0.05, ty + 0.44, cz - 0.25, cz + 0.25))

    # 4F Roof green garden & architectural 18.3m crown pergola / tum thang
    roof_bucket.add("Mat_GreenRoof", extrude_tris_to_slab(offset_polygon_ccw(outer_4f, 0.5), [], [], y4_top, y4_top + 0.06))
    crown_c = [-19.88, 22.08]
    roof_bucket.add("Mat_Slab_Band", make_box(crown_c[0] - 8.5, crown_c[0] + 8.5, y_roof_top - 0.45, y_roof_top, crown_c[1] - 5.5, crown_c[1] + 5.5))
    for px_off in (-7.5, 7.5):
        for pz_off in (-4.8, 4.8):
            roof_bucket.add(
                "Mat_Mullion_Slate",
                make_box(crown_c[0] + px_off - 0.2, crown_c[0] + px_off + 0.2, y4_top, y_roof_top - 0.45, crown_c[1] + pz_off - 0.2, crown_c[1] + pz_off + 0.2),
            )

    # Safety guardrails on 3F & 4F rooftop terraces
    _build_guardrail_ring(offset_polygon_ccw(outer_2f, 0.25), y2_top, 1.15, openings_by_floor["3F"], ext_bucket, col_walls)
    _build_guardrail_ring(offset_polygon_ccw(outer_3f, 0.25), y3_top, 1.15, openings_by_floor["4F"], ext_bucket, col_walls)

    # Cantilevered slab bands (#cfd3d6) at every floor elevation
    _build_cantilevered_slab_band(outer_1f, y1_top, 0.36, 0.32, ext_bucket)
    _build_cantilevered_slab_band(cy_1f, y1_top, 0.36, -0.32, ext_bucket)
    _build_cantilevered_slab_band(outer_2f, y2_top, 0.36, 0.32, ext_bucket)
    _build_cantilevered_slab_band(cy_2f, y2_top, 0.36, -0.32, ext_bucket)
    _build_cantilevered_slab_band(outer_3f, y3_top, 0.36, 0.32, ext_bucket)
    _build_cantilevered_slab_band(outer_4f, y4_top, 0.42, 0.35, ext_bucket)

    # Segmented solid-wall + ribbon-window facades (1F - 4F)
    _build_segmented_facade_ring(outer_1f, 0.0, y1_top - SLAB_THICKNESS_M, fseg["1F"]["outer_segments"], openings_by_floor["1F"], ext_bucket, col_walls)
    _build_segmented_facade_ring(cy_1f, 0.0, y1_top - SLAB_THICKNESS_M, fseg["1F"]["courtyard_segments"], openings_by_floor["1F"], ext_bucket, col_walls)

    _build_segmented_facade_ring(outer_2f, y1_top, y2_top - SLAB_THICKNESS_M, fseg["2F"]["outer_segments"], openings_by_floor["2F"], ext_bucket, col_walls)
    _build_segmented_facade_ring(cy_2f, y1_top, y2_top - SLAB_THICKNESS_M, fseg["2F"]["courtyard_segments"], openings_by_floor["2F"], ext_bucket, col_walls)

    _build_segmented_facade_ring(outer_3f, y2_top, y3_top - SLAB_THICKNESS_M, fseg["3F"]["outer_segments"], openings_by_floor["3F"], ext_bucket, col_walls)
    _build_segmented_facade_ring(outer_4f, y3_top, y4_top - SLAB_THICKNESS_M, fseg["4F"]["outer_segments"], openings_by_floor["4F"], ext_bucket, col_walls)

    build_doorway_portals(footprint, ext_bucket, col_walls)
    return ext_bucket, roof_bucket


# ---------------------------------------------------------------------------
# 5 Perforated Louver Cores, Passable 1F->4F Stairs & Elevator Banks
# ---------------------------------------------------------------------------


def _build_perforated_lobe(
    cx: float,
    cz: float,
    y0: float,
    y1: float,
    radius: float,
    openings: Sequence[DoorOpening],
    core_bucket: MaterialBucket,
    col_walls: list[trimesh.Trimesh],
) -> None:
    """Builds a beige-grey (#b8b1a6) vertical-louver & ring-ribbed cylindrical core lobe."""
    # Recessed dark perforated inner drum
    inner_r = max(1.0, radius - 0.30)
    segs = 18
    for i in range(segs):
        a0 = 2.0 * math.pi * i / segs
        a1 = 2.0 * math.pi * (i + 1) / segs
        p0 = (cx + inner_r * math.cos(a0), cz + inner_r * math.sin(a0))
        p1 = (cx + inner_r * math.cos(a1), cz + inner_r * math.sin(a1))
        solids, lintels = split_segment_by_openings(p0, p1, openings, y0, y1)
        for t0, t1 in solids:
            sp0 = (p0[0] + t0 * (p1[0] - p0[0]), p0[1] + t0 * (p1[1] - p0[1]))
            sp1 = (p0[0] + t1 * (p1[0] - p0[0]), p0[1] + t1 * (p1[1] - p0[1]))
            core_bucket.add("Mat_Dark_Accent", make_wall_segment(sp0, sp1, y0, y1, 0.16, overlap=0.04))
            col_walls.append(make_wall_segment(sp0, sp1, y0, y1, 0.28, overlap=0.06))
        for t0, t1, door_y_top in lintels:
            if door_y_top < y1 - 0.1:
                lp0 = (p0[0] + t0 * (p1[0] - p0[0]), p0[1] + t0 * (p1[1] - p0[1]))
                lp1 = (p0[0] + t1 * (p1[0] - p0[0]), p0[1] + t1 * (p1[1] - p0[1]))
                core_bucket.add("Mat_Core_Perforated", make_wall_segment(lp0, lp1, door_y_top, y1, 0.22, overlap=0.04))
                col_walls.append(make_wall_segment(lp0, lp1, door_y_top, y1, 0.28, overlap=0.06))

    # Beige-grey (#b8b1a6) vertical louver fins around circumference
    fin_count = 20
    for fi in range(fin_count):
        ang = 2.0 * math.pi * fi / fin_count
        fx = cx + radius * math.cos(ang)
        fz = cz + radius * math.sin(ang)
        # Skip fin if it lies inside a 1F doorway opening
        in_door = any(
            math.hypot(fx - op.center_x, fz - op.center_z) < op.half_width + 0.35
            and op.y_min < 3.9
            for op in openings
        )
        fin_y0 = 3.55 if in_door else y0
        if fin_y0 < y1 - 0.1:
            core_bucket.add(
                "Mat_Core_Perforated",
                make_oriented_box(fx, fz, fin_y0, y1, 0.28, 0.10, -ang),
            )

    # Horizontal #b8b1a6 structural bands at each floor height
    for ry in (3.75, 7.65, 11.55, y1 - 0.20):
        core_bucket.add("Mat_Core_Perforated", make_ring_band(cx, cz, inner_r - 0.05, radius + 0.12, ry - 0.22, ry, segments=20))
    # Roof cap
    core_bucket.add("Mat_Core_Perforated", make_cylinder_y(cx, cz, y1 - 0.25, y1, inner_r + 0.05, segments=18))


def build_vertical_cores(
    footprint: dict,
    openings_by_floor: dict[str, list[DoorOpening]],
    col_ground: list[trimesh.Trimesh],
    col_walls: list[trimesh.Trimesh],
    col_stairs: list[trimesh.Trimesh],
) -> tuple[MaterialBucket, MaterialBucket]:
    """Builds 5 perforated clover cores, 15 walkable 1F->4F stair flights, landings, and elevators."""
    core_bucket = MaterialBucket()
    stair_steps_bucket = MaterialBucket()  # Placed in NOCOL_StairSteps so BVH uses smooth COLLIDER_Stairs

    floors = {f["code"]: f for f in footprint["levels"]["floors"]}
    floor_y = {code: float(f["elevation_min_m"]) for code, f in floors.items()}
    cutouts_by_id: dict[str, dict] = {}
    for f in footprint["levels"]["floors"]:
        for c in f.get("stairwell_cutouts", []):
            cutouts_by_id[c["id"]] = c
    for c in footprint["levels"].get("rooftop_stairwell_cutouts", []):
        cutouts_by_id[c["id"]] = c

    all_1f_openings = openings_by_floor["1F"]

    # 1. 5 Multi-Cylinder Clover Perforated Louver Cores protruding into Courtyard L
    for core in footprint["circulation_cores"]:
        cx, cy, cz = float(core["center"][0]), float(core["center"][1]), float(core["center"][2])
        y_top = float(core.get("top_elevation_m", 15.6))
        for lobe in core["lobes"]:
            lx = cx + float(lobe["offset_xz"][0])
            lz = cz + float(lobe["offset_xz"][1])
            lr = float(lobe["radius_m"])
            _build_perforated_lobe(lx, lz, cy, y_top, lr, all_1f_openings, core_bucket, col_walls)

    # 2. 5 Multi-Floor Stair Cores (1F->2F->3F->4F)
    for st in footprint["stair_cores"]:
        for fl in st["flights"]:
            rs = fl["start"]
            re = fl["end"]
            sx, sy, sz = float(rs[0]), float(rs[1]), float(rs[2])
            ex, ey, ez = float(re[0]), float(re[1]), float(re[2])
            w = float(fl["width_m"])
            dx, dz = ex - sx, ez - sz
            horiz_len = math.hypot(dx, dz)
            rise = ey - sy
            ux, uz = dx / horiz_len, dz / horiz_len
            nx, nz = -uz, ux
            yaw = math.atan2(-dz, dx)

            # Visual stepped treads (20 steps) + mid-landing under NOCOL_StairSteps
            steps = 20
            step_len = horiz_len / steps
            step_rise = rise / steps
            for k in range(steps):
                t = (k + 0.5) / steps
                tx = sx + dx * t
                tz = sz + dz * t
                ty_top = sy + rise * ((k + 1) / steps)
                ty_bot = max(sy - 0.12, ty_top - step_rise - 0.16)
                stair_steps_bucket.add(
                    "Mat_Floor_Terrazzo",
                    make_oriented_box(tx, tz, ty_bot, ty_top, step_len + 0.05, w, yaw),
                )

            # Stringers & Handrails (both sides)
            slope_angle = math.atan2(rise, horiz_len)
            slope_len = math.hypot(horiz_len, rise)
            for side in (-1.0, 1.0):
                rx_off = nx * (w * 0.5 - 0.05) * side
                rz_off = nz * (w * 0.5 - 0.05) * side
                rail = trimesh.creation.box(extents=(slope_len, 0.06, 0.06))
                pitch_mat = trimesh.transformations.rotation_matrix(slope_angle, [0.0, 0.0, 1.0])
                yaw_mat = trimesh.transformations.rotation_matrix(yaw, [0.0, 1.0, 0.0])
                rail.apply_transform(yaw_mat @ pitch_mat)
                rail.apply_translation(((sx + ex) * 0.5 + rx_off, (sy + ey) * 0.5 + 0.96, (sz + ez) * 0.5 + rz_off))
                stair_steps_bucket.add("Mat_Champagne_Metal", rail)

                for post_t in (0.05, 0.50, 0.95):
                    px = sx + dx * post_t + rx_off
                    pz = sz + dz * post_t + rz_off
                    py = sy + rise * post_t
                    stair_steps_bucket.add(
                        "Mat_Dark_Accent",
                        make_box(px - 0.03, px + 0.03, py, py + 0.96, pz - 0.03, pz + 0.03),
                    )

            # Smooth inclined ramp collider in COLLIDER_Stairs (slope ~ 27.16 deg <= 32 deg)
            sx_e, sz_e = sx - ux * 0.20, sz - uz * 0.20
            ex_e, ez_e = ex + ux * 0.20, ez + uz * 0.20
            hw = w * 0.5
            ramp_verts = np.array(
                [
                    [sx_e - nx * hw, sy - 0.20, sz_e - nz * hw],
                    [ex_e - nx * hw, ey - 0.20, ez_e - nz * hw],
                    [ex_e - nx * hw, ey,        ez_e - nz * hw],
                    [sx_e - nx * hw, sy,        sz_e - nz * hw],
                    [sx_e + nx * hw, sy - 0.20, sz_e + nz * hw],
                    [ex_e + nx * hw, ey - 0.20, ez_e + nz * hw],
                    [ex_e + nx * hw, ey,        ez_e + nz * hw],
                    [sx_e + nx * hw, sy,        sz_e + nz * hw],
                ],
                dtype=np.float32,
            )
            ramp_faces = np.array(
                [
                    [0, 1, 2], [0, 2, 3],
                    [4, 6, 5], [4, 7, 6],
                    [3, 2, 6], [3, 6, 7],
                    [0, 5, 1], [0, 4, 5],
                    [0, 3, 7], [0, 7, 4],
                    [1, 5, 6], [1, 6, 2],
                ],
                dtype=np.uint32,
            )
            col_stairs.append(trimesh.Trimesh(vertices=ramp_verts, faces=ramp_faces, process=False))

            # Flush arrival landing bridge spanning from flight exit (ex, ez) past cutout edge into upper slab
            land_cx = ex + ux * 0.55
            land_cz = ez + uz * 0.55
            landing_slab = make_oriented_box(land_cx, land_cz, ey - SLAB_THICKNESS_M, ey, 1.35, 3.4, yaw)
            core_bucket.add("Mat_Concrete", landing_slab)
            col_ground.append(landing_slab)

            # Safety guardrails along the 2 long sides & far end of the upper stairwell cutout
            # Split cleanly around any WC/corridor doorways on the arrival floor
            to_openings = openings_by_floor.get(fl["to_floor"], [])
            for side in (-1.0, 1.0):
                gx = 0.5 * (sx + ex) + nx * 1.56 * side
                gz = 0.5 * (sz + ez) + nz * 1.56 * side
                gp0 = (gx - ux * 4.4, gz - uz * 4.4)
                gp1 = (gx + ux * 4.4, gz + uz * 4.4)
                _add_partition_wall(gp0, gp1, ey, ey + 1.02, 0.12, "Mat_Glass_Curtain", to_openings, core_bucket, col_walls)
            # Far-end guardrail (at sx - 0.72m, opposite arrival landing)
            fx_g = sx - ux * 0.72
            fz_g = sz - uz * 0.72
            ep0 = (fx_g - nx * 1.56, fz_g - nz * 1.56)
            ep1 = (fx_g + nx * 1.56, fz_g + nz * 1.56)
            _add_partition_wall(ep0, ep1, ey, ey + 1.02, 0.12, "Mat_Glass_Curtain", to_openings, core_bucket, col_walls)

    # 3. Elevator Banks (1F-4F) set back toward courtyard so INTERACT_elevator_* stands in open lobby
    for el in footprint["elevator_cores"]:
        cx, cy, cz = float(el["center"][0]), float(el["center"][1]), float(el["center"][2])
        served = el["floors_served"]
        y_top = float(floors[served[-1]]["elevation_max_m"])
        # Direction inward toward building/courtyard center (0, 0)
        in_len = math.hypot(-cx, -cz) or 1.0
        ix, iz = -cx / in_len, -cz / in_len
        yaw_el = math.atan2(-iz, ix)

        # Shaft sits 2.0m inward from INTERACT_elevator_* point, doors face outward (-ix, -iz)
        sh_x = cx + ix * 2.1
        sh_z = cz + iz * 2.1
        shaft = make_oriented_box(sh_x, sh_z, cy, y_top, 2.2, 3.2, yaw_el)
        core_bucket.add("Mat_Core_Perforated", shaft)
        col_walls.append(shaft)

        # Metallic elevator doors & floor display on each served floor
        door_x = sh_x - ix * 1.12
        door_z = sh_z - iz * 1.12
        tx, tz = -iz, ix
        for fl_code in served:
            fy = floor_y[fl_code]
            for sgn in (-0.54, 0.54):
                core_bucket.add(
                    "Mat_Mullion_Slate",
                    make_oriented_box(door_x + tx * sgn, door_z + tz * sgn, fy, fy + 2.35, 0.08, 0.98, yaw_el),
                )
            core_bucket.add(
                "Mat_Champagne_Metal",
                make_oriented_box(door_x, door_z, fy + 2.35, fy + 2.65, 0.14, 2.30, yaw_el),
            )
            core_bucket.add(
                "Mat_Screen_Display",
                make_oriented_box(door_x - ix * 0.08, door_z - iz * 0.08, fy + 2.42, fy + 2.60, 0.06, 0.72, yaw_el),
            )

    return core_bucket, stair_steps_bucket


# ---------------------------------------------------------------------------
# G-L-O-B-A-L Lobbies, Full TTT Interiors & WC Nam/Nu
# ---------------------------------------------------------------------------


def _add_partition_wall(
    p0: Point2D,
    p1: Point2D,
    y0: float,
    y1: float,
    thickness: float,
    mat_name: str,
    openings: Sequence[DoorOpening],
    arch_bucket: MaterialBucket,
    col_walls: list[trimesh.Trimesh],
) -> None:
    """Adds an interior partition wall split cleanly around all doorway openings."""
    dx = p1[0] - p0[0]
    dz = p1[1] - p0[1]
    solids, lintels = split_segment_by_openings(p0, p1, openings, y0, y1)
    for t0, t1 in solids:
        sp0 = (p0[0] + t0 * dx, p0[1] + t0 * dz)
        sp1 = (p0[0] + t1 * dx, p0[1] + t1 * dz)
        wall = make_wall_segment(sp0, sp1, y0, y1, thickness, overlap=0.04)
        arch_bucket.add(mat_name, wall)
        col_walls.append(wall)
    for t0, t1, door_y_top in lintels:
        if door_y_top < y1 - 0.1:
            lp0 = (p0[0] + t0 * dx, p0[1] + t0 * dz)
            lp1 = (p0[0] + t1 * dx, p0[1] + t1 * dz)
            lintel = make_wall_segment(lp0, lp1, door_y_top, y1, thickness, overlap=0.04)
            arch_bucket.add(mat_name, lintel)
            col_walls.append(lintel)


def _add_workstation_cluster(
    furn_bucket: MaterialBucket,
    col_walls: list[trimesh.Trimesh],
    cx: float,
    cy: float,
    cz: float,
    yaw: float,
    footprint: dict,
    floor: str,
) -> None:
    """Adds a 4-seat TTT Architects workstation cluster (2400x1200mm desks, screens, KB/mouse, chairs)."""
    if is_near_doorway_or_cutout(cx, cz, floor, footprint, door_margin=2.0, interact_margin=1.6):
        return
    nx, nz = math.sin(yaw), math.cos(yaw)
    tx, tz = math.cos(yaw), -math.sin(yaw)

    # 2400 x 1200 mm shared cluster desk top + pedestal legs + center acoustic screen
    desk_top = make_oriented_box(cx, cz, cy + 0.72, cy + 0.76, 2.40, 1.20, yaw)
    furn_bucket.add("Mat_Wood_Warm", desk_top)
    col_walls.append(make_oriented_box(cx, cz, cy, cy + 0.85, 2.40, 1.20, yaw))
    furn_bucket.add("Mat_Carpet_Blue", make_oriented_box(cx, cz, cy + 0.76, cy + 1.15, 2.30, 0.05, yaw))
    for end_s in (-1.05, 1.05):
        furn_bucket.add("Mat_OffWhite_Gypsum", make_oriented_box(cx + tx * end_s, cz + tz * end_s, cy, cy + 0.72, 0.25, 1.10, yaw))

    for row_sign in (-1.0, 1.0):
        for col_off in (-0.60, 0.60):
            mx = cx + tx * col_off + nx * (0.24 * row_sign)
            mz = cz + tz * col_off + nz * (0.24 * row_sign)
            # Monitor + stand
            furn_bucket.add("Mat_Dark_Accent", make_oriented_box(mx, mz, cy + 0.76, cy + 0.88, 0.12, 0.08, yaw))
            furn_bucket.add("Mat_Screen_Display", make_oriented_box(mx, mz, cy + 0.88, cy + 1.20, 0.54, 0.04, yaw))
            # Keyboard & mouse
            kx = cx + tx * col_off + nx * (0.42 * row_sign)
            kz = cz + tz * col_off + nz * (0.42 * row_sign)
            furn_bucket.add("Mat_Dark_Accent", make_oriented_box(kx, kz, cy + 0.76, cy + 0.78, 0.36, 0.13, yaw))
            furn_bucket.add("Mat_Dark_Accent", make_oriented_box(kx + tx * 0.25, kz + tz * 0.25, cy + 0.76, cy + 0.78, 0.06, 0.10, yaw))
            # Ergonomic chair
            chx = cx + tx * col_off + nx * (0.90 * row_sign)
            chz = cz + tz * col_off + nz * (0.90 * row_sign)
            furn_bucket.add("Mat_Dark_Accent", make_oriented_box(chx, chz, cy + 0.42, cy + 0.48, 0.46, 0.46, yaw))
            furn_bucket.add("Mat_Dark_Accent", make_oriented_box(chx, chz, cy, cy + 0.42, 0.08, 0.08, yaw))
            furn_bucket.add("Mat_Dark_Accent", make_oriented_box(chx + nx * (0.21 * row_sign), chz + nz * (0.21 * row_sign), cy + 0.48, cy + 0.96, 0.44, 0.06, yaw))


def _build_global_lobbies(
    footprint: dict,
    arch_bucket: MaterialBucket,
    furn_bucket: MaterialBucket,
    nocol_bucket: MaterialBucket,
    col_walls: list[trimesh.Trimesh],
    col_stairs: list[trimesh.Trimesh],
) -> None:
    """Builds dedicated signature TTT Architects architectural features for all G-L-O-B-A-L lobbies."""
    # --- 1. Sảnh Chính G (-18.62, 0, 24.71): 13 triangular LED ceiling panels, faceted bench, Coder statue ---
    gx, gz = -18.62, 24.71
    arch_bucket.add("Mat_Floor_Terrazzo", make_box(gx - 8.0, gx + 8.0, 0.0, 0.02, gz - 7.0, gz + 7.0))
    for i in range(13):
        ang = 2.0 * math.pi * i / 13.0
        px = gx + math.cos(ang) * (2.2 + (i % 3) * 1.6)
        pz = gz + math.sin(ang) * (2.0 + (i % 2) * 1.5)
        nocol_bucket.add("Mat_LED_Warm", make_cone_y(px, pz, 3.30, 3.38, 0.95, segments=3))

    # Faceted bench off-path
    furn_bucket.add("Mat_OffWhite_Gypsum", make_oriented_box(gx + 3.6, gz - 1.2, 0.0, 0.46, 3.2, 1.1, 0.45))
    furn_bucket.add("Mat_Wood_Warm", make_oriented_box(gx + 3.6, gz - 1.2, 0.46, 0.52, 3.0, 0.95, 0.45))

    # Coder statue (plinth + seated stylized figure + laptop)
    cx_st, cz_st = gx - 4.2, gz - 2.6
    furn_bucket.add("Mat_Marble_Stone", make_cylinder_y(cx_st, cz_st, 0.0, 0.75, 0.70, segments=8))
    furn_bucket.add("Mat_Champagne_Metal", make_box(cx_st - 0.25, cx_st + 0.25, 0.75, 1.35, cz_st - 0.20, cz_st + 0.20))
    furn_bucket.add("Mat_Champagne_Metal", make_icosphere(cx_st, 1.55, cz_st, 0.18, subdivisions=1))
    furn_bucket.add("Mat_Dark_Accent", make_box(cx_st - 0.18, cx_st + 0.18, 1.05, 1.10, cz_st + 0.18, cz_st + 0.42))
    col_walls.append(make_cylinder_y(cx_st, cz_st, 0.0, 1.8, 0.72, segments=8))

    # --- 2. Sảnh VIP 1F-2F (-22.6, 0->3.9, 19.8): Sculptural white helical staircase + champagne handrail ---
    hx, hz = -22.6, 19.8
    hel_steps = 24
    r_inner, r_outer = 1.05, 2.15
    for si in range(hel_steps):
        a0 = -0.3 + 1.35 * math.pi * si / hel_steps
        a1 = -0.3 + 1.35 * math.pi * (si + 1) / hel_steps
        amid = 0.5 * (a0 + a1)
        ty = 3.9 * ((si + 1) / hel_steps)
        sx_t = hx + (r_inner + r_outer) * 0.5 * math.cos(amid)
        sz_t = hz + (r_inner + r_outer) * 0.5 * math.sin(amid)
        nocol_bucket.add("Mat_OffWhite_Gypsum", make_oriented_box(sx_t, sz_t, max(0.0, ty - 0.22), ty, 1.15, 0.38, -amid))
        # Walkable stepped-ramp chord in COLLIDER_Stairs
        p0 = (hx + 1.6 * math.cos(a0), 3.9 * (si / hel_steps), hz + 1.6 * math.sin(a0))
        p1 = (hx + 1.6 * math.cos(a1), 3.9 * ((si + 1) / hel_steps), hz + 1.6 * math.sin(a1))
        seg_dx, seg_dz = p1[0] - p0[0], p1[2] - p0[2]
        seg_len = math.hypot(seg_dx, seg_dz) or 0.1
        seg_yaw = math.atan2(-seg_dz, seg_dx)
        nx_s, nz_s = -seg_dz / seg_len, seg_dx / seg_len
        hw_s = 0.58
        rv = np.array(
            [
                [p0[0] - nx_s * hw_s, p0[1] - 0.18, p0[2] - nz_s * hw_s],
                [p1[0] - nx_s * hw_s, p1[1] - 0.18, p1[2] - nz_s * hw_s],
                [p1[0] - nx_s * hw_s, p1[1],        p1[2] - nz_s * hw_s],
                [p0[0] - nx_s * hw_s, p0[1],        p0[2] - nz_s * hw_s],
                [p0[0] + nx_s * hw_s, p0[1] - 0.18, p0[2] + nz_s * hw_s],
                [p1[0] + nx_s * hw_s, p1[1] - 0.18, p1[2] + nz_s * hw_s],
                [p1[0] + nx_s * hw_s, p1[1],        p1[2] + nz_s * hw_s],
                [p0[0] + nx_s * hw_s, p0[1],        p0[2] + nz_s * hw_s],
            ],
            dtype=np.float32,
        )
        rf = np.array([[0,1,2],[0,2,3],[4,6,5],[4,7,6],[3,2,6],[3,6,7],[0,5,1],[0,4,5],[0,3,7],[0,7,4],[1,5,6],[1,6,2]], dtype=np.uint32)
        col_stairs.append(trimesh.Trimesh(vertices=rv, faces=rf, process=False))

    # Helical outer stringer & champagne handrail
    rail_pts = [
        (hx + r_outer * math.cos(-0.3 + 1.35 * math.pi * i / 24), 0.95 + 3.9 * (i / 24), hz + r_outer * math.sin(-0.3 + 1.35 * math.pi * i / 24))
        for i in range(25)
    ]
    arch_bucket.add("Mat_Champagne_Metal", make_tube_sweep(rail_pts, radius=0.05, radial_segments=8, closed=False))
    stringer_pts = [
        (hx + r_outer * math.cos(-0.3 + 1.35 * math.pi * i / 24), 0.15 + 3.9 * (i / 24), hz + r_outer * math.sin(-0.3 + 1.35 * math.pi * i / 24))
        for i in range(25)
    ]
    arch_bucket.add("Mat_OffWhite_Gypsum", make_tube_sweep(stringer_pts, radius=0.14, radial_segments=8, closed=False))

    # --- 3. Sảnh phụ L (20.51, 0, 48.31) & Guesthouse 4 Continents + Amenities ---
    lx, lz = 20.51, 48.31
    for r_ring in (2.0, 3.3, 4.6):
        nocol_bucket.add("Mat_LED_Warm", make_ring_band(lx, lz, r_ring - 0.12, r_ring, 3.36, 3.44, segments=32))
    # 5 suspended mirror-chrome pebbles
    for pi in range(5):
        ang = 2.0 * math.pi * pi / 5.0
        px = lx + math.cos(ang) * 2.1
        pz = lz + math.sin(ang) * 2.1
        pebble = make_icosphere(px, 2.85 + (pi % 2) * 0.18, pz, 0.35, subdivisions=1)
        pebble.apply_scale([1.2, 0.55, 0.9])
        nocol_bucket.add("Mat_Champagne_Metal", pebble)

    # Guesthouse reception & 4-continent themed lounges along SE wing
    furn_bucket.add("Mat_Wood_Warm", make_box(40.0, 43.2, 0.0, 1.05, 45.5, 46.8))
    # F-Market shelving + Daycare colorful mats
    for mx_off in (31.5, 33.8):
        furn_bucket.add("Mat_OffWhite_Gypsum", make_box(mx_off - 0.3, mx_off + 0.3, 0.0, 1.85, 50.5, 53.5))
    furn_bucket.add("Mat_Pouf_Coral", make_box(43.5, 47.0, 0.0, 0.08, 46.5, 49.5))
    furn_bucket.add("Mat_Pouf_Teal", make_box(44.2, 46.2, 0.08, 0.48, 47.2, 48.8))

    # --- 4. Sảnh O (33.68, 0, -5.33) & Double-Height Auditorium 400 m2 (27.87, 0, -11.26) ---
    ox, oz = 35.5, -3.5
    # Metallic butterfly cocoon sculpture + flying ceiling butterflies
    cocoon = make_icosphere(ox, 1.55, oz, 0.85, subdivisions=1)
    cocoon.apply_scale([0.75, 1.65, 0.75])
    furn_bucket.add("Mat_Champagne_Metal", cocoon)
    col_walls.append(make_cylinder_y(ox, oz, 0.0, 2.2, 0.72, segments=10))
    for bi in range(8):
        ang = 2.0 * math.pi * bi / 8.0
        bx_f = 33.68 + math.cos(ang) * 2.4
        bz_f = -5.33 + math.sin(ang) * 2.4
        nocol_bucket.add("Mat_Champagne_Metal", make_oriented_box(bx_f, bz_f, 2.85 + (bi % 3) * 0.2, 2.90 + (bi % 3) * 0.2, 0.35, 0.24, ang))

    # Double-height Auditorium (400 m2) centered at [30.2, 0, -12.8], keeping center aisle at [27.87, -11.26] clear
    ax, az = 30.2, -12.8
    aud_yaw = 0.35
    nx_a, nz_a = math.sin(aud_yaw), math.cos(aud_yaw)
    tx_a, tz_a = math.cos(aud_yaw), -math.sin(aud_yaw)
    # Stage platform & LED backdrop at -Z end
    st_x, st_z = ax - nx_a * 4.8, az - nz_a * 4.8
    arch_bucket.add("Mat_Wood_Warm", make_oriented_box(st_x, st_z, 0.0, 0.65, 9.2, 3.0, aud_yaw))
    furn_bucket.add("Mat_Screen_Display", make_oriented_box(st_x - nx_a * 1.3, st_z - nz_a * 1.3, 1.1, 4.8, 7.6, 0.16, aud_yaw))
    # 3 tiered navy-blue seating banks with open 2.8m center aisle
    for ti in range(3):
        dist = 1.6 + ti * 1.65
        ty = (ti + 1) * 0.32
        rx = ax + nx_a * dist
        rz = az + nz_a * dist
        for bank_s in (-3.0, 3.0):
            arch_bucket.add("Mat_Acoustic_Grey", make_oriented_box(rx + tx_a * bank_s, rz + tz_a * bank_s, 0.0, ty, 3.6, 1.45, aud_yaw))
            furn_bucket.add(
                "Mat_Auditorium_Navy",
                make_oriented_box(rx + tx_a * bank_s, rz + tz_a * bank_s, ty, ty + 0.72, 3.3, 0.65, aud_yaw),
            )
    # Acoustic wood-slat side wall on East side of auditorium
    arch_bucket.add("Mat_Wood_Warm", make_oriented_box(ax + tx_a * 5.2, az + tz_a * 5.2, 0.0, 7.4, 0.24, 10.5, aud_yaw))
    col_walls.append(make_oriented_box(ax + tx_a * 5.2, az + tz_a * 5.2, 0.0, 7.4, 0.24, 10.5, aud_yaw))

    # --- 5. Sảnh B (21.05, 0, -21.05) & VIP Lounge (16.61, 0, -34.06) ---
    bx_s, bz_s = 21.05, -21.05
    # Nested white & champagne-brass portal frames at Sảnh B
    for idx_p, (pw, ph) in enumerate(((4.8, 3.4), (4.2, 3.1), (3.6, 2.8))):
        p_mat = "Mat_OffWhite_Gypsum" if idx_p % 2 == 0 else "Mat_Champagne_Metal"
        px_p = bx_s - idx_p * 0.85 * 0.707
        pz_p = bz_s - idx_p * 0.85 * 0.707
        arch_bucket.add(p_mat, make_oriented_box(px_p, pz_p, ph - 0.16, ph, pw, 0.18, math.pi * 0.25))
        for side_s in (-1.0, 1.0):
            lx_p = px_p + 0.707 * (pw * 0.5) * side_s
            lz_p = pz_p - 0.707 * (pw * 0.5) * side_s
            arch_bucket.add(p_mat, make_oriented_box(lx_p, lz_p, 0.0, ph, 0.18, 0.18, math.pi * 0.25))

    # VIP Lounge: circular recessed LED ceiling cove, curved wood-slat bar & buffet, stools, VIP dining
    vlx, vlz = 16.61, -34.06
    nocol_bucket.add("Mat_LED_Warm", make_ring_band(vlx, vlz, 3.2, 3.6, 3.35, 3.45, segments=32))
    furn_bucket.add("Mat_Wood_Warm", make_box(vlx - 3.6, vlx + 2.4, 0.0, 1.05, vlz - 4.8, vlz - 3.6))
    furn_bucket.add("Mat_Marble_Stone", make_box(vlx - 3.8, vlx + 2.6, 1.05, 1.12, vlz - 5.0, vlz - 3.4))
    col_walls.append(make_box(vlx - 3.6, vlx + 2.4, 0.0, 1.12, vlz - 4.8, vlz - 3.6))
    for sx_b in (-2.6, -1.3, 0.0, 1.3):
        furn_bucket.add("Mat_Champagne_Metal", make_cylinder_y(vlx + sx_b, vlz - 2.9, 0.0, 0.72, 0.22, segments=10))
    # VIP dining table
    furn_bucket.add("Mat_Wood_Warm", make_cylinder_y(vlx + 4.5, vlz - 1.2, 0.72, 0.78, 1.25, segments=16))
    furn_bucket.add("Mat_Dark_Accent", make_cylinder_y(vlx + 4.5, vlz - 1.2, 0.0, 0.72, 0.28, segments=12))

    # --- 6. Sảnh A & Lễ Tân (-30.68, 0, 16.31) & SSC (-46.17, 0, 4.04) ---
    ax_r, az_r = -30.68, 16.31
    # Vertical oak slats vs matte grey architectural contrast panels
    for si in range(7):
        arch_bucket.add("Mat_Wood_Warm", make_box(ax_r - 4.8 + si * 0.45, ax_r - 4.65 + si * 0.45, 0.0, 3.4, az_r - 3.8, az_r - 3.5))
    arch_bucket.add("Mat_Wall_Interior", make_box(ax_r + 2.6, ax_r + 6.2, 0.0, 3.4, az_r - 3.8, az_r - 3.5))
    # 5 world clocks on rear wall
    for ci in range(5):
        furn_bucket.add("Mat_Champagne_Metal", make_cylinder_y(ax_r - 3.8 + ci * 0.85, az_r - 3.42, 2.25, 2.55, 0.22, segments=12))
    # Faceted off-white FPT reception counter
    furn_bucket.add("Mat_OffWhite_Gypsum", make_oriented_box(ax_r + 2.4, az_r + 1.8, 0.0, 1.05, 3.6, 0.95, -0.45))
    col_walls.append(make_oriented_box(ax_r + 2.4, az_r + 1.8, 0.0, 1.05, 3.6, 0.95, -0.45))

    # SSC curved slatted wall + pixel blue wall
    sx_c, sz_c = -46.17, 4.04
    arch_bucket.add("Mat_Carpet_Blue", make_box(sx_c - 6.5, sx_c - 6.2, 0.0, 3.4, sz_c - 4.2, sz_c + 4.2))
    for si in range(6):
        arch_bucket.add("Mat_Wood_Warm", make_box(sx_c - 5.8, sx_c - 5.6, 0.0, 3.4, sz_c - 3.2 + si * 1.1, sz_c - 2.9 + si * 1.1))


def _build_office_bays(
    footprint: dict,
    arch_bucket: MaterialBucket,
    furn_bucket: MaterialBucket,
    nocol_bucket: MaterialBucket,
    col_walls: list[trimesh.Trimesh],
) -> None:
    """Furnishes Office Bays & Co-working with ring LEDs, column swings, planter dividers, workstations & poufs."""
    pouf_mats = ("Mat_Pouf_Coral", "Mat_Pouf_Amber", "Mat_Pouf_Teal", "Mat_Carpet_Blue")

    for bay in footprint["interior_program"]["office_bays"]:
        cx, cy, cz = float(bay["center"][0]), float(bay["center"][1]), float(bay["center"][2])
        w, d = float(bay["size_m"][0]), float(bay["size_m"][1])
        fl = bay["floor"]
        yaw = math.atan2(-cx, -cz)
        nx, nz = math.sin(yaw), math.cos(yaw)
        tx, tz = math.cos(yaw), -math.sin(yaw)

        # Grey-blue carpet zone pad
        nocol_bucket.add("Mat_Carpet_Grey", make_oriented_box(cx, cz, cy + 0.005, cy + 0.025, w * 0.88, d * 0.84, yaw))
        # Dark exposed ceiling baffles + Ring LED pendants
        for bi in range(-2, 3):
            bx = cx + tx * (bi * w * 0.18)
            bz = cz + tz * (bi * w * 0.18)
            nocol_bucket.add("Mat_Dark_Accent", make_oriented_box(bx, bz, cy + 3.40, cy + 3.52, 0.12, d * 0.72, yaw))
        nocol_bucket.add("Mat_LED_Warm", make_ring_band(cx, cz, 1.55, 1.75, cy + 3.12, cy + 3.20, segments=24))

        # Central column with hanging swing (Co-working & open bays)
        col_x, col_z = cx + tx * 2.8, cz + tz * 2.8
        if not is_near_doorway_or_cutout(col_x, col_z, fl, footprint, door_margin=2.0, interact_margin=1.5):
            col_mesh = make_cylinder_y(col_x, col_z, cy, cy + 3.55, 0.36, segments=12)
            arch_bucket.add("Mat_Concrete", col_mesh)
            col_walls.append(col_mesh)
            # Hanging swing seat off column
            sw_x, sw_z = col_x + nx * 1.1, col_z + nz * 1.1
            furn_bucket.add("Mat_Wood_Warm", make_oriented_box(sw_x, sw_z, cy + 0.45, cy + 0.52, 0.85, 0.45, yaw))
            furn_bucket.add("Mat_Dark_Accent", make_cylinder_y(sw_x - tx * 0.35, sw_z - tz * 0.35, cy + 0.52, cy + 3.2, 0.025, segments=6))
            furn_bucket.add("Mat_Dark_Accent", make_cylinder_y(sw_x + tx * 0.35, sw_z + tz * 0.35, cy + 0.52, cy + 3.2, 0.025, segments=6))

        # White planter cabinet dividers & colorful poufs
        for side_i, side in enumerate((-1.0, 1.0)):
            px = cx + tx * (w * 0.32 * side) - nx * (d * 0.28)
            pz = cz + tz * (w * 0.32 * side) - nz * (d * 0.28)
            if not is_near_doorway_or_cutout(px, pz, fl, footprint, door_margin=1.8, interact_margin=1.4):
                cab = make_oriented_box(px, pz, cy, cy + 0.92, 2.2, 0.55, yaw)
                furn_bucket.add("Mat_OffWhite_Gypsum", cab)
                col_walls.append(cab)
                furn_bucket.add("Mat_Foliage_Indoor", make_oriented_box(px, pz, cy + 0.92, cy + 1.28, 2.0, 0.42, yaw))

            # Colorful poufs
            pf_x = cx + tx * (w * 0.22 * side) + nx * (d * 0.26)
            pf_z = cz + tz * (w * 0.22 * side) + nz * (d * 0.26)
            if not is_near_doorway_or_cutout(pf_x, pf_z, fl, footprint, door_margin=1.8, interact_margin=1.4):
                furn_bucket.add(pouf_mats[side_i % len(pouf_mats)], make_cylinder_y(pf_x, pf_z, cy, cy + 0.42, 0.38, segments=12))

        # 4-seat workstation clusters
        cols = max(2, min(4, int(w // 5.5)))
        for ci in range(cols):
            u = (ci - (cols - 1) * 0.5) * 4.2
            _add_workstation_cluster(furn_bucket, col_walls, cx + tx * u, cy, cz + tz * u, yaw, footprint, fl)


def _build_meeting_rooms(
    footprint: dict,
    openings_by_floor: dict[str, list[DoorOpening]],
    arch_bucket: MaterialBucket,
    furn_bucket: MaterialBucket,
    col_walls: list[trimesh.Trimesh],
) -> None:
    """Builds partitioned VIP meeting rooms with curved oak tables, tan/navy chairs, dual screens & FPT logo."""
    for idx, mt in enumerate(footprint["interior_program"]["meeting_rooms"]):
        cx, cy, cz = float(mt["center"][0]), float(mt["center"][1]), float(mt["center"][2])
        w_raw, d_raw = float(mt["size_m"][0]), float(mt["size_m"][1])
        fl = mt["floor"]
        yaw = math.atan2(-cx, -cz)
        nx, nz = math.sin(yaw), math.cos(yaw)
        tx, tz = math.cos(yaw), -math.sin(yaw)

        # Keep adjacent VIP rooms neatly compact behind their doorway center so neighbors never collide
        if fl == "2F" and "vip" in mt["id"]:
            w = min(w_raw, 3.2)
            d = min(d_raw, 4.8)
            rcx, rcz = cx - nx * (d * 0.52), cz - nz * (d * 0.52)
        elif mt["id"] == "meet_1f_vip_1d":
            w = 4.6
            d = 5.4
            # Align front glass wall on door_1f_vip_meeting (-14.3, 26.9) so INTERACT_meeting_1f stays clear
            rcx, rcz = -14.3 - nx * (d * 0.50), 26.9 - nz * (d * 0.50)
        elif mt["id"] == "meet_1f_conf_273":
            w = 8.0
            d = 6.2
            rcx, rcz = -11.12 - nx * (d * 0.50), 30.54 - nz * (d * 0.50)
        else:
            w = min(w_raw, 8.2)
            d = min(d_raw, 6.2)
            rcx, rcz = cx - nx * (d * 0.52), cz - nz * (d * 0.52)

        hw, hd = w * 0.5, d * 0.5
        h_wall = 3.45
        fl_openings = openings_by_floor[fl]

        # 4 enclosure corners in XZ
        p_fl = (rcx + nx * hd - tx * hw, rcz + nz * hd - tz * hw)
        p_fr = (rcx + nx * hd + tx * hw, rcz + nz * hd + tz * hw)
        p_bl = (rcx - nx * hd - tx * hw, rcz - nz * hd - tz * hw)
        p_br = (rcx - nx * hd + tx * hw, rcz - nz * hd + tz * hw)

        _add_partition_wall(p_fl, p_fr, cy, cy + h_wall, 0.14, "Mat_Glass_Curtain", fl_openings, arch_bucket, col_walls)
        _add_partition_wall(p_bl, p_br, cy, cy + h_wall, 0.18, "Mat_Acoustic_Grey", fl_openings, arch_bucket, col_walls)
        _add_partition_wall(p_fl, p_bl, cy, cy + h_wall, 0.14, "Mat_Wood_Warm", fl_openings, arch_bucket, col_walls)
        _add_partition_wall(p_fr, p_br, cy, cy + h_wall, 0.14, "Mat_Wood_Warm", fl_openings, arch_bucket, col_walls)

        # Light-oak conference table + tan leather / navy chairs + dual displays + FPT Software logo
        tbl_w = max(1.6, w * 0.54)
        tbl_d = max(1.0, min(1.4, d * 0.30))
        furn_bucket.add("Mat_Wood_Warm", make_oriented_box(rcx, rcz, cy + 0.72, cy + 0.78, tbl_w, tbl_d, yaw))
        furn_bucket.add("Mat_Dark_Accent", make_oriented_box(rcx, rcz, cy, cy + 0.72, tbl_w * 0.45, 0.36, yaw))
        col_walls.append(make_oriented_box(rcx, rcz, cy, cy + 0.85, tbl_w, tbl_d, yaw))

        chair_mat = "Mat_Tan_Leather" if idx % 2 == 0 else "Mat_Auditorium_Navy"
        n_chairs = max(2, int(tbl_w // 0.85))
        for ci in range(n_chairs):
            u = (ci - (n_chairs - 1) * 0.5) * 0.82
            for side_s in (-1.0, 1.0):
                chx = rcx + tx * u + nx * (tbl_d * 0.5 + 0.42) * side_s
                chz = rcz + tz * u + nz * (tbl_d * 0.5 + 0.42) * side_s
                furn_bucket.add(chair_mat, make_oriented_box(chx, chz, cy, cy + 0.85, 0.44, 0.44, yaw))

        # Dual wall displays + FPT Software logo plaque on back acoustic wall
        for scr_s in (-0.75, 0.75):
            sx_w = rcx - nx * (hd - 0.14) + tx * scr_s
            sz_w = rcz - nz * (hd - 0.14) + tz * scr_s
            furn_bucket.add("Mat_Screen_Display", make_oriented_box(sx_w, sz_w, cy + 1.25, cy + 2.25, 1.15, 0.08, yaw))
        furn_bucket.add("Mat_Champagne_Metal", make_oriented_box(rcx - nx * (hd - 0.12), rcz - nz * (hd - 0.12), cy + 2.45, cy + 2.75, 1.2, 0.06, yaw))


def _build_pantries_and_canteen(
    footprint: dict,
    openings_by_floor: dict[str, list[DoorOpening]],
    arch_bucket: MaterialBucket,
    furn_bucket: MaterialBucket,
    col_walls: list[trimesh.Trimesh],
) -> None:
    """Furnishes 1F-3F pantries and 4F Canteen with buffet lines, cabinetry, sinks, appliances & dining."""
    for pan in footprint["interior_program"]["pantries"]:
        cx, cy, cz = float(pan["center"][0]), float(pan["center"][1]), float(pan["center"][2])
        w, d = float(pan["size_m"][0]), float(pan["size_m"][1])
        fl = pan["floor"]
        yaw = math.atan2(-cx, -cz)
        nx, nz = math.sin(yaw), math.cos(yaw)
        tx, tz = math.cos(yaw), -math.sin(yaw)

        # Shift pantry room behind doorway center so door_*_pantry is clear
        rcx, rcz = cx - nx * (d * 0.52), cz - nz * (d * 0.52)
        hw, hd = w * 0.5, d * 0.5
        fl_openings = openings_by_floor[fl]

        p_fl = (rcx + nx * hd - tx * hw, rcz + nz * hd - tz * hw)
        p_fr = (rcx + nx * hd + tx * hw, rcz + nz * hd + tz * hw)
        p_bl = (rcx - nx * hd - tx * hw, rcz - nz * hd - tz * hw)
        p_br = (rcx - nx * hd + tx * hw, rcz - nz * hd + tz * hw)
        _add_partition_wall(p_fl, p_fr, cy, cy + 3.45, 0.14, "Mat_Glass_Curtain", fl_openings, arch_bucket, col_walls)
        _add_partition_wall(p_bl, p_br, cy, cy + 3.45, 0.18, "Mat_Wall_Interior", fl_openings, arch_bucket, col_walls)

        # Kitchen counter + sink + coffee machine + fridge
        bx, bz = rcx - nx * (hd - 0.65), rcz - nz * (hd - 0.65)
        cnt = make_oriented_box(bx, bz, cy, cy + 0.92, w * 0.72, 0.75, yaw)
        furn_bucket.add("Mat_Wood_Warm", cnt)
        furn_bucket.add("Mat_Marble_Stone", make_oriented_box(bx, bz, cy + 0.92, cy + 0.98, w * 0.74, 0.80, yaw))
        col_walls.append(cnt)
        # Fridge & coffee station
        fx, fz = bx + tx * (w * 0.28), bz + tz * (w * 0.28)
        fridge = make_oriented_box(fx, fz, cy, cy + 2.05, 0.90, 0.78, yaw)
        furn_bucket.add("Mat_Dark_Accent", fridge)
        col_walls.append(fridge)
        furn_bucket.add("Mat_Dark_Accent", make_oriented_box(bx - tx * 1.1, bz - tz * 1.1, cy + 0.98, cy + 1.44, 0.50, 0.44, yaw))
        # Dining table + stools
        furn_bucket.add("Mat_Wood_Warm", make_oriented_box(rcx, rcz + nz * 0.3, cy + 0.72, cy + 0.78, 1.8, 0.9, yaw))
        col_walls.append(make_oriented_box(rcx, rcz + nz * 0.3, cy, cy + 0.78, 1.8, 0.9, yaw))

    # 4F Canteen (around [-19.88, 11.7, 22.08], Southwest wing)
    cy4 = 11.7
    # Buffet/serving counter along inner arc
    for bi in range(3):
        ang = math.radians(105 + bi * 28)
        bx = 34.0 * math.cos(ang)
        bz = 34.0 * math.sin(ang)
        byaw = math.atan2(-bx, -bz)
        cnt = make_oriented_box(bx, bz, cy4, cy4 + 0.95, 5.2, 1.1, byaw)
        furn_bucket.add("Mat_Wood_Warm", cnt)
        furn_bucket.add("Mat_Marble_Stone", make_oriented_box(bx, bz, cy4 + 0.95, cy4 + 1.02, 5.3, 1.16, byaw))
        col_walls.append(cnt)

    # Canteen dining tables + chairs
    for ang_deg in (95, 115, 135, 155, 175):
        ang = math.radians(ang_deg)
        for rad in (40.5, 45.5):
            tx_c = rad * math.cos(ang)
            tz_c = rad * math.sin(ang)
            if not is_near_doorway_or_cutout(tx_c, tz_c, "4F", footprint, door_margin=2.2, interact_margin=2.0):
                tyaw = math.atan2(-tx_c, -tz_c)
                furn_bucket.add("Mat_Wood_Warm", make_oriented_box(tx_c, tz_c, cy4 + 0.72, cy4 + 0.78, 1.8, 0.9, tyaw))
                furn_bucket.add("Mat_Dark_Accent", make_oriented_box(tx_c, tz_c, cy4, cy4 + 0.72, 0.28, 0.28, tyaw))
                col_walls.append(make_oriented_box(tx_c, tz_c, cy4, cy4 + 0.78, 1.8, 0.9, tyaw))
                for cs in (-0.75, 0.75):
                    furn_bucket.add("Mat_Tan_Leather", make_oriented_box(tx_c + math.sin(tyaw) * cs, tz_c + math.cos(tyaw) * cs, cy4, cy4 + 0.80, 0.44, 0.44, tyaw))


def _build_restrooms(
    footprint: dict,
    openings_by_floor: dict[str, list[DoorOpening]],
    arch_bucket: MaterialBucket,
    furn_bucket: MaterialBucket,
    nocol_bucket: MaterialBucket,
    col_walls: list[trimesh.Trimesh],
) -> None:
    """Builds WC NAM & WC NỮ rooms in all 5 cores (1F & 2F) with signage, vanities, mirrors, stalls, toilets & urinals."""
    stair_by_core = {s["core_id"]: s for s in footprint["stair_cores"]}

    for wc in footprint["interior_program"]["restrooms"]:
        fl = wc["floor"]
        cy = float(wc["center"][1])
        core_id = wc["id"].split("_core_", 1)[1]
        core_key = f"core_{core_id}"
        st = stair_by_core[core_key]["flights"][0]
        sx, _, sz = float(st["start"][0]), float(st["start"][1]), float(st["start"][2])
        ex, _, ez = float(st["end"][0]), float(st["end"][1]), float(st["end"][2])
        mx, mz = 0.5 * (sx + ex), 0.5 * (sz + ez)

        dx, dz = ex - sx, ez - sz
        fl_len = math.hypot(dx, dz) or 1.0
        tx, tz = dx / fl_len, dz / fl_len
        nx, nz = -tz, tx
        if nx * (-mx) + nz * (-mz) < 0:
            nx, nz = -nx, -nz
        yaw = math.atan2(-tz, tx)

        # Place WC NAM & WC NỮ with front walls at |dn| = 3.25m, leaving a 1.69m walkable corridor
        # between the stairwell guardrail (|dn| = 1.56m) and every WC entrance on 1F & 2F.
        if core_key == "core_4_s":
            wc_specs = (
                (True, -3.375, -1.0, 2.85, 2.20),
                (False, 3.55, 1.0, 3.20, 2.20),
            )
        elif core_key == "core_2_w":
            wc_specs = (
                (True, -3.55, 1.0, 3.20, 2.20),
                (False, 3.25, 1.0, 2.60, 1.95),
            )
        else:
            wc_specs = (
                (True, -3.55, 1.0, 3.20, 2.20),
                (False, 3.55, 1.0, 3.20, 2.20),
            )

        for is_male, t_center, n_dir, w_wc, d_wc in wc_specs:
            nx_in, nz_in = n_dir * nx, n_dir * nz
            n_center = 3.25 + d_wc * 0.5
            rcx = mx + tx * t_center + nx_in * n_center
            rcz = mz + tz * t_center + nz_in * n_center
            hw, hd = w_wc * 0.5, d_wc * 0.5

            # Tiled WC floor finish
            nocol_bucket.add("Mat_WC_Tile", make_oriented_box(rcx, rcz, cy + 0.005, cy + 0.025, w_wc, d_wc, yaw))

            p_fl = (rcx - nx_in * hd - tx * hw, rcz - nz_in * hd - tz * hw)
            p_fr = (rcx - nx_in * hd + tx * hw, rcz - nz_in * hd + tz * hw)
            p_bl = (rcx + nx_in * hd - tx * hw, rcz + nz_in * hd - tz * hw)
            p_br = (rcx + nx_in * hd + tx * hw, rcz + nz_in * hd + tz * hw)

            # Front wall (at |dn| = 3.25m, 1.69m from guardrail) has a 1.6m x 2.3m open doorway + WC signage
            door_x = rcx - nx_in * hd
            door_z = rcz - nz_in * hd
            for sgn in (-1.0, 1.0):
                wing_p0 = (door_x + tx * (0.85 * sgn), door_z + tz * (0.85 * sgn))
                wing_p1 = (door_x + tx * (hw * sgn), door_z + tz * (hw * sgn))
                _add_partition_wall(wing_p0, wing_p1, cy, cy + 3.2, 0.14, "Mat_WC_Tile", (), arch_bucket, col_walls)
            _add_partition_wall(p_fl, p_fr, cy + 2.35, cy + 3.2, 0.14, "Mat_WC_Tile", (), arch_bucket, col_walls)
            sign_mat = "Mat_WC_Sign_Male" if is_male else "Mat_WC_Sign_Female"
            arch_bucket.add(
                sign_mat,
                make_oriented_box(door_x - nx_in * 0.10, door_z - nz_in * 0.10, cy + 2.45, cy + 2.82, 1.10, 0.06, yaw),
            )
            # Open 85 deg WC door leaf swung inward (+n_in) clear of doorway & corridor
            hx_d = door_x - tx * 0.78
            hz_d = door_z - tz * 0.78
            arch_bucket.add(
                "Mat_Wood_Warm",
                make_oriented_box(hx_d + nx_in * 0.68, hz_d + nz_in * 0.68, cy + 0.02, cy + 2.28, 0.05, 1.36, yaw + 0.08 * n_dir),
            )

            # Back & side walls
            _add_partition_wall(p_bl, p_br, cy, cy + 3.2, 0.14, "Mat_WC_Tile", (), arch_bucket, col_walls)
            _add_partition_wall(p_fl, p_bl, cy, cy + 3.2, 0.14, "Mat_WC_Tile", (), arch_bucket, col_walls)
            _add_partition_wall(p_fr, p_br, cy, cy + 3.2, 0.14, "Mat_WC_Tile", (), arch_bucket, col_walls)

            # Stone vanity counter + mirror + 2 faucets on -tx side wall (clear of [-0.80, +0.80] doorway)
            vx = rcx - tx * (hw - 0.24) + nx_in * 0.10
            vz = rcz - tz * (hw - 0.24) + nz_in * 0.10
            van_len = min(1.30, d_wc - 0.50)
            furn_bucket.add("Mat_Marble_Stone", make_oriented_box(vx, vz, cy + 0.76, cy + 0.86, 0.44, van_len, yaw))
            furn_bucket.add("Mat_Screen_Display", make_oriented_box(vx - tx * 0.18, vz - tz * 0.18, cy + 1.05, cy + 1.95, 0.04, van_len - 0.15, yaw))
            for fs in (-0.34, 0.34):
                furn_bucket.add("Mat_Champagne_Metal", make_cylinder_y(vx + nx_in * fs, vz + nz_in * fs, cy + 0.86, cy + 1.02, 0.03, segments=6))

            # 2 partitioned toilet stalls with ajar doors & 3D toilets along back wall (+n_in)
            for st_off in (-0.05, 0.65):
                sx_st = rcx + tx * st_off + nx_in * (hd - 0.39)
                sz_st = rcz + tz * st_off + nz_in * (hd - 0.39)
                arch_bucket.add("Mat_OffWhite_Gypsum", make_oriented_box(sx_st - tx * 0.36, sz_st - tz * 0.36, cy + 0.12, cy + 2.05, 0.05, 0.74, yaw))
                arch_bucket.add("Mat_Wood_Warm", make_oriented_box(sx_st - nx_in * 0.38 - tx * 0.10, sz_st - nz_in * 0.38 - tz * 0.10, cy + 0.12, cy + 1.95, 0.44, 0.04, yaw + 0.75 * n_dir))
                furn_bucket.add("Mat_OffWhite_Gypsum", make_oriented_box(sx_st + nx_in * 0.22, sz_st + nz_in * 0.22, cy + 0.36, cy + 0.80, 0.34, 0.16, yaw))
                furn_bucket.add("Mat_OffWhite_Gypsum", make_cylinder_y(sx_st + nx_in * 0.02, sz_st + nz_in * 0.02, cy, cy + 0.42, 0.17, segments=10))

            # 2 urinals on +tx side wall in WC NAM
            if is_male:
                for us in (-0.42, 0.02):
                    ux_u = rcx + tx * (hw - 0.18) + nx_in * us
                    uz_u = rcz + tz * (hw - 0.18) + nz_in * us
                    furn_bucket.add("Mat_OffWhite_Gypsum", make_oriented_box(ux_u, uz_u, cy + 0.52, cy + 1.18, 0.22, 0.30, yaw))


def build_interiors(
    footprint: dict,
    openings_by_floor: dict[str, list[DoorOpening]],
    col_walls: list[trimesh.Trimesh],
    col_stairs: list[trimesh.Trimesh],
) -> tuple[MaterialBucket, MaterialBucket, MaterialBucket]:
    """Builds curved floor runners, G-L-O-B-A-L lobbies, office bays, meeting rooms, pantries, canteen & WC."""
    arch_bucket = MaterialBucket()
    furn_bucket = MaterialBucket()
    nocol_bucket = MaterialBucket()

    # Warm terrazzo finish across 1F floor (outside courtyard, inside 1F slab)
    f1 = next(f for f in footprint["levels"]["floors"] if f["code"] == "1F")
    outer_1f = ensure_ccw([tuple(p) for p in f1["outer_polygon"]["vertices_2d"]])
    cy_1f = ensure_cw([tuple(p) for p in f1["courtyard_polygon"]["vertices_2d"]])
    nocol_bucket.add("Mat_Floor_Terrazzo", extrude_tris_to_slab(outer_1f, [cy_1f], [], 0.0, 0.015))

    _build_global_lobbies(footprint, arch_bucket, furn_bucket, nocol_bucket, col_walls, col_stairs)
    _build_office_bays(footprint, arch_bucket, furn_bucket, nocol_bucket, col_walls)
    _build_meeting_rooms(footprint, openings_by_floor, arch_bucket, furn_bucket, col_walls)
    _build_pantries_and_canteen(footprint, openings_by_floor, arch_bucket, furn_bucket, col_walls)
    _build_restrooms(footprint, openings_by_floor, arch_bucket, furn_bucket, nocol_bucket, col_walls)

    return arch_bucket, furn_bucket, nocol_bucket


def make_interact_signpost() -> tuple[trimesh.Trimesh, trimesh.Trimesh]:
    """Builds a 1.5m interactive kiosk centered relative to node Y (+1.5m above floor)."""
    y_floor = -1.5
    base = make_box(-0.22, 0.22, y_floor, y_floor + 0.10, -0.22, 0.22)
    post = make_box(-0.06, 0.06, y_floor + 0.10, y_floor + 1.14, -0.06, 0.06)
    beacon = make_box(-0.20, 0.20, y_floor + 1.14, y_floor + 1.46, -0.09, 0.09)
    return concat_meshes([base, post]), beacon


# ---------------------------------------------------------------------------
# Main Assembly & Self-Verification
# ---------------------------------------------------------------------------


def build_scene(footprint: dict) -> tuple[Path, dict]:
    builder = GlbBuilder()
    build_materials(builder, footprint)

    col_ground: list[trimesh.Trimesh] = []
    col_walls: list[trimesh.Trimesh] = []
    col_stairs: list[trimesh.Trimesh] = []
    col_boundary: list[trimesh.Trimesh] = []

    openings_by_floor = collect_door_openings(footprint)

    land_bucket, sculpture_bucket, tree_buckets = build_campus_landscape(
        footprint, col_ground, col_walls, col_boundary
    )
    ext_bucket, roof_bucket = build_exterior_architecture(
        footprint, openings_by_floor, col_ground, col_walls
    )
    core_bucket, stair_steps_bucket = build_vertical_cores(
        footprint, openings_by_floor, col_ground, col_walls, col_stairs
    )
    arch_bucket, furn_bucket, nocol_bucket = build_interiors(
        footprint, openings_by_floor, col_walls, col_stairs
    )

    builder.add_mesh_node("F_Ville_3_Campus_Landscape", land_bucket.to_primitives(builder))
    builder.add_mesh_node("Courtyard_L_Infinity_Sculpture", sculpture_bucket.to_primitives(builder))
    for ttype, tbucket in tree_buckets.items():
        builder.add_mesh_node(f"TreeType_{ttype}", tbucket.to_primitives(builder))

    builder.add_mesh_node("F_Ville_3_Exterior_Structure", ext_bucket.to_primitives(builder))
    builder.add_mesh_node("F_Ville_3_Green_Roofs", roof_bucket.to_primitives(builder))
    builder.add_mesh_node("F_Ville_3_Vertical_Cores", core_bucket.to_primitives(builder))
    builder.add_mesh_node("NOCOL_StairSteps", stair_steps_bucket.to_primitives(builder))
    builder.add_mesh_node("F_Ville_3_Interior_Architecture", arch_bucket.to_primitives(builder))
    builder.add_mesh_node("F_Ville_3_Interior_Furniture", furn_bucket.to_primitives(builder))
    builder.add_mesh_node("NOCOL_Interior_Details", nocol_bucket.to_primitives(builder))

    # Required P7-CR SPAWN_POINT (empty node)
    sp = footprint["spawn_point"]
    yaw = float(sp["rotation_euler_rad"][1])
    quat_y = [0.0, math.sin(yaw * 0.5), 0.0, math.cos(yaw * 0.5)]
    builder.add_empty_node("SPAWN_POINT", [float(v) for v in sp["position"]], quat_y)

    # Required P7-CR COLLIDER_* nodes
    mat_col = builder.material_indices["Mat_Collider_Invisible"]
    builder.add_mesh_node("COLLIDER_Ground", [(concat_meshes(col_ground), mat_col)])
    builder.add_mesh_node("COLLIDER_Walls", [(concat_meshes(col_walls), mat_col)])
    builder.add_mesh_node("COLLIDER_Stairs", [(concat_meshes(col_stairs), mat_col)])
    builder.add_mesh_node("COLLIDER_Boundary", [(concat_meshes(col_boundary), mat_col)])

    # Required P7-CR INTERACT_* nodes
    sign_post, sign_beacon = make_interact_signpost()
    sign_mesh_idx = builder.create_mesh(
        "InteractSignpostMesh",
        [
            (concat_meshes([sign_post, sign_beacon]), builder.material_indices["Mat_Screen_Display"]),
        ],
    )
    for pt in footprint["interact_points"]:
        builder.add_node_with_mesh(
            pt["id"],
            sign_mesh_idx,
            translation=[float(v) for v in pt["position"]],
        )

    glb_bytes = builder.save_glb(OUTPUT_GLB_PATH)
    prim_count = sum(
        len(builder.gltf.meshes[n.mesh].primitives)
        for n in builder.gltf.nodes
        if n.mesh is not None
    )
    tri_count = sum(
        builder.gltf.accessors[p.indices].count // 3
        for n in builder.gltf.nodes
        if n.mesh is not None
        for p in builder.gltf.meshes[n.mesh].primitives
    )
    summary = {
        "file": str(OUTPUT_GLB_PATH),
        "size_bytes": len(glb_bytes),
        "size_mb": round(len(glb_bytes) / (1024.0 * 1024.0), 3),
        "node_count": len(builder.gltf.nodes),
        "mesh_count": len(builder.gltf.meshes),
        "rendered_primitives": prim_count,
        "rendered_triangles": tri_count,
        "materials": len(builder.gltf.materials),
    }
    return OUTPUT_GLB_PATH, summary


def main() -> int:
    footprint = json.loads(FOOTPRINT_PATH.read_text(encoding="utf-8"))
    out_path, summary = build_scene(footprint)
    print(json.dumps(summary, indent=2, ensure_ascii=False))
    print(f"\nGenerated {out_path} successfully.")

    # Self-check via verify_fville3_real when present
    if (SCRIPT_DIR / "verify_fville3_real.py").exists():
        if str(SCRIPT_DIR) not in sys.path:
            sys.path.insert(0, str(SCRIPT_DIR))
        from verify_fville3_real import verify_glb

        ok, errors, report = verify_glb(out_path, FOOTPRINT_PATH)
        if not ok:
            print(f"\nSelf-check FAILED ({len(errors)} error(s)):", file=sys.stderr)
            for err in errors:
                print(f"  - {err}", file=sys.stderr)
            return 1
        print("Self-check PASSED:", json.dumps(report, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
