#!/usr/bin/env python3
"""Procedural 1:1 glTF 2.0 (.glb) real-world generator for FPT F-Ville 3 (Hoa Lac).

Reads `assets/f-ville-3/footprint.json` directly and builds a detailed 1:1 metric
3D campus & architectural model (`+Y` Up, `1 unit = 1m`, ground at `Y = 0`,
all node scales = `[1, 1, 1]`) with:
  - 4-story organic terraced ring (`1F`-`4F`) with white louvers, blue curtain glass,
    mullions, green roof terraces, and white circular/oval vertical cores
  - Explorable `1F`-`2F` interiors (G-L-O-B-A-L zones, office bays, meeting rooms,
    pantries, restrooms/WC) + structural `3F` workspaces & `4F` canteen pavilion
  - Walkable `1F->2F` staircases (`COLLIDER_Stairs`) & `1F-4F` elevator lobbies
  - Campus landscape (walkways, concentric courtyard, trees, sports zone, riverside park)
  - Required P7-CR scene nodes (`SPAWN_POINT`, `COLLIDER_Ground`, `COLLIDER_Walls`,
    `COLLIDER_Stairs`, `COLLIDER_Boundary`, `INTERACT_*`)

Outputs `assets/f-ville-3/f-ville-3-real.glb`.
"""

from __future__ import annotations

import json
import math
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
Point2D = tuple[float, float]


@dataclass(frozen=True)
class DoorOpening:
    """2D oriented doorway cutout applied to perimeter walls, glass, louvers, and colliders."""

    center_x: float
    center_z: float
    normal_x: float
    normal_z: float
    half_width: float
    half_depth: float
    y_top: float


# ---------------------------------------------------------------------------
# 2D Polygon & Segment Geometry Helpers (x, z plane; +X East, +Z South)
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
    while len(indices) > 3 and guard < 40000:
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


def _clip_1d_slab(a: float, b: float, limit: float) -> tuple[float, float] | None:
    """Finds interval t in [0, 1] where |a + t * b| <= limit."""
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
) -> tuple[list[tuple[float, float]], list[tuple[float, float, float]]]:
    """Splits parametric segment t in [0, 1] into solid intervals and doorway lintel intervals."""
    dx = p1[0] - p0[0]
    dz = p1[1] - p0[1]
    cuts: list[tuple[float, float, float]] = []

    for op in openings:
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


def extrude_rings_to_mesh(
    outer_ring: Sequence[Point2D],
    holes: Sequence[Sequence[Point2D]],
    y_min: float,
    y_max: float,
    include_caps: bool = True,
    include_sides: bool = True,
) -> trimesh.Trimesh:
    """Extrudes a 2D (x, z) footprint with optional holes along +Y from y_min to y_max."""
    vertices: list[list[float]] = []
    faces: list[list[int]] = []

    outer_ccw = ensure_ccw(dedupe_ring(outer_ring))
    holes_cw = [ensure_cw(dedupe_ring(h)) for h in holes]

    if include_caps:
        merged = bridge_holes_ccw(outer_ccw, holes_cw) if holes_cw else outer_ccw
        tris = ear_clip_ccw(merged)
        base_bot = len(vertices)
        for x, z in merged:
            vertices.append([x, y_min, z])
        base_top = len(vertices)
        for x, z in merged:
            vertices.append([x, y_max, z])

        for a, b, c in tris:
            faces.append([base_top + a, base_top + c, base_top + b])
            faces.append([base_bot + a, base_bot + b, base_bot + c])

    if include_sides:
        rings = [outer_ccw, *holes_cw]
        for ring in rings:
            m = len(ring)
            for i in range(m):
                x0, z0 = ring[i]
                x1, z1 = ring[(i + 1) % m]
                idx = len(vertices)
                vertices.extend(
                    [
                        [x0, y_min, z0],
                        [x1, y_min, z1],
                        [x1, y_max, z1],
                        [x0, y_max, z0],
                    ]
                )
                faces.append([idx, idx + 2, idx + 1])
                faces.append([idx, idx + 3, idx + 2])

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
    box = trimesh.creation.box(extents=(max(length_x, 1e-4), max(y1 - y0, 1e-4), max(depth_z, 1e-4)))
    if abs(yaw_rad) > 1e-6:
        rot = trimesh.transformations.rotation_matrix(yaw_rad, [0.0, 1.0, 0.0])
        box.apply_transform(rot)
    box.apply_translation((cx, (y0 + y1) * 0.5, cz))
    return box


def make_wall_segment(
    p0: Point2D,
    p1: Point2D,
    y0: float,
    y1: float,
    thickness: float,
    overlap: float = 0.08,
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


def make_ring_band(
    cx: float,
    cz: float,
    r_in: float,
    r_out: float,
    y0: float,
    y1: float,
    segments: int = 72,
    start_angle_rad: float = 0.0,
    end_angle_rad: float = 2.0 * math.pi,
) -> trimesh.Trimesh:
    """Builds a smooth annular ring band centered at (cx, cz) from y0 to y1."""
    outer_pts: list[Point2D] = []
    inner_pts: list[Point2D] = []
    full_circle = abs((end_angle_rad - start_angle_rad) - 2.0 * math.pi) < 1e-4
    if full_circle:
        for i in range(segments):
            ang = 2.0 * math.pi * i / segments
            outer_pts.append((cx + r_out * math.cos(ang), cz - r_out * math.sin(ang)))
            inner_pts.append((cx + r_in * math.cos(ang), cz - r_in * math.sin(ang)))
        return extrude_rings_to_mesh(outer_pts, [inner_pts], y0, y1)

    steps = max(4, int(segments * abs(end_angle_rad - start_angle_rad) / (2.0 * math.pi)))
    for i in range(steps + 1):
        ang = start_angle_rad + (end_angle_rad - start_angle_rad) * (i / steps)
        outer_pts.append((cx + r_out * math.cos(ang), cz - r_out * math.sin(ang)))
    for i in range(steps, -1, -1):
        ang = start_angle_rad + (end_angle_rad - start_angle_rad) * (i / steps)
        inner_pts.append((cx + r_in * math.cos(ang), cz - r_in * math.sin(ang)))
    return extrude_rings_to_mesh(outer_pts + inner_pts, [], y0, y1)


def make_oval_shell_y(
    cx: float,
    cz: float,
    y0: float,
    y1: float,
    rx: float,
    rz: float,
    thickness: float,
    segments: int = 24,
    open_angles_deg: Sequence[tuple[float, float, float]] = (),
) -> trimesh.Trimesh:
    """Builds a hollow cylindrical/oval shell with optional angular portal openings."""
    parts: list[trimesh.Trimesh] = []
    for i in range(segments):
        a0 = 2.0 * math.pi * i / segments
        a1 = 2.0 * math.pi * (i + 1) / segments
        amid_deg = math.degrees(0.5 * (a0 + a1)) % 360.0

        p0 = (cx + rx * math.cos(a0), cz + rz * math.sin(a0))
        p1 = (cx + rx * math.cos(a1), cz + rz * math.sin(a1))

        cut_y_top = None
        for od0, od1, y_top in open_angles_deg:
            # Handle wrap-around angle ranges cleanly
            d_lo = od0 % 360.0
            d_hi = od1 % 360.0
            in_gap = (
                (d_lo <= amid_deg <= d_hi)
                if d_lo <= d_hi
                else (amid_deg >= d_lo or amid_deg <= d_hi)
            )
            if in_gap:
                cut_y_top = y_top if cut_y_top is None else max(cut_y_top, y_top)

        if cut_y_top is None:
            parts.append(make_wall_segment(p0, p1, y0, y1, thickness, overlap=0.10))
        elif cut_y_top < y1 - 0.1:
            parts.append(make_wall_segment(p0, p1, cut_y_top, y1, thickness, overlap=0.10))

    return concat_meshes(parts)


def make_cylinder_y(
    cx: float,
    cz: float,
    y0: float,
    y1: float,
    radius: float,
    segments: int = 16,
) -> trimesh.Trimesh:
    cyl = trimesh.creation.cylinder(radius=radius, height=max(y1 - y0, 1e-4), sections=segments)
    rot = trimesh.transformations.rotation_matrix(math.pi * 0.5, [1.0, 0.0, 0.0])
    cyl.apply_transform(rot)
    cyl.apply_translation((cx, (y0 + y1) * 0.5, cz))
    return cyl


def make_icosphere(cx: float, cy: float, cz: float, radius: float, subdivisions: int = 1) -> trimesh.Trimesh:
    sph = trimesh.creation.icosphere(subdivisions=subdivisions, radius=radius)
    sph.apply_translation((cx, cy, cz))
    return sph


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
        self.parts.setdefault(mat_name, []).append(mesh)

    def to_primitives(self, builder: GlbBuilder) -> list[tuple[trimesh.Trimesh, int]]:
        prims: list[tuple[trimesh.Trimesh, int]] = []
        for mat_name, meshes in self.parts.items():
            prims.append((concat_meshes(meshes), builder.material_indices[mat_name]))
        return prims


# ---------------------------------------------------------------------------
# Architectural & Campus Sub-Builders
# ---------------------------------------------------------------------------


def build_materials(builder: GlbBuilder) -> None:
    """Registers non-glare, high-contrast PBR materials within SPEC/UAT calibration bounds."""
    builder.add_material("Mat_Concrete", [0.76, 0.77, 0.75, 1.0], 0.04, 0.78)
    builder.add_material("Mat_Louver_White", [0.82, 0.83, 0.81, 1.0], 0.03, 0.76)
    builder.add_material(
        "Mat_Glass_Curtain",
        [0.20, 0.42, 0.60, 0.44],
        0.14,
        0.28,
        alpha_mode="BLEND",
        double_sided=True,
    )
    builder.add_material("Mat_Mullion_Slate", [0.18, 0.21, 0.25, 1.0], 0.45, 0.52)
    builder.add_material("Mat_Ground_Asphalt", [0.24, 0.26, 0.29, 1.0], 0.0, 0.88)
    builder.add_material("Mat_Walkway_Stone", [0.62, 0.60, 0.56, 1.0], 0.0, 0.84)
    builder.add_material("Mat_Grass_Lawn", [0.24, 0.50, 0.23, 1.0], 0.0, 0.90)
    builder.add_material("Mat_GreenRoof", [0.28, 0.54, 0.25, 1.0], 0.0, 0.88)
    builder.add_material("Mat_Bark", [0.34, 0.24, 0.16, 1.0], 0.0, 0.90)
    builder.add_material("Mat_Foliage_Light", [0.30, 0.56, 0.24, 1.0], 0.0, 0.85)
    builder.add_material("Mat_Foliage_Dark", [0.18, 0.40, 0.16, 1.0], 0.0, 0.88)
    builder.add_material(
        "Mat_Water",
        [0.14, 0.36, 0.48, 0.86],
        0.10,
        0.28,
        alpha_mode="BLEND",
    )
    builder.add_material("Mat_Court_Surface", [0.56, 0.27, 0.21, 1.0], 0.0, 0.80)
    builder.add_material("Mat_Court_Lines", [0.80, 0.81, 0.79, 1.0], 0.0, 0.78)
    builder.add_material("Mat_Floor_Interior", [0.68, 0.66, 0.62, 1.0], 0.02, 0.76)
    builder.add_material("Mat_Wood_Warm", [0.52, 0.36, 0.22, 1.0], 0.0, 0.72)
    builder.add_material("Mat_Wall_Interior", [0.74, 0.73, 0.70, 1.0], 0.0, 0.82)
    builder.add_material("Mat_Dark_Accent", [0.14, 0.16, 0.20, 1.0], 0.20, 0.58)
    builder.add_material("Mat_Screen_Display", [0.18, 0.46, 0.68, 1.0], 0.10, 0.35)
    builder.add_material("Mat_WC_Tile", [0.58, 0.66, 0.70, 1.0], 0.02, 0.72)
    builder.add_material(
        "Mat_Collider_Invisible",
        [0.0, 0.0, 0.0, 0.0],
        0.0,
        1.0,
        alpha_mode="MASK",
        alpha_cutoff=0.5,
    )


def build_campus_landscape(
    footprint: dict,
    col_ground: list[trimesh.Trimesh],
    col_boundary: list[trimesh.Trimesh],
) -> tuple[MaterialBucket, MaterialBucket]:
    """Builds campus ground, walkways, courtyard lawn, sports court, river park, and trees."""
    land_bucket = MaterialBucket()
    tree_bucket = MaterialBucket()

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

    # Ground terrain split around the sunken West river channel so water sits cleanly at Y=-0.18m
    land_bucket.add("Mat_Grass_Lawn", make_box(min_x, rx0, -0.5, 0.0, min_z, max_z))
    land_bucket.add("Mat_Grass_Lawn", make_box(rx1, max_x, -0.5, 0.0, min_z, max_z))
    land_bucket.add("Mat_Grass_Lawn", make_box(rx0, rx1, -0.5, 0.0, min_z, rz0))
    land_bucket.add("Mat_Grass_Lawn", make_box(rx0, rx1, -0.5, 0.0, rz1, max_z))
    land_bucket.add("Mat_Ground_Asphalt", make_box(rx0, rx1, -0.8, -0.45, rz0, rz1))
    land_bucket.add("Mat_Water", make_box(rx0 + 0.2, rx1 - 0.2, -0.25, -0.15, rz0 + 0.2, rz1 - 0.2))

    # River stone embankment curbs
    curb_w = 0.6
    land_bucket.add("Mat_Concrete", make_box(rx0 - curb_w, rx0, -0.3, 0.10, rz0 - curb_w, rz1 + curb_w))
    land_bucket.add("Mat_Concrete", make_box(rx1, rx1 + curb_w, -0.3, 0.10, rz0 - curb_w, rz1 + curb_w))
    land_bucket.add("Mat_Concrete", make_box(rx0, rx1, -0.3, 0.10, rz0 - curb_w, rz0))
    land_bucket.add("Mat_Concrete", make_box(rx0, rx1, -0.3, 0.10, rz1, rz1 + curb_w))

    # Walkable ground collider covering full campus at Y=0 (prevents falling into river channel)
    col_ground.append(make_box(min_x, max_x, -0.5, 0.0, min_z, max_z))

    # Perimeter campus curb & COLLIDER_Boundary (3.2m tall invisible fence along campus_boundary)
    b_thick = 0.8
    col_boundary.extend(
        [
            make_box(min_x - b_thick, min_x, -0.5, 3.5, min_z - b_thick, max_z + b_thick),
            make_box(max_x, max_x + b_thick, -0.5, 3.5, min_z - b_thick, max_z + b_thick),
            make_box(min_x, max_x, -0.5, 3.5, min_z - b_thick, min_z),
            make_box(min_x, max_x, -0.5, 3.5, max_z, max_z + b_thick),
        ]
    )
    # Visible low perimeter border stone curb + subtle fence posts
    land_bucket.add("Mat_Concrete", make_box(min_x, min_x + 0.4, 0.0, 0.35, min_z, max_z))
    land_bucket.add("Mat_Concrete", make_box(max_x - 0.4, max_x, 0.0, 0.35, min_z, max_z))
    land_bucket.add("Mat_Concrete", make_box(min_x, max_x, 0.0, 0.35, min_z, min_z + 0.4))
    land_bucket.add("Mat_Concrete", make_box(min_x, max_x, 0.0, 0.35, max_z - 0.4, max_z))

    # Central courtyard turf pad (+0.015m proud of terrain)
    f1 = [f for f in footprint["levels"]["floors"] if f["code"] == "1F"][0]
    cy_1f = [tuple(p) for p in f1["courtyard_polygon"]["vertices_2d"]]
    land_bucket.add("Mat_Grass_Lawn", extrude_rings_to_mesh(cy_1f, [], 0.0, 0.02))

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
                make_ring_band(cx, cz, r - w * 0.5, r + w * 0.5, 0.0, 0.035, segments=72),
            )

    # Arrival forecourt paving plaza connecting East Promenade to Main Lobby G
    land_bucket.add("Mat_Walkway_Stone", make_box(62.0, 92.0, 0.0, 0.035, -9.0, 9.0))

    # Outdoor Recreation & Sports Zone (SE quadrant)
    rec = land["recreation_zone"]
    court = rec["court"]
    ccx, _, ccz = court["center"]
    cw, cd = float(court["size_m"][0]), float(court["size_m"][1])
    land_bucket.add(
        "Mat_Court_Surface",
        make_box(ccx - cw * 0.5, ccx + cw * 0.5, 0.0, 0.04, ccz - cd * 0.5, ccz + cd * 0.5),
    )
    # Crisp court perimeter lines, center line & center circle
    lw = 0.16
    land_bucket.add(
        "Mat_Court_Lines",
        make_box(ccx - cw * 0.5, ccx + cw * 0.5, 0.04, 0.055, ccz - cd * 0.5, ccz - cd * 0.5 + lw),
    )
    land_bucket.add(
        "Mat_Court_Lines",
        make_box(ccx - cw * 0.5, ccx + cw * 0.5, 0.04, 0.055, ccz + cd * 0.5 - lw, ccz + cd * 0.5),
    )
    land_bucket.add(
        "Mat_Court_Lines",
        make_box(ccx - cw * 0.5, ccx - cw * 0.5 + lw, 0.04, 0.055, ccz - cd * 0.5, ccz + cd * 0.5),
    )
    land_bucket.add(
        "Mat_Court_Lines",
        make_box(ccx + cw * 0.5 - lw, ccx + cw * 0.5, 0.04, 0.055, ccz - cd * 0.5, ccz + cd * 0.5),
    )
    land_bucket.add(
        "Mat_Court_Lines",
        make_box(ccx - lw * 0.5, ccx + lw * 0.5, 0.04, 0.055, ccz - cd * 0.5, ccz + cd * 0.5),
    )
    land_bucket.add("Mat_Court_Lines", make_ring_band(ccx, ccz, 1.8, 1.98, 0.04, 0.055, segments=32))
    # Basketball backboards at East & West ends of court
    for end_x, dir_s in ((ccx - cw * 0.5 + 0.6, 1.0), (ccx + cw * 0.5 - 0.6, -1.0)):
        land_bucket.add("Mat_Mullion_Slate", make_box(end_x - 0.1, end_x + 0.1, 0.0, 3.3, ccz - 0.1, ccz + 0.1))
        land_bucket.add(
            "Mat_Louver_White",
            make_box(end_x + dir_s * 0.35 - 0.06, end_x + dir_s * 0.35 + 0.06, 2.7, 3.6, ccz - 0.9, ccz + 0.9),
        )

    # Park benches & landscaped planters
    for bx, _, bz in rec["benches"]:
        land_bucket.add("Mat_Wood_Warm", make_box(bx - 1.0, bx + 1.0, 0.40, 0.48, bz - 0.32, bz + 0.32))
        land_bucket.add("Mat_Wood_Warm", make_box(bx - 1.0, bx + 1.0, 0.55, 0.90, bz - 0.32, bz - 0.24))
        land_bucket.add("Mat_Dark_Accent", make_box(bx - 0.85, bx - 0.72, 0.0, 0.40, bz - 0.28, bz + 0.28))
        land_bucket.add("Mat_Dark_Accent", make_box(bx + 0.72, bx + 0.85, 0.0, 0.40, bz - 0.28, bz + 0.28))

    for px, _, pz in rec["planters"]:
        land_bucket.add("Mat_Concrete", make_box(px - 1.1, px + 1.1, 0.0, 0.55, pz - 1.1, pz + 1.1))
        land_bucket.add("Mat_GreenRoof", make_box(px - 0.9, px + 0.9, 0.45, 0.60, pz - 0.9, pz + 0.9))
        tree_bucket.add("Mat_Foliage_Dark", make_icosphere(px, 0.85, pz, 0.75, subdivisions=1))

    # Multi-size Campus Trees (18 trees from footprint.json)
    for t in land["trees"]:
        tx, ty, tz = float(t["position"][0]), float(t["position"][1]), float(t["position"][2])
        h = float(t["height_m"])
        r = float(t["canopy_radius_m"])
        trunk_h = h * 0.45
        trunk_r = max(0.18, r * 0.11)
        tree_bucket.add("Mat_Bark", make_cylinder_y(tx, tz, ty, ty + trunk_h, trunk_r, segments=8))
        tree_bucket.add(
            "Mat_Foliage_Dark",
            make_icosphere(tx, ty + trunk_h + r * 0.45, tz, r * 0.88, subdivisions=1),
        )
        tree_bucket.add(
            "Mat_Foliage_Light",
            make_icosphere(tx + r * 0.22, ty + trunk_h + r * 0.82, tz - r * 0.18, r * 0.66, subdivisions=1),
        )
        tree_bucket.add(
            "Mat_Foliage_Light",
            make_icosphere(tx - r * 0.20, ty + trunk_h + r * 0.72, tz + r * 0.22, r * 0.58, subdivisions=1),
        )

    return land_bucket, tree_bucket


def _adjust_2f_courtyard_for_stairwells(cy_pts: list[Point2D]) -> list[Point2D]:
    """Recesses 2F courtyard polygon slightly around walkable 1F->2F stairs for full headroom."""
    out: list[Point2D] = []
    for x, z in cy_pts:
        # East stair ramp: x in [32.5, 38.5], z in [-6.7, -4.3]
        if x > 30.0 and -7.5 <= z <= -3.5:
            out.append((36.2, z))
        # West stair ramp: x=-35.5, z in [-3.5, 3.5]
        elif x < -30.0 and -4.5 <= z <= 4.5:
            out.append((-37.2, z))
        else:
            out.append((x, z))
    return out


def _build_facade_ring(
    ring_pts: Sequence[Point2D],
    y0: float,
    y1: float,
    openings: Sequence[DoorOpening],
    bucket: MaterialBucket,
    col_walls: list[trimesh.Trimesh],
    include_louvers: bool = True,
) -> None:
    """Builds recessed blue curtain glass, mullions, horizontal white louvers & wall colliders."""
    n = len(ring_pts)
    glass_thick = 0.14
    col_thick = 0.42
    mullion_step = 2

    # Horizontal white louver heights inside [y0, y1]
    louver_ys = [y0 + 0.9, y0 + 1.9, y0 + 2.9] if (y1 - y0) >= 3.5 else [y0 + 0.9, y0 + 2.0]

    for i in range(n):
        p0 = ring_pts[i]
        p1 = ring_pts[(i + 1) % n]
        dx = p1[0] - p0[0]
        dz = p1[1] - p0[1]
        seg_len = math.hypot(dx, dz)
        if seg_len < 1e-3:
            continue

        solids, lintels = split_segment_by_openings(p0, p1, openings)

        for t0, t1 in solids:
            sp0 = (p0[0] + t0 * dx, p0[1] + t0 * dz)
            sp1 = (p0[0] + t1 * dx, p0[1] + t1 * dz)
            bucket.add("Mat_Glass_Curtain", make_wall_segment(sp0, sp1, y0, y1, glass_thick, overlap=0.05))
            col_walls.append(make_wall_segment(sp0, sp1, y0, y1, col_thick, overlap=0.10))

            if include_louvers:
                # Offset louver fins slightly outward along segment normal
                nx, nz = dz / seg_len, -dx / seg_len
                # Note: outer CCW ring has outward normal (+dz, -dx); CW courtyard ring also has outward-to-void normal (+dz, -dx)
                lp0 = (sp0[0] + nx * 0.28, sp0[1] + nz * 0.28)
                lp1 = (sp1[0] + nx * 0.28, sp1[1] + nz * 0.28)
                for ly in louver_ys:
                    if ly + 0.14 < y1:
                        bucket.add(
                            "Mat_Louver_White",
                            make_wall_segment(lp0, lp1, ly, ly + 0.14, 0.26, overlap=0.06),
                        )

        for t0, t1, door_y_top in lintels:
            if door_y_top < y1 - 0.1:
                lp0 = (p0[0] + t0 * dx, p0[1] + t0 * dz)
                lp1 = (p0[0] + t1 * dx, p0[1] + t1 * dz)
                bucket.add("Mat_Concrete", make_wall_segment(lp0, lp1, door_y_top, y1, 0.36, overlap=0.06))
                col_walls.append(make_wall_segment(lp0, lp1, door_y_top, y1, col_thick, overlap=0.10))

        # Mullion vertical fins at every 2nd vertex if not inside a doorway opening
        if i % mullion_step == 0:
            inside_door = any(
                (t0 <= 0.02 and t1 >= 0.0) or abs(t0) < 0.02 for t0, t1, _ in lintels
            )
            if not inside_door:
                bucket.add(
                    "Mat_Mullion_Slate",
                    make_box(p0[0] - 0.10, p0[0] + 0.10, y0, y1, p0[1] - 0.10, p0[1] + 0.10),
                )


def _build_guardrail_ring(
    ring_pts: Sequence[Point2D],
    y_base: float,
    height: float,
    openings: Sequence[DoorOpening],
    bucket: MaterialBucket,
    col_walls: list[trimesh.Trimesh],
) -> None:
    """Builds a 1.15m glass + slate-rail safety parapet/guardrail along terrace edges."""
    n = len(ring_pts)
    for i in range(n):
        p0 = ring_pts[i]
        p1 = ring_pts[(i + 1) % n]
        dx = p1[0] - p0[0]
        dz = p1[1] - p0[1]
        solids, _ = split_segment_by_openings(p0, p1, openings)
        for t0, t1 in solids:
            sp0 = (p0[0] + t0 * dx, p0[1] + t0 * dz)
            sp1 = (p0[0] + t1 * dx, p0[1] + t1 * dz)
            bucket.add("Mat_Glass_Curtain", make_wall_segment(sp0, sp1, y_base, y_base + height - 0.08, 0.08))
            bucket.add("Mat_Mullion_Slate", make_wall_segment(sp0, sp1, y_base + height - 0.08, y_base + height, 0.12))
            col_walls.append(make_wall_segment(sp0, sp1, y_base, y_base + height, 0.30, overlap=0.08))


def build_exterior_architecture(
    footprint: dict,
    col_ground: list[trimesh.Trimesh],
    col_walls: list[trimesh.Trimesh],
) -> MaterialBucket:
    """Builds 4-story terraced slabs, louvers, curtain glass, green roofs & doorway portals."""
    ext_bucket = MaterialBucket()
    floors = {f["code"]: f for f in footprint["levels"]["floors"]}

    outer_1f = ensure_ccw([tuple(p) for p in floors["1F"]["outer_polygon"]["vertices_2d"]])
    cy_1f = ensure_cw([tuple(p) for p in floors["1F"]["courtyard_polygon"]["vertices_2d"]])
    outer_2f = ensure_ccw([tuple(p) for p in floors["2F"]["outer_polygon"]["vertices_2d"]])
    cy_2f_raw = ensure_cw([tuple(p) for p in floors["2F"]["courtyard_polygon"]["vertices_2d"]])
    cy_2f = ensure_cw(_adjust_2f_courtyard_for_stairwells(cy_2f_raw))
    outer_3f = ensure_ccw([tuple(p) for p in floors["3F"]["outer_polygon"]["vertices_2d"]])
    cy_3f = ensure_cw([tuple(p) for p in floors["3F"]["courtyard_polygon"]["vertices_2d"]])
    outer_4f = ensure_ccw([tuple(p) for p in floors["4F"]["outer_polygon"]["vertices_2d"]])

    y1_top = float(floors["1F"]["elevation_max_m"])  # 5.0
    y2_top = float(floors["2F"]["elevation_max_m"])  # 9.0
    y3_top = float(floors["3F"]["elevation_max_m"])  # 13.0
    y4_top = float(floors["4F"]["elevation_max_m"])  # 17.2

    slab_t = 0.35

    # Floor / Ceiling Slabs
    # 2F floor slab (4.65..5.00), 3F floor slab (8.65..9.00), 4F floor / 3F roof slab (12.65..13.00), 4F roof (16.80..17.20)
    slab_2f = extrude_rings_to_mesh(outer_2f, [cy_2f], y1_top - slab_t, y1_top)
    slab_3f = extrude_rings_to_mesh(outer_3f, [cy_3f], y2_top - slab_t, y2_top)
    slab_4f_deck = extrude_rings_to_mesh(outer_3f, [cy_3f], y3_top - slab_t, y3_top)
    slab_4f_roof = extrude_rings_to_mesh(outer_4f, [], y4_top - 0.40, y4_top)
    # 4F elevator lobby bridge connecting East Elevator Bank (35.5, 5.5) cleanly to 4F Canteen
    elev_4f_bridge = make_box(36.0, 40.5, y3_top - slab_t, y3_top, 2.2, 8.8)

    for s in (slab_2f, slab_3f, slab_4f_deck, slab_4f_roof, elev_4f_bridge):
        ext_bucket.add("Mat_Concrete", s)
    for walkable in (slab_2f, slab_3f, slab_4f_deck, elev_4f_bridge):
        col_ground.append(walkable)

    # Terraced Green Roofs & Parapet Edges on 1F setback (Y=5.0), 2F setback (Y=9.0), 3F Sky Garden (Y=13.0), 4F Roof (Y=17.2)
    # 1F roof terrace: outer_1f minus outer_2f
    terrace_1f = extrude_rings_to_mesh(outer_1f, [ensure_cw(outer_2f)], y1_top - slab_t, y1_top)
    ext_bucket.add("Mat_Concrete", terrace_1f)
    ext_bucket.add(
        "Mat_GreenRoof",
        extrude_rings_to_mesh(
            offset_polygon_ccw(outer_1f, 0.35),
            [ensure_cw(offset_polygon_ccw(outer_2f, -0.35))],
            y1_top,
            y1_top + 0.08,
        ),
    )

    # 2F roof terrace: outer_2f minus outer_3f
    terrace_2f = extrude_rings_to_mesh(outer_2f, [ensure_cw(outer_3f)], y2_top - slab_t, y2_top)
    ext_bucket.add("Mat_Concrete", terrace_2f)
    ext_bucket.add(
        "Mat_GreenRoof",
        extrude_rings_to_mesh(
            offset_polygon_ccw(outer_2f, 0.35),
            [ensure_cw(offset_polygon_ccw(outer_3f, -0.35))],
            y2_top,
            y2_top + 0.08,
        ),
    )

    # 3F Sky Garden terrace: outer_3f minus cy_3f minus outer_4f (13.0m)
    ext_bucket.add(
        "Mat_GreenRoof",
        extrude_rings_to_mesh(
            offset_polygon_ccw(outer_3f, 0.45),
            [cy_3f, ensure_cw(offset_polygon_ccw(outer_4f, -0.5))],
            y3_top,
            y3_top + 0.07,
        ),
    )
    # Sky Garden paved perimeter walkway & safety guardrails at Y=13.0m
    sky_garden_openings = [
        DoorOpening(18.78, 35.32, 0.47, 0.88, 2.8, 6.5, 16.2),
        DoorOpening(38.0, 5.5, 1.0, 0.0, 3.4, 3.6, 16.4),
    ]
    _build_guardrail_ring(
        offset_polygon_ccw(outer_3f, 0.25), y3_top, 1.15, sky_garden_openings, ext_bucket, col_walls
    )
    _build_guardrail_ring(
        offset_polygon_ccw(ensure_ccw(cy_3f), -0.25), y3_top, 1.15, sky_garden_openings, ext_bucket, col_walls
    )

    # 4F Roof green deck + low parapet
    ext_bucket.add(
        "Mat_GreenRoof",
        extrude_rings_to_mesh(offset_polygon_ccw(outer_4f, 0.5), [], y4_top, y4_top + 0.08),
    )

    # Doorways & Portal Openings per Floor
    openings_1f_outer = [
        DoorOpening(65.3, 0.0, 1.0, 0.0, 5.0, 3.5, 4.2),   # door_main_east_portal
        DoorOpening(-62.3, 0.0, -1.0, 0.0, 3.0, 4.5, 3.8), # door_west_reception
    ]
    openings_1f_cy = [
        DoorOpening(35.5, 0.0, -1.0, 0.0, 3.0, 3.5, 3.8),   # door_courtyard_east
        DoorOpening(-35.5, 0.0, 1.0, 0.0, 2.5, 3.5, 3.8),   # West courtyard access
        DoorOpening(35.5, -5.5, -1.0, 0.0, 2.6, 4.0, 4.6),  # stair_core_east
        DoorOpening(0.0, -29.5, 0.0, 1.0, 3.8, 3.5, 4.6),   # stair_core_north
        DoorOpening(-35.5, 0.0, 1.0, 0.0, 3.2, 4.0, 4.6),   # stair_core_west
        DoorOpening(35.5, 5.5, -1.0, 0.0, 3.2, 3.5, 4.4),   # elevator_core_east_main 1F
    ]
    openings_2f_cy = [
        DoorOpening(35.8, -6.8, -1.0, 0.0, 4.2, 4.8, 8.6),  # stair_core_east 2F landing + connector
        DoorOpening(-2.5, -29.5, 0.0, 1.0, 4.0, 4.0, 8.6),  # stair_core_north 2F landing
        DoorOpening(-37.2, 1.5, 1.0, 0.0, 4.2, 4.5, 8.6),   # stair_core_west 2F landing
        DoorOpening(35.5, 5.5, -1.0, 0.0, 3.2, 3.5, 8.4),   # elevator_core_east_main 2F
    ]
    openings_3f_cy = [
        DoorOpening(35.5, 5.5, -1.0, 0.0, 3.2, 3.5, 12.4),  # elevator_core_east_main 3F
    ]
    openings_4f_outer = [
        DoorOpening(18.78, 35.32, 0.47, 0.88, 2.8, 6.5, 16.2), # door_4f_canteen_terrace
        DoorOpening(38.0, 5.5, 1.0, 0.0, 3.2, 3.5, 16.4),      # elevator_core_east_main 4F
    ]

    # Build Curtain Glass + Louvers + Wall Colliders for 1F - 4F
    _build_facade_ring(offset_polygon_ccw(outer_1f, 0.25), 0.0, y1_top - slab_t, openings_1f_outer, ext_bucket, col_walls)
    _build_facade_ring(offset_polygon_ccw(cy_1f, -0.25), 0.0, y1_top - slab_t, openings_1f_cy, ext_bucket, col_walls)

    _build_facade_ring(offset_polygon_ccw(outer_2f, 0.25), y1_top, y2_top - slab_t, [], ext_bucket, col_walls)
    _build_facade_ring(offset_polygon_ccw(cy_2f, -0.25), y1_top, y2_top - slab_t, openings_2f_cy, ext_bucket, col_walls)

    _build_facade_ring(offset_polygon_ccw(outer_3f, 0.25), y2_top, y3_top - slab_t, [], ext_bucket, col_walls)
    _build_facade_ring(offset_polygon_ccw(cy_3f, -0.25), y2_top, y3_top - slab_t, openings_3f_cy, ext_bucket, col_walls)

    _build_facade_ring(offset_polygon_ccw(outer_4f, 0.25), y3_top, y4_top - 0.40, openings_4f_outer, ext_bucket, col_walls)

    # Architectural Portal Doorway Frames (jambs + transom header, zero blocking center!)
    for dw in footprint["doorways"]:
        dx, dy, dz = float(dw["position"][0]), float(dw["position"][1]), float(dw["position"][2])
        nx, _, nz = float(dw["facing_normal"][0]), float(dw["facing_normal"][1]), float(dw["facing_normal"][2])
        w = float(dw["width_m"])
        h = float(dw["height_m"])
        yaw = math.atan2(-nz, nx) + math.pi * 0.5
        tx, tz = math.cos(yaw), -math.sin(yaw)

        for side in (-1.0, 1.0):
            jx = dx + tx * (w * 0.5 + 0.12) * side
            jz = dz + tz * (w * 0.5 + 0.12) * side
            ext_bucket.add("Mat_Mullion_Slate", make_oriented_box(jx, jz, dy, dy + h, 0.24, 0.42, yaw))
        ext_bucket.add("Mat_Mullion_Slate", make_oriented_box(dx, dz, dy + h, dy + h + 0.28, w + 0.48, 0.46, yaw))

    return ext_bucket


def build_vertical_cores(
    footprint: dict,
    col_ground: list[trimesh.Trimesh],
    col_walls: list[trimesh.Trimesh],
    col_stairs: list[trimesh.Trimesh],
) -> MaterialBucket:
    """Builds white oval/circular stair & elevator cores, walkable 1F->2F stairs, and 1F-4F lobbies."""
    core_bucket = MaterialBucket()
    floors = {f["code"]: f for f in footprint["levels"]["floors"]}
    floor_y = {code: float(f["elevation_min_m"]) for code, f in floors.items()}

    # 1. Stair Cores
    for st in footprint["stair_cores"]:
        cx, cy, cz = float(st["center"][0]), float(st["center"][1]), float(st["center"][2])
        rx = float(st["radius_x_m"])
        rz = float(st["radius_z_m"])
        max_fl = st["floors"][-1]
        y_top = float(floors[max_fl]["elevation_max_m"])

        # Open angular portals matching the ramp approach, exit, and 2F ring bridge
        rs = st["ramp_start"]
        re = st["ramp_end"]
        ang_s = math.degrees(math.atan2(rs[2] - cz, rs[0] - cx)) % 360.0
        ang_e = math.degrees(math.atan2(re[2] - cz, re[0] - cx)) % 360.0
        open_angles = [
            (ang_s - 50.0, ang_s + 50.0, y_top),
            (ang_e - 55.0, ang_e + 55.0, y_top),
        ]
        if st["id"] == "stair_core_east":
            open_angles.append((255.0, 345.0, y_top))
        elif st["id"] == "stair_core_north":
            open_angles.append((210.0, 310.0, y_top))
        elif st["id"] == "stair_core_west":
            open_angles.append((130.0, 225.0, y_top))

        # Curved white structural core enclosure walls
        shell = make_oval_shell_y(cx, cz, cy, y_top, rx, rz, 0.28, segments=20, open_angles_deg=open_angles)
        core_bucket.add("Mat_Louver_White", shell)
        col_shell = make_oval_shell_y(
            cx, cz, cy, y_top, rx + 0.15, rz + 0.15, 0.30, segments=20, open_angles_deg=[
                (a0 - 10.0, a1 + 10.0, y_top) for a0, a1, _ in open_angles
            ]
        )
        col_walls.append(col_shell)

        # Build visual stepped staircase + handrails + smooth inclined COLLIDER_Stairs ramp
        sx, sy, sz = float(rs[0]), float(rs[1]), float(rs[2])
        ex, ey, ez = float(re[0]), float(re[1]), float(re[2])
        w = float(st["width_m"])
        dx, dz = ex - sx, ez - sz
        horiz_len = math.hypot(dx, dz)
        rise = ey - sy
        yaw = math.atan2(-dz, dx)

        steps = 20
        step_len = horiz_len / steps
        step_rise = rise / steps
        for k in range(steps):
            t = (k + 0.5) / steps
            tx = sx + dx * t
            tz = sz + dz * t
            ty_top = sy + rise * ((k + 1) / steps)
            ty_bot = max(sy, ty_top - step_rise - 0.18)
            core_bucket.add(
                "Mat_Concrete",
                make_oriented_box(tx, tz, ty_bot, ty_top, step_len + 0.06, w, yaw),
            )

        # Handrails on both sides of staircase
        slope_angle = math.atan2(rise, horiz_len)
        slope_len = math.hypot(horiz_len, rise)
        nx, nz = -dz / horiz_len, dx / horiz_len
        for side in (-1.0, 1.0):
            rx_off = nx * (w * 0.5 - 0.06) * side
            rz_off = nz * (w * 0.5 - 0.06) * side
            rail = trimesh.creation.box(extents=(slope_len, 0.06, 0.06))
            pitch_mat = trimesh.transformations.rotation_matrix(slope_angle, [0.0, 0.0, 1.0])
            yaw_mat = trimesh.transformations.rotation_matrix(yaw, [0.0, 1.0, 0.0])
            rail.apply_transform(yaw_mat @ pitch_mat)
            rail.apply_translation(((sx + ex) * 0.5 + rx_off, (sy + ey) * 0.5 + 0.95, (sz + ez) * 0.5 + rz_off))
            core_bucket.add("Mat_Mullion_Slate", rail)

            for post_t in (0.05, 0.5, 0.95):
                px = sx + dx * post_t + rx_off
                pz = sz + dz * post_t + rz_off
                py = sy + rise * post_t
                core_bucket.add("Mat_Mullion_Slate", make_box(px - 0.03, px + 0.03, py, py + 0.95, pz - 0.03, pz + 0.03))

        if st.get("walkable_1f_to_2f"):
            # Smooth inclined ramp slab (vertical end faces so every top face has normal_y >= 0.76)
            ux, uz = dx / horiz_len, dz / horiz_len
            sx_e, sz_e = sx - ux * 0.25, sz - uz * 0.25
            ex_e, ez_e = ex + ux * 0.25, ez + uz * 0.25
            hw = w * 0.5
            ramp_verts = np.array(
                [
                    [sx_e - nx * hw, sy - 0.22, sz_e - nz * hw],
                    [ex_e - nx * hw, ey - 0.22, ez_e - nz * hw],
                    [ex_e - nx * hw, ey,        ez_e - nz * hw],
                    [sx_e - nx * hw, sy,        sz_e - nz * hw],
                    [sx_e + nx * hw, sy - 0.22, sz_e + nz * hw],
                    [ex_e + nx * hw, ey - 0.22, ez_e + nz * hw],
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

            # 2F landing + bridge connecting ramp_end cleanly into the 2F floor ring
            if st["id"] == "stair_core_east":
                landings = [
                    make_box(31.2, 34.4, ey - 0.35, ey, -9.2, -4.0),
                    make_box(31.2, 37.8, ey - 0.35, ey, -9.2, -6.8),
                ]
            elif st["id"] == "stair_core_north":
                landings = [
                    make_box(-5.5, -2.0, ey - 0.35, ey, -32.2, -28.0),
                ]
            elif st["id"] == "stair_core_west":
                landings = [
                    make_box(-38.6, -34.0, ey - 0.35, ey, 2.0, 5.2),
                ]
            else:
                lx0 = ex + ux * 1.1
                lz0 = ez + uz * 1.1
                landings = [make_oriented_box(lx0, lz0, ey - 0.35, ey, 3.0, w + 1.4, yaw)]

            for ld in landings:
                core_bucket.add("Mat_Concrete", ld)
                col_ground.append(ld)

    # 2. Elevator Cores (1F-4F East Main & 1F-3F West)
    for el in footprint["elevator_cores"]:
        cx, cy, cz = float(el["center"][0]), float(el["center"][1]), float(el["center"][2])
        r = float(el["radius_m"])
        served = el["floors_served"]
        y_top = float(floors[served[-1]]["elevation_max_m"])

        # Keep shaft cylinder radius compact (r - 1.55m = 2.25m for east main) so lobby at x=38.2..39.5 is wide open!
        shaft_r = max(1.6, r - 1.55)
        shaft = make_cylinder_y(cx, cz, cy, y_top, shaft_r, segments=24)
        core_bucket.add("Mat_Louver_White", shaft)
        col_walls.append(shaft)

        # Curved structural fin columns around core perimeter (leaving +X lobby open)
        for ang_deg in (90.0, 135.0, 180.0, 225.0, 270.0):
            ang = math.radians(ang_deg)
            px = cx + (r - 0.25) * math.cos(ang)
            pz = cz + (r - 0.25) * math.sin(ang)
            col_walls.append(make_cylinder_y(px, pz, cy, y_top, 0.24, segments=10))
            core_bucket.add("Mat_Louver_White", make_cylinder_y(px, pz, cy, y_top, 0.24, segments=10))

        # Metallic elevator doors + illuminated call panel + floor signage on each served floor (+X lobby side)
        door_x = cx + shaft_r
        for fl_code in served:
            fy = floor_y[fl_code]
            core_bucket.add("Mat_Mullion_Slate", make_box(door_x - 0.08, door_x + 0.14, fy, fy + 2.35, cz - 1.05, cz - 0.04))
            core_bucket.add("Mat_Mullion_Slate", make_box(door_x - 0.08, door_x + 0.14, fy, fy + 2.35, cz + 0.04, cz + 1.05))
            core_bucket.add("Mat_Concrete", make_box(door_x - 0.05, door_x + 0.22, fy + 2.35, fy + 2.65, cz - 1.25, cz + 1.25))
            # Glowing floor display plaque above elevator frame
            core_bucket.add("Mat_Screen_Display", make_box(door_x + 0.16, door_x + 0.26, fy + 2.40, fy + 2.60, cz - 0.35, cz + 0.35))

    return core_bucket


def _add_desk_unit(bucket: MaterialBucket, cx: float, cy: float, cz: float, yaw: float) -> None:
    """Adds a workstation desk + chair + dual monitor setup oriented at `yaw`."""
    bucket.add("Mat_Wood_Warm", make_oriented_box(cx, cz, cy + 0.72, cy + 0.76, 1.5, 0.75, yaw))
    bucket.add("Mat_Dark_Accent", make_oriented_box(cx, cz, cy, cy + 0.72, 1.38, 0.08, yaw))
    # Dual monitors slightly toward back of desk
    nx, nz = math.sin(yaw), math.cos(yaw)
    tx, tz = math.cos(yaw), -math.sin(yaw)
    for side in (-0.34, 0.34):
        mx = cx + nx * (-0.18) + tx * side
        mz = cz + nz * (-0.18) + tz * side
        bucket.add("Mat_Dark_Accent", make_oriented_box(mx, mz, cy + 0.76, cy + 0.88, 0.12, 0.08, yaw))
        bucket.add("Mat_Screen_Display", make_oriented_box(mx, mz, cy + 0.88, cy + 1.22, 0.56, 0.04, yaw))
    # Ergonomic chair in front of desk
    chx = cx + nx * 0.62
    chz = cz + nz * 0.62
    bucket.add("Mat_Dark_Accent", make_oriented_box(chx, chz, cy + 0.42, cy + 0.48, 0.46, 0.46, yaw))
    bucket.add("Mat_Dark_Accent", make_oriented_box(chx, chz, cy, cy + 0.42, 0.08, 0.08, yaw))
    bucket.add("Mat_Dark_Accent", make_oriented_box(chx + nx * 0.20, chz + nz * 0.20, cy + 0.48, cy + 0.96, 0.44, 0.06, yaw))


def _build_room_enclosure(
    arch_bucket: MaterialBucket,
    col_walls: list[trimesh.Trimesh],
    cx: float,
    cy: float,
    cz: float,
    w: float,
    d: float,
    h: float,
    yaw: float,
    door_width: float = 2.4,
    glass_front: bool = True,
) -> None:
    """Builds a rectangular room partition box oriented at `yaw` with an open doorway facing the ring center."""
    # Local axes: +local_z points inward toward building center (0, 0) where the corridor sits
    nx, nz = math.sin(yaw), math.cos(yaw)
    tx, tz = math.cos(yaw), -math.sin(yaw)

    hw, hd = w * 0.5, d * 0.5
    wall_t = 0.18

    # Back wall (-hd)
    bx, bz = cx - nx * hd, cz - nz * hd
    arch_bucket.add("Mat_Wall_Interior", make_oriented_box(bx, bz, cy, cy + h, w, wall_t, yaw))
    col_walls.append(make_oriented_box(bx, bz, cy, cy + h, w, wall_t, yaw))

    # Left & Right side walls (-hw, +hw)
    for side in (-1.0, 1.0):
        sx, sz = cx + tx * hw * side, cz + tz * hw * side
        arch_bucket.add("Mat_Wall_Interior", make_oriented_box(sx, sz, cy, cy + h, wall_t, d, yaw))
        col_walls.append(make_oriented_box(sx, sz, cy, cy + h, wall_t, d, yaw))

    # Front corridor wall (+hd) with centered open doorway (`door_width`)
    fx, fz = cx + nx * hd, cz + nz * hd
    wing_w = max(0.4, (w - door_width) * 0.5)
    front_mat = "Mat_Glass_Curtain" if glass_front else "Mat_Wall_Interior"
    for side in (-1.0, 1.0):
        offset_t = (door_width * 0.5 + wing_w * 0.5) * side
        wx, wz = fx + tx * offset_t, fz + tz * offset_t
        arch_bucket.add(front_mat, make_oriented_box(wx, wz, cy, cy + h, wing_w, wall_t, yaw))
        col_walls.append(make_oriented_box(wx, wz, cy, cy + h, wing_w, wall_t, yaw))
    # Transom above doorway (y + 2.5 .. y + h)
    if h > 2.6:
        arch_bucket.add("Mat_Wall_Interior", make_oriented_box(fx, fz, cy + 2.5, cy + h, door_width, wall_t, yaw))
        col_walls.append(make_oriented_box(fx, fz, cy + 2.5, cy + h, door_width, wall_t, yaw))


def build_interiors(
    footprint: dict,
    col_walls: list[trimesh.Trimesh],
) -> tuple[MaterialBucket, MaterialBucket]:
    """Builds 1F-4F interior corridors, G-L-O-B-A-L zones, furnished rooms, and 4F canteen."""
    arch_bucket = MaterialBucket()
    furn_bucket = MaterialBucket()

    # 1. Curved Ring Corridor Floor Tiles (1F, 2F, 3F)
    for cor in footprint["corridors"]:
        ey = float(cor["elevation_m"])
        r = float(cor["center_radius_m"])
        w = float(cor["width_m"])
        arch_bucket.add("Mat_Floor_Interior", make_ring_band(0.0, 0.0, r - w * 0.5, r + w * 0.5, ey, ey + 0.03, segments=72))

    # 2. G-L-O-B-A-L 1F Functional Zones
    # Zone G: Main Lobby (x ~ 48, z ~ 0) - curved reception island off-axis so E-W walkway stays open
    arch_bucket.add("Mat_Floor_Interior", make_box(36.0, 64.0, 0.0, 0.025, -12.0, 12.0))
    furn_bucket.add("Mat_Wood_Warm", make_box(46.0, 50.5, 0.0, 1.05, -6.5, -4.8))
    furn_bucket.add("Mat_Concrete", make_box(45.8, 50.7, 1.05, 1.12, -6.7, -4.6))
    furn_bucket.add("Mat_Screen_Display", make_box(45.2, 45.4, 1.2, 3.0, -7.2, -4.0))
    # Main Lobby waiting sofas at +Z side
    for sz in (4.8, 7.2):
        furn_bucket.add("Mat_Dark_Accent", make_box(46.5, 50.0, 0.0, 0.45, sz - 0.45, sz + 0.45))
        furn_bucket.add("Mat_Wood_Warm", make_box(47.2, 49.2, 0.0, 0.35, sz + 1.0, sz + 1.8))

    # Zone O: Auditorium (400 m2) around [32.43, 0, -35.39], door at [29.34, 0, -29.34]
    aud_c = [z for z in footprint["functional_zones"] if z["code"] == "O"][0]["center"]
    ax, az = float(aud_c[0]), float(aud_c[2])
    aud_yaw = math.atan2(-ax, -az)  # faces inward toward (0,0) / door_auditorium_o
    nx, nz = math.sin(aud_yaw), math.cos(aud_yaw)
    # Tiered seating stepped radially outward behind [32.43, -35.39]
    for tier_idx in range(4):
        dist = 2.6 + tier_idx * 1.4
        ty_top = (tier_idx + 1) * 0.28
        tx_pos = ax - nx * dist
        tz_pos = az - nz * dist
        arch_bucket.add("Mat_Wall_Interior", make_oriented_box(tx_pos, tz_pos, 0.0, ty_top, 11.0, 1.3, aud_yaw))
        furn_bucket.add("Mat_Dark_Accent", make_oriented_box(tx_pos, tz_pos, ty_top, ty_top + 0.45, 9.8, 0.55, aud_yaw))
    # Presentation screen & podium on side wall (leaving [32.43, 0, -35.39] clear)
    tx, tz = math.cos(aud_yaw), -math.sin(aud_yaw)
    furn_bucket.add("Mat_Screen_Display", make_oriented_box(ax + tx * 6.2, az + tz * 6.2, 1.0, 3.6, 0.25, 6.0, aud_yaw))
    furn_bucket.add("Mat_Wood_Warm", make_oriented_box(ax + tx * 4.5, az + tz * 4.5, 0.0, 1.1, 0.9, 1.2, aud_yaw))

    # Zone B: Lounge & Co-working ([-17.22, 0, -41.57])
    bx, bz = -17.22, -41.57
    for off_x in (-3.2, 3.2):
        furn_bucket.add("Mat_Wood_Warm", make_box(bx + off_x - 1.2, bx + off_x + 1.2, 0.72, 0.78, bz - 1.6, bz + 1.6))
        furn_bucket.add("Mat_Dark_Accent", make_box(bx + off_x - 1.6, bx + off_x - 1.3, 0.0, 0.45, bz - 1.1, bz - 0.5))
        furn_bucket.add("Mat_Dark_Accent", make_box(bx + off_x + 1.3, bx + off_x + 1.6, 0.0, 0.45, bz + 0.5, bz + 1.1))

    # Zone A: West Reception ([-45.11, 0, 16.42])
    rx, rz = -45.11, 16.42
    furn_bucket.add("Mat_Wood_Warm", make_box(rx - 3.0, rx - 1.8, 0.0, 1.05, rz - 2.2, rz + 2.2))
    furn_bucket.add("Mat_Dark_Accent", make_box(rx + 2.0, rx + 3.2, 0.0, 0.45, rz - 2.0, rz + 2.0))

    # Zone L: Amenities / Gym ([15.39, 0, 42.29])
    lx, lz = 15.39, 42.29
    for off_x in (-3.4, -1.8, 2.2, 3.8):
        furn_bucket.add("Mat_Dark_Accent", make_box(lx + off_x - 0.4, lx + off_x + 0.4, 0.0, 0.25, lz + 1.5, lz + 3.2))
        furn_bucket.add("Mat_Dark_Accent", make_box(lx + off_x - 0.35, lx + off_x + 0.35, 0.25, 1.25, lz + 2.9, lz + 3.2))

    # 3. Furnished Interior Program Rooms (1F & 2F)
    prog = footprint["interior_program"]

    # 3a. Office Bays (desks, chairs, dual monitors + low acoustic dividers)
    for bay in prog["office_bays"]:
        cx, cy, cz = float(bay["center"][0]), float(bay["center"][1]), float(bay["center"][2])
        w, d = float(bay["size_m"][0]), float(bay["size_m"][1])
        yaw = math.atan2(-cx, -cz)
        nx, nz = math.sin(yaw), math.cos(yaw)
        tx, tz = math.cos(yaw), -math.sin(yaw)

        # Low acoustic bay divider (leaves aisles open)
        arch_bucket.add("Mat_Glass_Curtain", make_oriented_box(cx, cz, cy, cy + 1.25, w * 0.72, 0.10, yaw))
        cols = max(2, int(w // 3.2))
        for ci in range(cols):
            u = (ci - (cols - 1) * 0.5) * 2.4
            for row_sign in (-1.0, 1.0):
                v = row_sign * (d * 0.22)
                dx = cx + tx * u + nx * v
                dz = cz + tz * u + nz * v
                _add_desk_unit(furn_bucket, dx, cy, dz, yaw if row_sign > 0 else yaw + math.pi)

    # 3b. Meeting Rooms (partitions, conference table + chairs offset from center, large display)
    for mt in prog["meeting_rooms"]:
        cx, cy, cz = float(mt["center"][0]), float(mt["center"][1]), float(mt["center"][2])
        w, d = float(mt["size_m"][0]), float(mt["size_m"][1])
        yaw = math.atan2(-cx, -cz)
        nx, nz = math.sin(yaw), math.cos(yaw)
        tx, tz = math.cos(yaw), -math.sin(yaw)

        _build_room_enclosure(arch_bucket, col_walls, cx, cy, cz, w, d, 3.3, yaw, door_width=2.4, glass_front=True)
        # Offset table toward back half so room center INTERACT_meeting_* remains clear for teleport!
        tcx = cx - nx * 1.1
        tcz = cz - nz * 1.1
        furn_bucket.add("Mat_Wood_Warm", make_oriented_box(tcx, tcz, cy + 0.72, cy + 0.78, w * 0.58, 1.4, yaw))
        furn_bucket.add("Mat_Dark_Accent", make_oriented_box(tcx, tcz, cy, cy + 0.72, 0.45, 0.45, yaw))
        for si in range(-2, 3):
            sx = tcx + tx * (si * 0.9)
            sz = tcz + tz * (si * 0.9)
            furn_bucket.add("Mat_Dark_Accent", make_oriented_box(sx - nx * 0.95, sz - nz * 0.95, cy, cy + 0.85, 0.46, 0.46, yaw))
            furn_bucket.add("Mat_Dark_Accent", make_oriented_box(sx + nx * 0.95, sz + nz * 0.95, cy, cy + 0.85, 0.46, 0.46, yaw))
        # Wall-mounted large presentation display on side wall
        furn_bucket.add(
            "Mat_Screen_Display",
            make_oriented_box(cx + tx * (w * 0.48), cz + tz * (w * 0.48), cy + 1.15, cy + 2.45, 0.12, 2.8, yaw),
        )

    # 3c. Pantries (bar counter, fridge & coffee station, dining tables)
    for pan in prog["pantries"]:
        cx, cy, cz = float(pan["center"][0]), float(pan["center"][1]), float(pan["center"][2])
        w, d = float(pan["size_m"][0]), float(pan["size_m"][1])
        yaw = math.atan2(-cx, -cz)
        nx, nz = math.sin(yaw), math.cos(yaw)
        tx, tz = math.cos(yaw), -math.sin(yaw)

        # Back cabinetry + bar counter (leaving room center clear for INTERACT_pantry_*)
        bx, bz = cx - nx * (d * 0.36), cz - nz * (d * 0.36)
        furn_bucket.add("Mat_Wood_Warm", make_oriented_box(bx, bz, cy, cy + 0.95, w * 0.72, 0.75, yaw))
        # Refrigerator & coffee machine station
        fx, fz = bx + tx * (w * 0.28), bz + tz * (w * 0.28)
        furn_bucket.add("Mat_Dark_Accent", make_oriented_box(fx, fz, cy, cy + 2.05, 0.95, 0.80, yaw))
        furn_bucket.add("Mat_Dark_Accent", make_oriented_box(bx - tx * 1.1, bz - tz * 1.1, cy + 0.95, cy + 1.42, 0.52, 0.45, yaw))
        # Dining tables on side wings
        for side in (-1.0, 1.0):
            dx = cx + tx * (w * 0.32 * side) + nx * 1.1
            dz = cz + tz * (w * 0.32 * side) + nz * 1.1
            furn_bucket.add("Mat_Wood_Warm", make_oriented_box(dx, dz, cy + 0.72, cy + 0.76, 1.1, 1.1, yaw))
            furn_bucket.add("Mat_Dark_Accent", make_oriented_box(dx, dz, cy, cy + 0.72, 0.14, 0.14, yaw))

    # 3d. Restrooms / WC (partition enclosure, 3 cubicle stalls, sinks/vanity, WC signage)
    for wc in prog["restrooms"]:
        cx, cy, cz = float(wc["center"][0]), float(wc["center"][1]), float(wc["center"][2])
        w, d = float(wc["size_m"][0]), float(wc["size_m"][1])
        yaw = math.atan2(-cx, -cz)
        nx, nz = math.sin(yaw), math.cos(yaw)
        tx, tz = math.cos(yaw), -math.sin(yaw)

        _build_room_enclosure(arch_bucket, col_walls, cx, cy, cz, w, d, 3.2, yaw, door_width=1.8, glass_front=False)
        # WC blue signage plaque above corridor doorway
        sx, sz = cx + nx * (d * 0.5 + 0.14), cz + nz * (d * 0.5 + 0.14)
        arch_bucket.add("Mat_WC_Tile", make_oriented_box(sx, sz, cy + 2.55, cy + 2.95, 1.3, 0.08, yaw))

        # 3 cubicle dividers along back wall
        for ci in range(-1, 2):
            px = cx + tx * (ci * 1.35) - nx * (d * 0.22)
            pz = cz + tz * (ci * 1.35) - nz * (d * 0.22)
            arch_bucket.add("Mat_WC_Tile", make_oriented_box(px, pz, cy + 0.12, cy + 2.05, 0.08, 1.5, yaw))
            furn_bucket.add("Mat_Louver_White", make_oriented_box(px + tx * 0.65, pz + tz * 0.65, cy, cy + 0.44, 0.42, 0.55, yaw))

        # Vanity counter + twin sinks on side wall
        vx, vz = cx - tx * (w * 0.36) + nx * 0.4, cz - tz * (w * 0.36) + nz * 0.4
        arch_bucket.add("Mat_WC_Tile", make_oriented_box(vx, vz, cy + 0.72, cy + 0.86, 0.65, 2.2, yaw))
        arch_bucket.add("Mat_Screen_Display", make_oriented_box(vx - tx * 0.25, vz - tz * 0.25, cy + 1.05, cy + 2.05, 0.06, 2.0, yaw))

    # 4. Structural 3F Workspaces & 4F Canteen Pavilion
    # 3F open workstation clusters around ring
    for ang_deg in (-135, -90, -45, 45, 90, 135):
        ang = math.radians(ang_deg)
        wx = 48.0 * math.cos(ang)
        wz = 48.0 * math.sin(ang)
        _add_desk_unit(furn_bucket, wx, 9.0, wz, math.atan2(-wx, -wz))

    # 4F Canteen Dining Tables & Serving Counter (y = 13.0)
    furn_bucket.add("Mat_Wood_Warm", make_box(43.5, 45.2, 13.0, 14.0, -9.0, 9.0))
    furn_bucket.add("Mat_Dark_Accent", make_box(42.0, 43.2, 13.0, 15.1, -6.0, 6.0))
    for tz in (-14.0, -7.0, 0.0, 7.0, 14.0, 21.0):
        for tx in (47.5, 51.5):
            furn_bucket.add("Mat_Wood_Warm", make_box(tx - 0.9, tx + 0.9, 13.72, 13.78, tz - 0.65, tz + 0.65))
            furn_bucket.add("Mat_Dark_Accent", make_box(tx - 0.12, tx + 0.12, 13.0, 13.72, tz - 0.12, tz + 0.12))
            furn_bucket.add("Mat_Dark_Accent", make_box(tx - 1.25, tx - 0.95, 13.0, 13.45, tz - 0.35, tz + 0.35))
            furn_bucket.add("Mat_Dark_Accent", make_box(tx + 0.95, tx + 1.25, 13.0, 13.45, tz - 0.35, tz + 0.35))

    return arch_bucket, furn_bucket


def make_interact_signpost() -> tuple[trimesh.Trimesh, trimesh.Trimesh]:
    """Builds a 1.5m-tall interactive landmark kiosk centered relative to node Y (+1.5m above floor)."""
    y_floor = -1.5
    base = make_box(-0.24, 0.24, y_floor, y_floor + 0.12, -0.24, 0.24)
    post = make_box(-0.07, 0.07, y_floor + 0.12, y_floor + 1.16, -0.07, 0.07)
    beacon = make_box(-0.22, 0.22, y_floor + 1.16, y_floor + 1.50, -0.10, 0.10)
    return concat_meshes([base, post]), beacon


# ---------------------------------------------------------------------------
# Main Assembly
# ---------------------------------------------------------------------------


def build_scene(footprint: dict) -> tuple[Path, dict]:
    builder = GlbBuilder()
    build_materials(builder)

    col_ground: list[trimesh.Trimesh] = []
    col_walls: list[trimesh.Trimesh] = []
    col_stairs: list[trimesh.Trimesh] = []
    col_boundary: list[trimesh.Trimesh] = []

    land_bucket, tree_bucket = build_campus_landscape(footprint, col_ground, col_boundary)
    ext_bucket = build_exterior_architecture(footprint, col_ground, col_walls)
    core_bucket = build_vertical_cores(footprint, col_ground, col_walls, col_stairs)
    arch_bucket, furn_bucket = build_interiors(footprint, col_walls)

    builder.add_mesh_node("F_Ville_3_Campus_Landscape", land_bucket.to_primitives(builder))
    builder.add_mesh_node("F_Ville_3_Campus_Trees", tree_bucket.to_primitives(builder))
    builder.add_mesh_node("F_Ville_3_Exterior_Structure", ext_bucket.to_primitives(builder))
    builder.add_mesh_node("F_Ville_3_Vertical_Cores", core_bucket.to_primitives(builder))
    builder.add_mesh_node("F_Ville_3_Interior_Architecture", arch_bucket.to_primitives(builder))
    builder.add_mesh_node("F_Ville_3_Interior_Furniture", furn_bucket.to_primitives(builder))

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

    # Required P7-CR INTERACT_* nodes (shared mesh geometry, distinct named nodes at exact coordinates)
    sign_post, sign_beacon = make_interact_signpost()
    sign_mesh_idx = builder.create_mesh(
        "InteractSignpostMesh",
        [
            (sign_post, builder.material_indices["Mat_Dark_Accent"]),
            (sign_beacon, builder.material_indices["Mat_Screen_Display"]),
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


def main() -> None:
    footprint = json.loads(FOOTPRINT_PATH.read_text(encoding="utf-8"))
    out_path, summary = build_scene(footprint)
    print(json.dumps(summary, indent=2, ensure_ascii=False))
    print(f"\nGenerated {out_path} successfully.")


if __name__ == "__main__":
    main()
