#!/usr/bin/env python3
"""Procedural 1:1 glTF 2.0 (.glb) blockout generator for F-Ville 3 (FPT Software Hoa Lac).

Reads `assets/f-ville-3/footprint.json` and builds a headless 1:1 metric 3D blockout
(`+Y` up, 1 unit = 1 meter, ground at `Y = 0`, all node scales = [1, 1, 1]) with:
  - 4 PBR materials: Mat_Concrete, Mat_Glass, Mat_Ground, Mat_Grass
  - Hollowed 4-story Infinity building with twin courtyards and open main entrance
  - Required P7-CR scene nodes:
      SPAWN_POINT (empty node)
      COLLIDER_Ground, COLLIDER_Walls, COLLIDER_Courtyard
      INTERACT_main_lobby, INTERACT_courtyard_north, INTERACT_infinity_bridge

Outputs `assets/f-ville-3/f-ville-3-blockout.glb` and validates container & node invariants.
"""

from __future__ import annotations

import json
import math
import struct
from pathlib import Path
from typing import Iterable, Sequence

import numpy as np
import pygltflib
import trimesh

SCRIPT_DIR = Path(__file__).resolve().parent
FOOTPRINT_PATH = SCRIPT_DIR / "footprint.json"
OUTPUT_GLB_PATH = SCRIPT_DIR / "f-ville-3-blockout.glb"

EPS = 1e-7


# ---------------------------------------------------------------------------
# 2D Polygon Geometry Helpers (x, z plane; +X East, +Z South)
# ---------------------------------------------------------------------------

Point2D = tuple[float, float]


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


def dedupe_ring(pts: Sequence[Point2D], tol: float = 1e-5) -> list[Point2D]:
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
        # For CCW in (x, z), left-hand inward normal is (-ez, ex)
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


def clip_halfplane(
    poly: Sequence[Point2D], a: float, b: float, c: float
) -> list[Point2D]:
    """Clips a 2D polygon to half-plane a*x + b*z + c >= 0 using Sutherland-Hodgman."""
    if not poly:
        return []
    out: list[Point2D] = []
    n = len(poly)
    for i in range(n):
        p1 = poly[i]
        p2 = poly[(i + 1) % n]
        d1 = a * p1[0] + b * p1[1] + c
        d2 = a * p2[0] + b * p2[1] + c
        in1 = d1 >= -1e-7
        in2 = d2 >= -1e-7
        if in1 and in2:
            out.append(p2)
        elif in1 and not in2:
            t = d1 / (d1 - d2)
            out.append((p1[0] + t * (p2[0] - p1[0]), p1[1] + t * (p2[1] - p1[1])))
        elif not in1 and in2:
            t = d1 / (d1 - d2)
            out.append((p1[0] + t * (p2[0] - p1[0]), p1[1] + t * (p2[1] - p1[1])))
            out.append(p2)
    return dedupe_ring(out)


def clip_box_region(
    poly: Sequence[Point2D],
    xmin: float | None = None,
    xmax: float | None = None,
    zmin: float | None = None,
    zmax: float | None = None,
) -> list[Point2D]:
    pts = list(poly)
    if xmin is not None:
        pts = clip_halfplane(pts, 1.0, 0.0, -xmin)
    if xmax is not None:
        pts = clip_halfplane(pts, -1.0, 0.0, xmax)
    if zmin is not None:
        pts = clip_halfplane(pts, 0.0, 1.0, -zmin)
    if zmax is not None:
        pts = clip_halfplane(pts, 0.0, -1.0, zmax)
    return ensure_ccw(pts) if len(pts) >= 3 else []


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


def bridge_holes_ccw(outer_ring: Sequence[Point2D], holes: Sequence[Sequence[Point2D]]) -> list[Point2D]:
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
            raise RuntimeError("Failed to find bridge vertex for courtyard cutout")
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
    while len(indices) > 3 and guard < 25000:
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


def carve_u_loop_with_courtyard(
    outer_ccw: Sequence[Point2D],
    courtyard_cw: Sequence[Point2D],
    cut_z: float,
    keep_north: bool,
) -> list[Point2D]:
    """Creates a single simple CCW U-shaped polygon where the courtyard meets the cut plane.

    When `cut_z` slices across the courtyard near its waist (`-29.0` or `+29.0`),
    combining the clipped outer boundary and the clipped courtyard arc yields
    a simple hole-free polygon.
    """
    if keep_north:
        o_half = clip_box_region(outer_ccw, zmax=cut_z)
        c_half = clip_box_region(courtyard_cw, zmax=cut_z)
    else:
        o_half = clip_box_region(outer_ccw, zmin=cut_z)
        c_half = clip_box_region(courtyard_cw, zmin=cut_z)

    # Order outer points starting from the right cut endpoint, going around the lobe to the left cut endpoint
    o_ccw = ensure_ccw(o_half)
    c_cw = ensure_cw(c_half)

    def on_cut(pt: Point2D) -> bool:
        return abs(pt[1] - cut_z) < 1e-4

    # Extract outer chain excluding the flat cut segment across the gap
    o_cut_indices = [i for i, p in enumerate(o_ccw) if on_cut(p)]
    c_cut_indices = [i for i, p in enumerate(c_cw) if on_cut(p)]
    assert len(o_cut_indices) == 2 and len(c_cut_indices) == 2

    # In keep_north (z <= cut_z): CCW outer traverses bottom edge left->right, then up right, over top, down left.
    # So excluding the bottom cut edge leaves the chain from the RIGHT cut point -> top -> LEFT cut point.
    # In keep_south (z >= cut_z): CCW outer traverses top edge right->left, then down left, around bottom, up right.
    # Excluding the top cut edge leaves the chain from the LEFT cut point -> bottom -> RIGHT cut point.
    def chain_away_from_cut(ring: list[Point2D]) -> list[Point2D]:
        n = len(ring)
        for i in range(n):
            j = (i + 1) % n
            if on_cut(ring[i]) and on_cut(ring[j]):
                # Walk starting at j around to i
                return [ring[(j + k) % n] for k in range(n)]
        raise RuntimeError("Cut edge not found")

    o_chain = chain_away_from_cut(o_ccw)
    c_chain = chain_away_from_cut(c_cw)

    # Verify endpoints connect cleanly along cut_z:
    # o_chain[-1] connects to c_chain[0], and c_chain[-1] connects to o_chain[0]
    merged = o_chain + c_chain
    return ensure_ccw(dedupe_ring(merged))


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

        # Note: in (X, Y, Z) right-handed coords, cross((x1-x0,0,z1-z0), (x2-x0,0,z2-z0))
        # has Y = -( (x1-x0)*(z2-z0) - (z1-z0)*(x2-x0) ) = -signed_area_2d_xz!
        # So for CCW in (x, z), (a, c, b) has +Y upward normal, and (a, b, c) has -Y downward normal.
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
                # Outward-facing quad winding: (v0, v2, v1) and (v0, v3, v2)
                # (v2 - v0) x (v1 - v0) = (+dz * dy, 0, -dx * dy), which points outward for CCW outer
                # rings in (x, z) and inward into the courtyard for CW hole rings.
                faces.append([idx, idx + 2, idx + 1])
                faces.append([idx, idx + 3, idx + 2])

    return trimesh.Trimesh(
        vertices=np.asarray(vertices, dtype=np.float32),
        faces=np.asarray(faces, dtype=np.uint32),
        process=False,
    )


def make_box(x0: float, x1: float, y0: float, y1: float, z0: float, z1: float) -> trimesh.Trimesh:
    box = trimesh.creation.box(extents=(x1 - x0, y1 - y0, z1 - z0))
    box.apply_translation(((x0 + x1) * 0.5, (y0 + y1) * 0.5, (z0 + z1) * 0.5))
    return box


def concat_meshes(parts: Iterable[trimesh.Trimesh]) -> trimesh.Trimesh:
    part_list = [p for p in parts if p is not None and len(p.faces) > 0]
    if not part_list:
        raise ValueError("Cannot concatenate empty mesh list")
    return trimesh.util.concatenate(part_list)


def make_interact_signpost() -> tuple[trimesh.Trimesh, trimesh.Trimesh]:
    """Builds a 1.5m-tall landmark signpost centered at floor level relative to node Y=1.6m.

    Node translation sits at footprint.json's exact [x, y, z] (e.g. y = 1.6 or 7.1),
    so shifting local geometry by -1.6m places the base flush on the floor (y_world = 0.0 or 5.5)
    and the beacon top at +1.5m above the floor.
    """
    y_floor = -1.6
    # Concrete base pedestal (0.48m x 0.14m x 0.48m) + slim vertical column (0.14m x 1.06m x 0.14m)
    base = make_box(-0.24, 0.24, y_floor, y_floor + 0.14, -0.24, 0.24)
    post = make_box(-0.07, 0.07, y_floor + 0.14, y_floor + 1.18, -0.07, 0.07)
    concrete_part = concat_meshes([base, post])

    # Translucent glass beacon head (height 0.32m -> total height = 1.50m)
    beacon = make_box(-0.22, 0.22, y_floor + 1.18, y_floor + 1.50, -0.10, 0.10)
    return concrete_part, beacon


# ---------------------------------------------------------------------------
# glTF 2.0 Direct GLB Assembly (exact node names, transforms & PBR materials)
# ---------------------------------------------------------------------------

def _pad4(data: bytes, fill: bytes = b"\x00") -> bytes:
    rem = len(data) % 4
    return data if rem == 0 else data + fill * (4 - rem)


class GlbBuilder:
    """Assembles a clean, self-contained glTF 2.0 binary (.glb) container."""

    def __init__(self) -> None:
        self.gltf = pygltflib.GLTF2(
            asset=pygltflib.Asset(version="2.0", generator="cinema-geo-3d/generate_fville3.py"),
            scene=0,
            scenes=[pygltflib.Scene(name="F_Ville_3_Scene", nodes=[])],
            nodes=[],
            meshes=[],
            materials=[],
            accessors=[],
            bufferViews=[],
            buffers=[],
        )
        self._bin = bytearray()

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
        return len(self.gltf.materials) - 1

    def _append_buffer(self, raw: bytes, target: int) -> int:
        # Align offset to 4 bytes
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

        # Pure-NumPy area-weighted vertex normals (avoids scipy sparse dependency)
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

    def add_mesh_node(
        self,
        name: str,
        primitives: Sequence[tuple[trimesh.Trimesh, int]],
        translation: list[float] | None = None,
        rotation: list[float] | None = None,
    ) -> int:
        gl_prims = [self._add_primitive(m, mat_id) for m, mat_id in primitives]
        self.gltf.meshes.append(pygltflib.Mesh(name=name, primitives=gl_prims))
        mesh_idx = len(self.gltf.meshes) - 1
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


# ---------------------------------------------------------------------------
# Main Blockout Generation Pipeline
# ---------------------------------------------------------------------------

def build_scene(footprint: dict) -> tuple[Path, dict]:
    outer = [tuple(p) for p in footprint["footprint_polygons"][0]["vertices_2d"]]
    courtyards = {c["id"]: [tuple(p) for p in c["vertices_2d"]] for c in footprint["courtyard_cutouts"]}
    c_north = courtyards["courtyard_north"]
    c_south = courtyards["courtyard_south"]

    ground_w = float(footprint["ground_size_m"]["width_x"])
    ground_d = float(footprint["ground_size_m"]["depth_z"])
    floors = footprint["levels"]["floors"]
    y1_top = float(floors[0]["elevation_max_m"])  # 5.5m
    y2_top = float(floors[1]["elevation_max_m"])  # 9.7m
    y3_top = float(floors[2]["elevation_max_m"])  # 13.9m
    y4_top = float(floors[3]["elevation_max_m"])  # 18.1m

    entrance = footprint["main_entrance"]
    ent_w = float(entrance["width_m"])
    ent_h = float(entrance["height_m"])
    ent_z_half = ent_w * 0.5  # 6.0m

    builder = GlbBuilder()
    mat_concrete = builder.add_material("Mat_Concrete", [0.85, 0.86, 0.84, 1.0], 0.04, 0.78)
    mat_glass = builder.add_material(
        "Mat_Glass",
        [0.32, 0.64, 0.86, 0.42],
        0.15,
        0.12,
        alpha_mode="BLEND",
        double_sided=True,
    )
    mat_ground = builder.add_material("Mat_Ground", [0.23, 0.25, 0.28, 1.0], 0.0, 0.88)
    mat_grass = builder.add_material("Mat_Grass", [0.22, 0.55, 0.25, 1.0], 0.0, 0.90)
    mat_collider = builder.add_material(
        "Mat_ColliderInvisible",
        [0.0, 0.0, 0.0, 0.0],
        0.0,
        1.0,
        alpha_mode="MASK",
        alpha_cutoff=0.5,
    )

    # 1. Ground & Courtyard Turf Visuals
    ground_mesh = make_box(-ground_w * 0.5, ground_w * 0.5, -0.5, 0.0, -ground_d * 0.5, ground_d * 0.5)
    builder.add_mesh_node("F_Ville_3_Ground", [(ground_mesh, mat_ground)])

    # Courtyard turf pads (+0.04m proud of Y=0 to prevent Z-fighting)
    courtyard_grass = concat_meshes(
        [
            extrude_rings_to_mesh(c_north, [], 0.0, 0.04),
            extrude_rings_to_mesh(c_south, [], 0.0, 0.04),
        ]
    )
    builder.add_mesh_node("F_Ville_3_Courtyard_Grass", [(courtyard_grass, mat_grass)])

    # Arrival plaza paving strip from spawn point (x=74) into the main lobby (x=-34)
    plaza_strip = make_box(-34.0, 82.0, 0.0, 0.02, -10.0, 10.0)
    passage_north = make_box(-9.0, 9.0, 0.0, 0.02, -30.0, -10.0)
    passage_south = make_box(-9.0, 9.0, 0.0, 0.02, 10.0, 30.0)
    builder.add_mesh_node(
        "F_Ville_3_Lobby_Walkway",
        [(concat_meshes([plaza_strip, passage_north, passage_south]), mat_concrete)],
    )

    # 2. Level 1 Hollowed Wings (allows character to walk from SPAWN_POINT -> Main Lobby -> Courtyards)
    # Split outer at z = -29.0 and z = +29.0; leave central cruciform open:
    #   - East Main Entrance: x in [44, 50], z in [-6, +6], y in [0, 4.5]
    #   - Main Lobby: x in [-34, 44], z in [-14, +14], y in [0, 5.5]
    #   - North & South Courtyard Passages: x in [-9, +9], z in [-29, -14] & [14, 29], y in [0, 4.5]
    north_loop_poly = carve_u_loop_with_courtyard(outer, c_north, cut_z=-29.0, keep_north=True)
    south_loop_poly = carve_u_loop_with_courtyard(outer, c_south, cut_z=29.0, keep_north=False)

    nw_pier = clip_box_region(outer, xmax=-9.0, zmin=-29.0, zmax=-14.0)
    ne_pier = clip_box_region(outer, xmin=9.0, zmin=-29.0, zmax=-14.0)
    sw_pier = clip_box_region(outer, xmax=-9.0, zmin=14.0, zmax=29.0)
    se_pier = clip_box_region(outer, xmin=9.0, zmin=14.0, zmax=29.0)
    west_waist = clip_box_region(outer, xmax=-34.0, zmin=-14.0, zmax=14.0)

    east_portal_north_pier = make_box(44.0, 50.0, 0.0, y1_top, -14.0, -ent_z_half)
    east_portal_south_pier = make_box(44.0, 50.0, 0.0, y1_top, ent_z_half, 14.0)
    east_portal_lintel = make_box(44.0, 52.5, ent_h, y1_top, -14.0, 14.0)
    north_passage_lintel = make_box(-9.0, 9.0, ent_h, y1_top, -29.0, -14.0)
    south_passage_lintel = make_box(-9.0, 9.0, ent_h, y1_top, 14.0, 29.0)

    # Inset Level 1 wing extrusions slightly so glass facades & concrete slabs read cleanly
    l1_concrete_parts = [
        extrude_rings_to_mesh(north_loop_poly, [], 0.0, y1_top - 0.35),
        extrude_rings_to_mesh(south_loop_poly, [], 0.0, y1_top - 0.35),
        extrude_rings_to_mesh(nw_pier, [], 0.0, y1_top - 0.35),
        extrude_rings_to_mesh(ne_pier, [], 0.0, y1_top - 0.35),
        extrude_rings_to_mesh(sw_pier, [], 0.0, y1_top - 0.35),
        extrude_rings_to_mesh(se_pier, [], 0.0, y1_top - 0.35),
        extrude_rings_to_mesh(west_waist, [], 0.0, y1_top - 0.35),
        east_portal_north_pier,
        east_portal_south_pier,
        east_portal_lintel,
        north_passage_lintel,
        south_passage_lintel,
    ]

    # 3. Structural Concrete Floor & Roof Slabs (Levels 2, 3, 4 + Roof Parapet)
    slab_elevations = [
        (y1_top - 0.35, y1_top),  # L2 floor / L1 ceiling (5.15..5.50)
        (y2_top - 0.35, y2_top),  # L3 floor / L2 ceiling (9.35..9.70)
        (y3_top - 0.35, y3_top),  # L4 floor / L3 ceiling (13.55..13.90)
        (y4_top - 0.40, y4_top),  # Roof slab (17.70..18.10)
    ]
    for y0, y1 in slab_elevations:
        l1_concrete_parts.append(extrude_rings_to_mesh(outer, [c_north, c_south], y0, y1))

    # Architectural facade fins along the East entrance & waist
    for z_fin in (-12.0, -7.0, 7.0, 12.0):
        l1_concrete_parts.append(make_box(49.5, 50.6, 0.0, y4_top, z_fin - 0.3, z_fin + 0.3))

    builder.add_mesh_node("F_Ville_3_Concrete_Structure", [(concat_meshes(l1_concrete_parts), mat_concrete)])

    # 4. Semi-Transparent Blue Glass Curtain Walls (Levels 2-4 outer & courtyard rings + Bridge gallery)
    outer_glass_out = offset_polygon_ccw(ensure_ccw(outer), 0.35)
    outer_glass_in = offset_polygon_ccw(ensure_ccw(outer), 0.65)
    cn_glass_in = offset_polygon_ccw(ensure_ccw(c_north), -0.35)
    cn_glass_out = offset_polygon_ccw(ensure_ccw(c_north), -0.65)
    cs_glass_in = offset_polygon_ccw(ensure_ccw(c_south), -0.35)
    cs_glass_out = offset_polygon_ccw(ensure_ccw(c_south), -0.65)

    glass_parts = []
    for y0, y1 in [
        (y1_top, y2_top - 0.35),
        (y2_top, y3_top - 0.35),
        (y3_top, y4_top - 0.40),
    ]:
        glass_parts.append(extrude_rings_to_mesh(outer_glass_out, [outer_glass_in], y0, y1))
        glass_parts.append(extrude_rings_to_mesh(cn_glass_out, [cn_glass_in], y0, y1))
        glass_parts.append(extrude_rings_to_mesh(cs_glass_out, [cs_glass_in], y0, y1))

    # Lobby clerestory glass band on East portal header
    glass_parts.append(make_box(49.7, 50.0, ent_h - 0.6, ent_h, -ent_z_half, ent_z_half))
    builder.add_mesh_node("F_Ville_3_Glass_Facade", [(concat_meshes(glass_parts), mat_glass)])

    # 5. Required P7-CR Nodes
    # 5a. SPAWN_POINT (empty node at spawn_point, yaw=90 deg -> facing -X West into main lobby)
    sp = footprint["spawn_point"]
    yaw = float(sp["rotation_euler_rad"][1])
    quat_y = [0.0, math.sin(yaw * 0.5), 0.0, math.cos(yaw * 0.5)]
    builder.add_empty_node("SPAWN_POINT", [float(v) for v in sp["position"]], quat_y)

    # 5b. COLLIDER_Ground (walkable ground plane + L2 Infinity Bridge deck top at Y=5.5m)
    col_ground_base = make_box(-ground_w * 0.5, ground_w * 0.5, -0.5, 0.0, -ground_d * 0.5, ground_d * 0.5)
    col_bridge_deck = extrude_rings_to_mesh(outer, [c_north, c_south], y1_top - 0.35, y1_top)
    builder.add_mesh_node(
        "COLLIDER_Ground",
        [(concat_meshes([col_ground_base, col_bridge_deck]), mat_collider)],
    )

    # 5c. COLLIDER_Courtyard (walkable courtyard turf colliders at Y=0)
    col_courtyard = concat_meshes(
        [
            extrude_rings_to_mesh(c_north, [], -0.05, 0.0),
            extrude_rings_to_mesh(c_south, [], -0.05, 0.0),
        ]
    )
    builder.add_mesh_node("COLLIDER_Courtyard", [(col_courtyard, mat_collider)])

    # 5d. COLLIDER_Walls (simple BVH wall volumes: Level 1 hollow wings + Levels 2-4 perimeter rings)
    # Note: Level 2-4 perimeter wall ring thickness = 1.6m leaves Infinity Bridge [0, 7.2, 0] unobstructed!
    outer_wall_in = offset_polygon_ccw(ensure_ccw(outer), 1.6)
    cn_wall_out = offset_polygon_ccw(ensure_ccw(c_north), -1.6)
    cs_wall_out = offset_polygon_ccw(ensure_ccw(c_south), -1.6)

    wall_collider_parts = [
        # Level 1 solid wings (same open portals at main_entrance, lobby, and courtyard passages)
        extrude_rings_to_mesh(north_loop_poly, [], 0.0, y1_top),
        extrude_rings_to_mesh(south_loop_poly, [], 0.0, y1_top),
        extrude_rings_to_mesh(nw_pier, [], 0.0, y1_top),
        extrude_rings_to_mesh(ne_pier, [], 0.0, y1_top),
        extrude_rings_to_mesh(sw_pier, [], 0.0, y1_top),
        extrude_rings_to_mesh(se_pier, [], 0.0, y1_top),
        extrude_rings_to_mesh(west_waist, [], 0.0, y1_top),
        east_portal_north_pier,
        east_portal_south_pier,
        make_box(44.0, 50.0, ent_h, y1_top, -ent_z_half, ent_z_half),
        north_passage_lintel,
        south_passage_lintel,
        # Levels 2-4 outer & courtyard enclosure walls (open interior at [0, 7.2, 0])
        extrude_rings_to_mesh(outer, [outer_wall_in], y1_top, y4_top),
        extrude_rings_to_mesh(cn_wall_out, [c_north], y1_top, y4_top),
        extrude_rings_to_mesh(cs_wall_out, [c_south], y1_top, y4_top),
    ]
    builder.add_mesh_node("COLLIDER_Walls", [(concat_meshes(wall_collider_parts), mat_collider)])

    # 5e. INTERACT_* signposts (1.5m tall markers at exact footprint.json coordinates)
    sign_concrete, sign_beacon = make_interact_signpost()
    for pt in footprint["interact_points"]:
        builder.add_mesh_node(
            pt["id"],
            [(sign_concrete, mat_concrete), (sign_beacon, mat_glass)],
            translation=[float(v) for v in pt["position"]],
        )

    glb_bytes = builder.save_glb(OUTPUT_GLB_PATH)
    return OUTPUT_GLB_PATH, inspect_and_verify_glb(glb_bytes, footprint)


def inspect_and_verify_glb(glb_bytes: bytes, footprint: dict) -> dict:
    """Strictly validates GLB v2 binary framing, limits, and required P7-CR node names."""
    actual_len = len(glb_bytes)
    assert actual_len >= 20, "GLB smaller than 20 bytes"
    magic = glb_bytes[:4]
    version, declared_len = struct.unpack_from("<II", glb_bytes, 4)
    assert magic == b"glTF", f"Invalid magic: {magic!r}"
    assert version == 2, f"Unsupported glTF version: {version}"
    assert declared_len == actual_len, f"DeclaredLen ({declared_len}) != ActualLen ({actual_len})"
    assert actual_len <= 5 * 1024 * 1024, f"GLB exceeds 5 MB limit: {actual_len}"

    json_len, json_type = struct.unpack_from("<II", glb_bytes, 12)
    assert json_type == 0x4E4F534A, "First chunk is not JSON"
    doc = json.loads(glb_bytes[20 : 20 + json_len].decode("utf-8"))
    assert doc["asset"]["version"] == "2.0"

    # Check BIN chunk
    bin_off = 20 + json_len
    bin_len, bin_type = struct.unpack_from("<II", glb_bytes, bin_off)
    assert bin_type == 0x004E4942, "Second chunk is not BIN"
    assert bin_off + 8 + bin_len == actual_len, "BIN chunk length mismatch"

    # Count total triangles & check POSITION bounds
    accessors = doc["accessors"]
    total_triangles = 0
    lo = [math.inf, math.inf, math.inf]
    hi = [-math.inf, -math.inf, -math.inf]
    for mesh in doc["meshes"]:
        for prim in mesh["primitives"]:
            total_triangles += accessors[prim["indices"]]["count"] // 3
            pos_acc = accessors[prim["attributes"]["POSITION"]]
            for i in range(3):
                lo[i] = min(lo[i], pos_acc["min"][i])
                hi[i] = max(hi[i], pos_acc["max"][i])

    assert total_triangles <= 50_000, f"Triangles {total_triangles} exceeds 50,000"

    # Verify required nodes, scale=[1,1,1], and materials
    nodes_by_name = {n["name"]: n for n in doc["nodes"]}
    required_nodes = [
        "SPAWN_POINT",
        "COLLIDER_Ground",
        "COLLIDER_Walls",
        "COLLIDER_Courtyard",
        "INTERACT_main_lobby",
        "INTERACT_courtyard_north",
        "INTERACT_infinity_bridge",
    ]
    missing = [name for name in required_nodes if name not in nodes_by_name]
    assert not missing, f"Missing required nodes: {missing}"

    for n in doc["nodes"]:
        assert n.get("scale", [1, 1, 1]) == [1.0, 1.0, 1.0], f"Node {n['name']} scale != [1,1,1]"

    assert "mesh" not in nodes_by_name["SPAWN_POINT"], "SPAWN_POINT must be an empty node"
    assert nodes_by_name["SPAWN_POINT"]["translation"] == footprint["spawn_point"]["position"]

    mat_names = [m["name"] for m in doc["materials"]]
    for req_mat in ("Mat_Concrete", "Mat_Glass", "Mat_Ground", "Mat_Grass"):
        assert req_mat in mat_names, f"Missing required material {req_mat}"

    return {
        "file": str(OUTPUT_GLB_PATH),
        "magic": magic.decode("ascii"),
        "version": version,
        "declared_len": declared_len,
        "actual_len": actual_len,
        "size_kb": round(actual_len / 1024.0, 2),
        "mesh_count": len(doc["meshes"]),
        "node_count": len(doc["nodes"]),
        "triangle_count": total_triangles,
        "materials": mat_names,
        "nodes": [n["name"] for n in doc["nodes"]],
        "required_nodes_present": required_nodes,
        "bbox_min": [round(v, 3) for v in lo],
        "bbox_max": [round(v, 3) for v in hi],
    }


def main() -> None:
    footprint = json.loads(FOOTPRINT_PATH.read_text(encoding="utf-8"))
    out_path, report = build_scene(footprint)
    print(json.dumps(report, indent=2, ensure_ascii=False))
    print(f"\nGenerated {out_path} successfully.")


if __name__ == "__main__":
    main()
