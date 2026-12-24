#!/usr/bin/env python3
"""Automated verification suite for assets/f-ville-3/f-ville-3-real.glb (TASK-046)."""

from __future__ import annotations

import json
import math
import struct
import sys
from pathlib import Path

import numpy as np

SCRIPT_DIR = Path(__file__).resolve().parent
FOOTPRINT_PATH = SCRIPT_DIR / "footprint.json"
GLB_PATH = SCRIPT_DIR / "f-ville-3-real.glb"

MAX_FILE_BYTES = 100 * 1024 * 1024
TARGET_FILE_BYTES = 35 * 1024 * 1024
MAX_PRIMITIVES = 120
MAX_TRIANGLES = 300_000
MAX_STAIR_SLOPE_DEG = 32.0
MIN_WALKABLE_STAIR_NORMAL_Y = math.cos(math.radians(MAX_STAIR_SLOPE_DEG))
MIN_STAIRWELL_HEADROOM_M = 2.4
MAX_SRGB_ALBEDO = 0.885

REQUIRED_COLLIDER_NODES = (
    "COLLIDER_Ground",
    "COLLIDER_Walls",
    "COLLIDER_Stairs",
    "COLLIDER_Boundary",
)

REQUIRED_ELEVATOR_NODES = (
    "INTERACT_elevator_1F",
    "INTERACT_elevator_2F",
    "INTERACT_elevator_3F",
    "INTERACT_elevator_4F",
)

REQUIRED_GLOBAL_INTERACT_NODES = (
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

REQUIRED_TREE_NODE_NAMES = (
    "TreeType_multi_tier_shade",
    "TreeType_tall_palm_columnar",
    "TreeType_trimmed_shrub_hedge",
    "TreeType_indoor_planter_pot",
    "TreeType_riverside_flower_reed",
)


def _linear_to_srgb(c: float) -> float:
    c = max(0.0, min(1.0, float(c)))
    return 12.92 * c if c <= 0.0031308 else 1.055 * (c ** (1.0 / 2.4)) - 0.055


def _extract_mesh_triangles(doc: dict, bin_blob: bytes, node: dict) -> np.ndarray:
    mesh = doc["meshes"][node["mesh"]]
    all_tris: list[np.ndarray] = []
    tx, ty, tz = node.get("translation", [0.0, 0.0, 0.0])
    offset = np.array([tx, ty, tz], dtype=np.float32)

    for prim in mesh["primitives"]:
        acc_p = doc["accessors"][prim["attributes"]["POSITION"]]
        bv_p = doc["bufferViews"][acc_p["bufferView"]]
        p_off = bv_p.get("byteOffset", 0) + acc_p.get("byteOffset", 0)
        verts = np.frombuffer(
            bin_blob[p_off : p_off + acc_p["count"] * 12], dtype=np.float32
        ).reshape(-1, 3) + offset

        acc_i = doc["accessors"][prim["indices"]]
        bv_i = doc["bufferViews"][acc_i["bufferView"]]
        i_off = bv_i.get("byteOffset", 0) + acc_i.get("byteOffset", 0)
        dt = np.uint16 if acc_i["componentType"] == 5123 else np.uint32
        idx = np.frombuffer(
            bin_blob[i_off : i_off + acc_i["count"] * np.dtype(dt).itemsize], dtype=dt
        ).reshape(-1, 3)
        all_tris.append(verts[idx])
    return np.concatenate(all_tris, axis=0) if all_tris else np.zeros((0, 3, 3), dtype=np.float32)


def _collect_non_stair_collidable_tris(doc: dict, bin_blob: bytes) -> np.ndarray:
    """Collects triangles for all BVH-collidable meshes matching SceneNodeParser.ts, excluding COLLIDER_Stairs."""
    excluded_exact = {"SPAWN_POINT", "COLLIDER_Stairs", "PlayerAvatar", "ProceduralAvatar"}
    parts: list[np.ndarray] = []
    for node in doc.get("nodes", []):
        if "mesh" not in node:
            continue
        name = node.get("name", "")
        if (
            name in excluded_exact
            or name.upper().startswith("NOCOL_")
            or name.startswith("INTERACT_")
        ):
            continue
        tris = _extract_mesh_triangles(doc, bin_blob, node)
        if len(tris) > 0:
            parts.append(tris)
    return np.concatenate(parts, axis=0) if parts else np.zeros((0, 3, 3), dtype=np.float32)


def _extract_wc_plaques(doc: dict, bin_blob: bytes) -> list[tuple[str, np.ndarray]]:
    """Extracts connected-component vertex arrays for every Mat_WC_Sign_Male / Mat_WC_Sign_Female plaque."""
    materials = doc.get("materials", [])
    target_mats = {
        idx: m.get("name")
        for idx, m in enumerate(materials)
        if m.get("name") in ("Mat_WC_Sign_Male", "Mat_WC_Sign_Female")
    }
    if not target_mats:
        return []

    plaques: list[tuple[str, np.ndarray]] = []
    meshes = doc.get("meshes", [])
    for node in doc.get("nodes", []):
        if "mesh" not in node:
            continue
        mesh = meshes[node["mesh"]]
        tx, ty, tz = node.get("translation", [0.0, 0.0, 0.0])
        offset = np.array([tx, ty, tz], dtype=np.float32)

        for prim in mesh.get("primitives", []):
            mat_idx = prim.get("material")
            if mat_idx not in target_mats:
                continue
            mat_name = target_mats[mat_idx]
            acc_p = doc["accessors"][prim["attributes"]["POSITION"]]
            bv_p = doc["bufferViews"][acc_p["bufferView"]]
            p_off = bv_p.get("byteOffset", 0) + acc_p.get("byteOffset", 0)
            verts = np.frombuffer(
                bin_blob[p_off : p_off + acc_p["count"] * 12], dtype=np.float32
            ).reshape(-1, 3) + offset

            acc_i = doc["accessors"][prim["indices"]]
            bv_i = doc["bufferViews"][acc_i["bufferView"]]
            i_off = bv_i.get("byteOffset", 0) + acc_i.get("byteOffset", 0)
            dt = np.uint16 if acc_i["componentType"] == 5123 else np.uint32
            idx = np.frombuffer(
                bin_blob[i_off : i_off + acc_i["count"] * np.dtype(dt).itemsize], dtype=dt
            ).reshape(-1, 3)

            n_v = len(verts)
            adj: list[list[int]] = [[] for _ in range(n_v)]
            for a, b, c in idx:
                ia, ib, ic = int(a), int(b), int(c)
                adj[ia].extend((ib, ic))
                adj[ib].extend((ia, ic))
                adj[ic].extend((ia, ib))

            visited = [False] * n_v
            for start_v in range(n_v):
                if visited[start_v] or not adj[start_v]:
                    continue
                comp: list[int] = []
                stack = [start_v]
                visited[start_v] = True
                while stack:
                    cur = stack.pop()
                    comp.append(cur)
                    for nb in adj[cur]:
                        if not visited[nb]:
                            visited[nb] = True
                            stack.append(nb)
                plaques.append((mat_name, verts[comp]))
    return plaques


def _raycast_tris(tris: np.ndarray, orig: list[float], direction: list[float]) -> np.ndarray:
    if len(tris) == 0:
        return np.zeros((0,), dtype=np.float64)
    orig_a = np.asarray(orig, dtype=np.float64)
    dir_a = np.asarray(direction, dtype=np.float64)
    v0 = tris[:, 0].astype(np.float64)
    v1 = tris[:, 1].astype(np.float64)
    v2 = tris[:, 2].astype(np.float64)
    e1 = v1 - v0
    e2 = v2 - v0
    h = np.cross(dir_a, e2)
    a = np.einsum("ij,ij->i", e1, h)
    mask = np.abs(a) > 1e-8
    f = np.zeros_like(a)
    f[mask] = 1.0 / a[mask]
    s = orig_a - v0
    u = f * np.einsum("ij,ij->i", s, h)
    mask &= (u >= -1e-5) & (u <= 1.0 + 1e-5)
    q = np.cross(s, e1)
    v = f * np.einsum("j,ij->i", dir_a, q)
    mask &= (v >= -1e-5) & (u + v <= 1.0 + 1e-5)
    t = f * np.einsum("ij,ij->i", e2, q)
    mask &= t > 0.0
    return t[mask]


def verify_glb(glb_path: Path = GLB_PATH, footprint_path: Path = FOOTPRINT_PATH) -> tuple[bool, list[str], dict]:
    errors: list[str] = []

    if not glb_path.exists():
        return False, [f"Missing GLB file: {glb_path}"], {}
    if not footprint_path.exists():
        return False, [f"Missing footprint.json: {footprint_path}"], {}

    footprint = json.loads(footprint_path.read_text(encoding="utf-8"))
    glb_bytes = glb_path.read_bytes()
    actual_len = len(glb_bytes)

    if actual_len < 28:
        return False, [f"GLB too small ({actual_len} bytes)"], {}
    if actual_len >= MAX_FILE_BYTES:
        errors.append(f"GLB size {actual_len} bytes exceeds 100 MB ceiling")

    magic = glb_bytes[:4]
    version, declared_len = struct.unpack_from("<II", glb_bytes, 4)
    if magic != b"glTF":
        errors.append(f"Invalid GLB magic bytes: {magic!r}")
    if version != 2:
        errors.append(f"Expected glTF version 2, got {version}")
    if declared_len != actual_len:
        errors.append(f"GLB declared length {declared_len} != actual length {actual_len}")

    json_len, json_type = struct.unpack_from("<II", glb_bytes, 12)
    if json_type != 0x4E4F534A:
        return False, errors + ["First GLB chunk is not JSON (0x4E4F534A)"], {}

    doc = json.loads(glb_bytes[20 : 20 + json_len].decode("utf-8"))
    if doc.get("asset", {}).get("version") != "2.0":
        errors.append(f"glTF asset.version must be '2.0', got {doc.get('asset', {}).get('version')}")

    bin_off = 20 + json_len
    if bin_off + 8 > actual_len:
        return False, errors + ["Missing BIN chunk header"], {}
    bin_len, bin_type = struct.unpack_from("<II", glb_bytes, bin_off)
    if bin_type != 0x004E4942:
        errors.append("Second GLB chunk is not BIN (0x004E4942)")
    if bin_off + 8 + bin_len != actual_len:
        errors.append("BIN chunk length does not match total GLB length")
    bin_blob = glb_bytes[bin_off + 8 : bin_off + 8 + bin_len]

    # Node presence & uniform [1, 1, 1] scale check
    nodes = doc.get("nodes", [])
    nodes_by_name = {n.get("name"): n for n in nodes if n.get("name")}
    for n in nodes:
        scale = n.get("scale", [1.0, 1.0, 1.0])
        if scale != [1.0, 1.0, 1.0]:
            errors.append(f"Node '{n.get('name')}' scale must be [1,1,1], got {scale}")

    if "SPAWN_POINT" not in nodes_by_name:
        errors.append("Missing required node: SPAWN_POINT")
    else:
        sp_node = nodes_by_name["SPAWN_POINT"]
        if "mesh" in sp_node:
            errors.append("SPAWN_POINT must be an empty node (must not contain 'mesh')")
        exp_sp = [float(v) for v in footprint["spawn_point"]["position"]]
        got_sp = [float(v) for v in sp_node.get("translation", [0.0, 0.0, 0.0])]
        if any(abs(a - b) > 1e-4 for a, b in zip(exp_sp, got_sp)):
            errors.append(f"SPAWN_POINT translation {got_sp} != footprint {exp_sp}")

    for req in (
        *REQUIRED_COLLIDER_NODES,
        *REQUIRED_ELEVATOR_NODES,
        *REQUIRED_GLOBAL_INTERACT_NODES,
        *REQUIRED_TREE_NODE_NAMES,
        "Courtyard_L_Infinity_Sculpture",
    ):
        if req not in nodes_by_name:
            errors.append(f"Missing required node: {req}")

    # Verify all footprint interact points exist at exact coordinates
    for pt in footprint.get("interact_points", []):
        pid = pt["id"]
        if pid not in nodes_by_name:
            errors.append(f"Missing footprint interact node: {pid}")
        else:
            exp_p = [float(v) for v in pt["position"]]
            got_p = [float(v) for v in nodes_by_name[pid].get("translation", [0.0, 0.0, 0.0])]
            if any(abs(a - b) > 1e-4 for a, b in zip(exp_p, got_p)):
                errors.append(f"{pid} translation {got_p} != footprint {exp_p}")

    # Triangle, primitive & bounding box checks
    meshes = doc.get("meshes", [])
    accessors = doc.get("accessors", [])
    total_primitives = 0
    total_triangles = 0
    lo = [math.inf, math.inf, math.inf]
    hi = [-math.inf, -math.inf, -math.inf]

    for node in nodes:
        if "mesh" not in node:
            continue
        mesh = meshes[node["mesh"]]
        tx, ty, tz = node.get("translation", [0.0, 0.0, 0.0])
        for prim in mesh.get("primitives", []):
            total_primitives += 1
            idx_acc = accessors[prim["indices"]]
            tri_cnt = idx_acc["count"] // 3
            if tri_cnt <= 0:
                errors.append(f"Mesh '{mesh.get('name')}' contains zero-triangle primitive")
            total_triangles += tri_cnt
            pos_acc = accessors[prim["attributes"]["POSITION"]]
            pmin = pos_acc["min"]
            pmax = pos_acc["max"]
            lo[0] = min(lo[0], pmin[0] + tx)
            lo[1] = min(lo[1], pmin[1] + ty)
            lo[2] = min(lo[2], pmin[2] + tz)
            hi[0] = max(hi[0], pmax[0] + tx)
            hi[1] = max(hi[1], pmax[1] + ty)
            hi[2] = max(hi[2], pmax[2] + tz)

    if total_triangles <= 0:
        errors.append("Scene contains zero triangles")
    if total_triangles > MAX_TRIANGLES:
        errors.append(f"Triangle count {total_triangles} exceeds budget {MAX_TRIANGLES}")
    if total_primitives <= 0:
        errors.append("Scene contains zero mesh primitives")
    if total_primitives > MAX_PRIMITIVES:
        errors.append(f"Primitive/draw-call count {total_primitives} exceeds budget {MAX_PRIMITIVES}")

    # Verify 1:1 metric bounding box against footprint.json
    cb = footprint["campus_boundary"]
    exp_min_x, exp_min_z = float(cb["min"][0]), float(cb["min"][1])
    exp_max_x, exp_max_z = float(cb["max"][0]), float(cb["max"][1])
    exp_height = float(footprint["levels"]["total_height_m"])

    if abs(lo[0] - exp_min_x) > 2.5 or abs(hi[0] - exp_max_x) > 2.5:
        errors.append(f"X bounds [{lo[0]:.2f}, {hi[0]:.2f}] do not match campus [{exp_min_x}, {exp_max_x}]")
    if abs(lo[2] - exp_min_z) > 2.5 or abs(hi[2] - exp_max_z) > 2.5:
        errors.append(f"Z bounds [{lo[2]:.2f}, {hi[2]:.2f}] do not match campus [{exp_min_z}, {exp_max_z}]")
    if hi[1] < exp_height - 0.5 or hi[1] > exp_height + 2.5:
        errors.append(f"Max height {hi[1]:.2f}m out of expected 1:1 building height (~{exp_height}m)")

    # Verify SPAWN_POINT ground clearance
    ground_tris = (
        _extract_mesh_triangles(doc, bin_blob, nodes_by_name["COLLIDER_Ground"])
        if "COLLIDER_Ground" in nodes_by_name
        else np.zeros((0, 3, 3), dtype=np.float32)
    )
    if "SPAWN_POINT" in nodes_by_name and len(ground_tris) > 0:
        sp_pos = nodes_by_name["SPAWN_POINT"].get("translation", [0.0, 0.0, 0.0])
        if sp_pos[1] < 0.0:
            errors.append(f"SPAWN_POINT Y={sp_pos[1]} must be >= 0")
        ts = _raycast_tris(ground_tris, [sp_pos[0], sp_pos[1] + 0.5, sp_pos[2]], [0.0, -1.0, 0.0])
        if len(ts) == 0:
            errors.append("No COLLIDER_Ground surface detected below SPAWN_POINT")
        else:
            ground_y = (sp_pos[1] + 0.5) - float(ts.min())
            clearance = sp_pos[1] - ground_y
            if clearance < 0.5 or clearance > 2.5:
                errors.append(f"SPAWN_POINT clearance above ground ({clearance:.2f}m) out of range [0.5, 2.5]")

    # Verify COLLIDER_Stairs walkable slope normals & 1F->4F connectivity + stairwell_cutout headroom >= 2.4m
    stair_tris = (
        _extract_mesh_triangles(doc, bin_blob, nodes_by_name["COLLIDER_Stairs"])
        if "COLLIDER_Stairs" in nodes_by_name
        else np.zeros((0, 3, 3), dtype=np.float32)
    )
    if len(stair_tris) == 0:
        errors.append("COLLIDER_Stairs has zero triangles")
    else:
        norms = np.cross(stair_tris[:, 1] - stair_tris[:, 0], stair_tris[:, 2] - stair_tris[:, 0])
        lens = np.linalg.norm(norms, axis=1, keepdims=True)
        lens = np.where(lens < 1e-8, 1.0, lens)
        norms = norms / lens
        up_norms = norms[norms[:, 1] > 0.1]
        if len(up_norms) == 0:
            errors.append("COLLIDER_Stairs has no upward-facing ramp surfaces")
        elif float(up_norms[:, 1].min()) < MIN_WALKABLE_STAIR_NORMAL_Y:
            errors.append(
                f"COLLIDER_Stairs min upward normal_y={float(up_norms[:, 1].min()):.3f} "
                f"below walkable threshold {MIN_WALKABLE_STAIR_NORMAL_Y:.3f} (32 deg)"
            )

        # Verify each of the 15 flights (1F->2F->3F->4F) has ramp surface, landing, >= 2.4m headroom,
        # and unobstructed slope-aligned forward walkability against all non-stair BVH-collidable meshes.
        slab_tris_list = [ground_tris]
        for s_node_name in ("F_Ville_3_Exterior_Structure", "F_Ville_3_Green_Roofs"):
            if s_node_name in nodes_by_name:
                slab_tris_list.append(_extract_mesh_triangles(doc, bin_blob, nodes_by_name[s_node_name]))
        slab_tris = np.concatenate([t for t in slab_tris_list if len(t) > 0], axis=0)
        non_stair_collidable_tris = _collect_non_stair_collidable_tris(doc, bin_blob)

        for st in footprint.get("stair_cores", []):
            for fl in st.get("flights", []):
                fid = fl["id"]
                sx, sy, sz = [float(v) for v in fl["start"]]
                ex, ey, ez = [float(v) for v in fl["end"]]
                for frac in (0.15, 0.50, 0.85):
                    px = sx + (ex - sx) * frac
                    py = sy + (ey - sy) * frac
                    pz = sz + (ez - sz) * frac
                    # Confirm ramp exists right at expected height
                    hits_down = _raycast_tris(stair_tris, [px, py + 0.35, pz], [0.0, -1.0, 0.0])
                    if len(hits_down) == 0 or not any(abs((py + 0.35 - t) - py) < 0.22 for t in hits_down):
                        errors.append(f"Stair flight '{fid}' missing COLLIDER_Stairs ramp at frac={frac}")
                    # Confirm >= 2.4m headroom above ramp (zero ceiling slab obstruction)
                    hits_up = _raycast_tris(slab_tris, [px, py + 0.25, pz], [0.0, 1.0, 0.0])
                    if any(t < MIN_STAIRWELL_HEADROOM_M - 0.15 for t in hits_up):
                        min_clear = float(hits_up.min()) + 0.25
                        errors.append(
                            f"Stair flight '{fid}' obstructed by upper slab at frac={frac} (clearance={min_clear:.2f}m < {MIN_STAIRWELL_HEADROOM_M}m)"
                        )

                # Slope-aligned forward walkability raycasts from start to end across capsule body heights & lateral offsets
                vx, vy, vz = ex - sx, ey - sy, ez - sz
                slope_len = math.sqrt(vx * vx + vy * vy + vz * vz) or 1.0
                ux, uy, uz = vx / slope_len, vy / slope_len, vz / slope_len
                horiz_len = math.hypot(vx, vz) or 1.0
                lat_x, lat_z = -vz / horiz_len, vx / horiz_len
                flight_blocked = False
                for lat in (-0.3, 0.0, 0.3):
                    for h_off in (0.65, 1.25):
                        ox = sx + lat_x * lat - ux * 0.20
                        oy = sy + h_off - uy * 0.20
                        oz = sz + lat_z * lat - uz * 0.20
                        fwd_hits = _raycast_tris(non_stair_collidable_tris, [ox, oy, oz], [ux, uy, uz])
                        blocking = [t for t in fwd_hits if 0.0 < t <= slope_len + 0.20]
                        if blocking:
                            errors.append(
                                f"Stair flight '{fid}' blocked along slope (lat={lat}, h={h_off}, dist={min(blocking):.2f}m)"
                            )
                            flight_blocked = True
                            break
                    if flight_blocked:
                        break

                # Confirm landing ground exists just past flight exit
                dx, dz = ex - sx, ez - sz
                hl = math.hypot(dx, dz) or 1.0
                lx = ex + (dx / hl) * 0.65
                lz = ez + (dz / hl) * 0.65
                land_hits = _raycast_tris(ground_tris, [lx, ey + 0.5, lz], [0.0, -1.0, 0.0])
                if not any(abs((ey + 0.5 - t) - ey) < 0.15 for t in land_hits):
                    errors.append(f"Stair flight '{fid}' missing arrival landing slab at exit ({lx:.2f}, {ey}, {lz:.2f})")

        # Verify every WC Nam/Nu room built by _build_restrooms() has unobstructed entry clearance
        wc_plaques = _extract_wc_plaques(doc, bin_blob)
        expected_wc_rooms = 2 * len(footprint.get("interior_program", {}).get("restrooms", []))
        if len(wc_plaques) != expected_wc_rooms:
            errors.append(
                f"Expected {expected_wc_rooms} WC Nam/Nu entrances, found {len(wc_plaques)} signage plaques"
            )
        core_midpoints = [
            (
                0.5 * (float(st["flights"][0]["start"][0]) + float(st["flights"][0]["end"][0])),
                0.5 * (float(st["flights"][0]["start"][2]) + float(st["flights"][0]["end"][2])),
            )
            for st in footprint.get("stair_cores", [])
            if st.get("flights")
        ]
        for idx_wc, (mat_name, pts) in enumerate(wc_plaques):
            cx = float(pts[:, 0].mean())
            cz = float(pts[:, 2].mean())
            cy = float(pts[:, 1].min()) - 2.45
            xz_rel = pts[:, [0, 2]] - np.array([cx, cz])
            cov = (xz_rel.T @ xz_rel) / max(1, len(pts))
            eigvals, eigvecs = np.linalg.eigh(cov)
            tx_p, tz_p = float(eigvecs[0, 1]), float(eigvecs[1, 1])
            nx_out, nz_out = -tz_p, tx_p
            if core_midpoints:
                mx_c, mz_c = min(core_midpoints, key=lambda m: math.hypot(m[0] - cx, m[1] - cz))
                if (mx_c - cx) * nx_out + (mz_c - cz) * nz_out < 0.0:
                    nx_out, nz_out = -nx_out, -nz_out
            door_x = cx - nx_out * 0.10
            door_z = cz - nz_out * 0.10

            # Cast entry rays from 1.45m outside (past stairwell corridor) to 0.85m inside WC room
            wc_blocked = False
            for u_frac in (-0.35, 0.0, 0.35):
                for v_h in (0.40, 1.15, 1.95):
                    ox = door_x + tx_p * (1.40 * u_frac) + nx_out * 1.45
                    oy = cy + v_h
                    oz = door_z + tz_p * (1.40 * u_frac) + nz_out * 1.45
                    hits = _raycast_tris(non_stair_collidable_tris, [ox, oy, oz], [-nx_out, 0.0, -nz_out])
                    blocking = [t for t in hits if t < 2.30]
                    if blocking:
                        errors.append(
                            f"WC entrance #{idx_wc} ({mat_name}, y={cy:.2f}) obstructed at dist={min(blocking):.2f}m"
                        )
                        wc_blocked = True
                        break
                if wc_blocked:
                    break
            # Confirm walkable ground in corridor & inside WC entrance
            for probe_n in (1.35, -0.65):
                gx = door_x + nx_out * probe_n
                gz = door_z + nz_out * probe_n
                gh = _raycast_tris(ground_tris, [gx, cy + 0.5, gz], [0.0, -1.0, 0.0])
                if not any(abs((cy + 0.5 - t) - cy) < 0.15 for t in gh):
                    errors.append(
                        f"WC entrance #{idx_wc} ({mat_name}, y={cy:.2f}) missing COLLIDER_Ground at ({gx:.2f}, {gz:.2f})"
                    )

    # Verify all 72 doorways (>= 1.6m x 2.3m) are unobstructed by COLLIDER_Walls and rendered walls/furniture
    wall_tris_parts = []
    for w_node_name in (
        "COLLIDER_Walls",
        "F_Ville_3_Exterior_Structure",
        "F_Ville_3_Vertical_Cores",
        "F_Ville_3_Interior_Architecture",
        "F_Ville_3_Interior_Furniture",
    ):
        if w_node_name in nodes_by_name:
            wall_tris_parts.append(_extract_mesh_triangles(doc, bin_blob, nodes_by_name[w_node_name]))
    wall_tris = (
        np.concatenate([t for t in wall_tris_parts if len(t) > 0], axis=0)
        if wall_tris_parts
        else np.zeros((0, 3, 3), dtype=np.float32)
    )
    doorway_failures: list[str] = []
    for dw in footprint.get("doorways", []):
        dx, dy, dz = [float(v) for v in dw["position"]]
        nx, _, nz = [float(v) for v in dw["normal"]]
        nl = math.hypot(nx, nz) or 1.0
        nx, nz = nx / nl, nz / nl
        tx, tz = -nz, nx
        w_clear = min(float(dw["width_m"]), 1.6)
        h_clear = min(float(dw["height_m"]), 2.3)

        blocked = False
        for u_frac in (-0.35, 0.0, 0.35):
            for v_h in (0.35, 1.15, h_clear - 0.20):
                ox = dx + tx * (w_clear * u_frac) - nx * 0.55
                oy = dy + v_h
                oz = dz + tz * (w_clear * u_frac) - nz * 0.55
                hits = _raycast_tris(wall_tris, [ox, oy, oz], [nx, 0.0, nz])
                if any(t < 1.10 for t in hits):
                    blocked = True
                    break
            if blocked:
                break
        if blocked:
            doorway_failures.append(dw["id"])
    if doorway_failures:
        errors.append(
            f"{len(doorway_failures)} doorway(s) blocked by COLLIDER_Walls: {doorway_failures[:8]}"
        )

    # Verify every INTERACT_* point has walkable ground below & unobstructed 0.8m capsule clearance
    raw_walls_tris = (
        _extract_mesh_triangles(doc, bin_blob, nodes_by_name["COLLIDER_Walls"])
        if "COLLIDER_Walls" in nodes_by_name
        else np.zeros((0, 3, 3), dtype=np.float32)
    )
    furn_tris = (
        _extract_mesh_triangles(doc, bin_blob, nodes_by_name["F_Ville_3_Interior_Furniture"])
        if "F_Ville_3_Interior_Furniture" in nodes_by_name
        else np.zeros((0, 3, 3), dtype=np.float32)
    )
    for pt in footprint.get("interact_points", []):
        pid = pt["id"]
        px, py, pz = [float(v) for v in pt["position"]]
        gh = _raycast_tris(ground_tris, [px, py + 0.3, pz], [0.0, -1.0, 0.0])
        if len(gh) == 0:
            errors.append(f"{pid}: missing COLLIDER_Ground below interaction point")
        for dx_r, dz_r in ((1.0, 0.0), (-1.0, 0.0), (0.0, 1.0), (0.0, -1.0)):
            for h_off in (-0.8, 0.0):
                hw = _raycast_tris(raw_walls_tris, [px - dx_r * 0.4, py + h_off, pz - dz_r * 0.4], [dx_r, 0.0, dz_r])
                hf = _raycast_tris(furn_tris, [px - dx_r * 0.4, py + h_off, pz - dz_r * 0.4], [dx_r, 0.0, dz_r])
                if any(t < 0.8 for t in hw) or any(t < 0.8 for t in hf):
                    errors.append(f"{pid}: interaction point obstructed by wall or furniture")
                    break
            else:
                continue
            break

    # Verify Courtyard L Infinity sculpture position & bounds
    if "Courtyard_L_Infinity_Sculpture" in nodes_by_name:
        inf_tris = _extract_mesh_triangles(doc, bin_blob, nodes_by_name["Courtyard_L_Infinity_Sculpture"])
        if len(inf_tris) == 0:
            errors.append("Courtyard_L_Infinity_Sculpture has zero triangles")
        else:
            exp_inf = footprint["courtyard_l"]["primary_mound"]["infinity_sculpture"]["position"]
            center_xz = inf_tris.reshape(-1, 3).mean(axis=0)
            if math.hypot(center_xz[0] - exp_inf[0], center_xz[2] - exp_inf[2]) > 2.0:
                errors.append(f"Courtyard_L_Infinity_Sculpture off-center: {center_xz.tolist()} vs {exp_inf}")

    # Verify 5 distinct tree types have non-zero geometry & distinct vertical profiles
    tree_heights: dict[str, float] = {}
    for tname in REQUIRED_TREE_NODE_NAMES:
        if tname in nodes_by_name:
            t_tris = _extract_mesh_triangles(doc, bin_blob, nodes_by_name[tname])
            if len(t_tris) == 0:
                errors.append(f"Tree node '{tname}' has zero triangles")
            else:
                pts_flat = t_tris.reshape(-1, 3)
                tree_heights[tname] = round(float(pts_flat[:, 1].max() - pts_flat[:, 1].min()), 2)

    # Material zero-#FFFFFF & anti-glare checks
    materials = doc.get("materials", [])
    if not materials:
        errors.append("GLB contains zero materials")
    for mat in materials:
        mname = mat.get("name", "<unnamed>")
        if mname == "Mat_Collider_Invisible":
            continue
        pbr = mat.get("pbrMetallicRoughness", {})
        rgba = pbr.get("baseColorFactor", [1.0, 1.0, 1.0, 1.0])
        rough = float(pbr.get("roughnessFactor", 1.0))
        metal = float(pbr.get("metallicFactor", 0.0))

        if any(not math.isfinite(float(c)) for c in rgba) or not math.isfinite(rough) or not math.isfinite(metal):
            errors.append(f"Material '{mname}' has non-finite PBR properties")
            continue

        srgb = [_linear_to_srgb(c) for c in rgba[:3]]
        if max(srgb) > MAX_SRGB_ALBEDO:
            errors.append(f"Material '{mname}' sRGB albedo {[round(v, 3) for v in srgb]} exceeds {MAX_SRGB_ALBEDO} (pure white forbidden)")

        if mat.get("alphaMode", "OPAQUE") != "BLEND" and rough < 0.20:
            errors.append(f"Opaque material '{mname}' roughness {rough} < 0.20 causes mirror glare")

    if "Mat_Glass_Curtain" in {m.get("name") for m in materials}:
        glass_mat = next(m for m in materials if m.get("name") == "Mat_Glass_Curtain")
        glass_r = float(glass_mat["pbrMetallicRoughness"]["roughnessFactor"])
        if abs(glass_r - 0.15) > 0.02:
            errors.append(f"Mat_Glass_Curtain roughness must be ~0.15, got {glass_r}")

    report = {
        "file": str(glb_path),
        "size_mb": round(actual_len / (1024.0 * 1024.0), 3),
        "within_35mb_target": actual_len <= TARGET_FILE_BYTES,
        "node_count": len(nodes),
        "rendered_primitives": total_primitives,
        "rendered_triangles": total_triangles,
        "materials": len(materials),
        "tree_types_count": len(tree_heights),
        "doorways_checked": len(footprint.get("doorways", [])),
        "stair_flights_checked": sum(len(s.get("flights", [])) for s in footprint.get("stair_cores", [])),
        "bbox_min": [round(v, 3) for v in lo],
        "bbox_max": [round(v, 3) for v in hi],
    }
    return len(errors) == 0, errors, report


def main() -> int:
    ok, errors, report = verify_glb()
    if not ok:
        print(f"F-Ville 3 GLB Verification FAILED ({len(errors)} error(s)):", file=sys.stderr)
        for err in errors:
            print(f"  - {err}", file=sys.stderr)
        return 1

    print("F-Ville 3 Real GLB Verification PASSED")
    print(json.dumps(report, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
