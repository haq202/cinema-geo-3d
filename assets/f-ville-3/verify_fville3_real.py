#!/usr/bin/env python3
"""Automated verification suite for assets/f-ville-3/f-ville-3-real.glb."""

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
TARGET_FILE_BYTES = 25 * 1024 * 1024
MAX_PRIMITIVES = 120
MAX_TRIANGLES = 300_000
MIN_WALKABLE_SLOPE_NORMAL_Y = 0.65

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
    "INTERACT_auditorium_o",
    "INTERACT_lounge_b",
    "INTERACT_reception_a",
    "INTERACT_amenities_l",
    "INTERACT_meeting_1f",
    "INTERACT_meeting_2f",
    "INTERACT_pantry_1f",
    "INTERACT_pantry_2f",
    "INTERACT_recreation_zone",
)

HIGH_ROUGHNESS_ARCH_MATERIALS = (
    "Mat_Concrete",
    "Mat_Louver_White",
    "Mat_Wall_Interior",
)


def _extract_mesh_triangles(
    doc: dict,
    bin_blob: bytes,
    node: dict,
) -> np.ndarray:
    mesh = doc["meshes"][node["mesh"]]
    all_tris: list[np.ndarray] = []
    for prim in mesh["primitives"]:
        acc_p = doc["accessors"][prim["attributes"]["POSITION"]]
        bv_p = doc["bufferViews"][acc_p["bufferView"]]
        p_off = bv_p.get("byteOffset", 0) + acc_p.get("byteOffset", 0)
        verts = np.frombuffer(
            bin_blob[p_off : p_off + acc_p["count"] * 12], dtype=np.float32
        ).reshape(-1, 3)

        acc_i = doc["accessors"][prim["indices"]]
        bv_i = doc["bufferViews"][acc_i["bufferView"]]
        i_off = bv_i.get("byteOffset", 0) + acc_i.get("byteOffset", 0)
        dt = np.uint16 if acc_i["componentType"] == 5123 else np.uint32
        idx = np.frombuffer(
            bin_blob[i_off : i_off + acc_i["count"] * np.dtype(dt).itemsize], dtype=dt
        ).reshape(-1, 3)
        all_tris.append(verts[idx])
    return np.concatenate(all_tris, axis=0)


def _raycast_tris(tris: np.ndarray, orig: list[float], direction: list[float]) -> np.ndarray:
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
    mask &= (u >= -1e-6) & (u <= 1.0 + 1e-6)
    q = np.cross(s, e1)
    v = f * np.einsum("j,ij->i", dir_a, q)
    mask &= (v >= -1e-6) & (u + v <= 1.0 + 1e-6)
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

    for req in (*REQUIRED_COLLIDER_NODES, *REQUIRED_ELEVATOR_NODES, *REQUIRED_GLOBAL_INTERACT_NODES):
        if req not in nodes_by_name:
            errors.append(f"Missing required node: {req}")

    # Verify all footprint interact points exist at expected coordinates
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

    # Verify SPAWN_POINT Y >= 0 and ground clearance above COLLIDER_Ground
    if "SPAWN_POINT" in nodes_by_name and "COLLIDER_Ground" in nodes_by_name:
        sp_pos = nodes_by_name["SPAWN_POINT"].get("translation", [0.0, 0.0, 0.0])
        if sp_pos[1] < 0.0:
            errors.append(f"SPAWN_POINT Y={sp_pos[1]} must be >= 0")
        ground_tris = _extract_mesh_triangles(doc, bin_blob, nodes_by_name["COLLIDER_Ground"])
        ts = _raycast_tris(ground_tris, [sp_pos[0], sp_pos[1] + 0.5, sp_pos[2]], [0.0, -1.0, 0.0])
        if len(ts) == 0:
            errors.append("No COLLIDER_Ground surface detected below SPAWN_POINT")
        else:
            ground_y = (sp_pos[1] + 0.5) - float(ts.min())
            clearance = sp_pos[1] - ground_y
            if clearance < 0.5 or clearance > 2.5:
                errors.append(f"SPAWN_POINT clearance above ground ({clearance:.2f}m) out of range [0.5, 2.5]")

    # Verify COLLIDER_Stairs walkable slope normals
    if "COLLIDER_Stairs" in nodes_by_name:
        stair_tris = _extract_mesh_triangles(doc, bin_blob, nodes_by_name["COLLIDER_Stairs"])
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
            elif float(up_norms[:, 1].min()) < MIN_WALKABLE_SLOPE_NORMAL_Y:
                errors.append(
                    f"COLLIDER_Stairs min upward normal_y={float(up_norms[:, 1].min()):.3f} "
                    f"below walkable threshold {MIN_WALKABLE_SLOPE_NORMAL_Y}"
                )

    # Material contrast & non-glare checks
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
        if all(float(c) > 0.90 for c in rgba[:3]):
            errors.append(f"Material '{mname}' baseColor {rgba[:3]} is pure-white glare (> 0.90)")
        if rough < 0.20:
            errors.append(f"Material '{mname}' roughness {rough} < 0.20 causes mirror glare")
        if mname in HIGH_ROUGHNESS_ARCH_MATERIALS:
            if max(float(c) for c in rgba[:3]) > 0.85:
                errors.append(f"Architectural material '{mname}' RGB {rgba[:3]} exceeds 0.85 anti-glare cap")
            if rough < 0.72:
                errors.append(f"Architectural material '{mname}' roughness {rough} < 0.72")

    report = {
        "file": str(glb_path),
        "size_mb": round(actual_len / (1024.0 * 1024.0), 3),
        "within_25mb_target": actual_len <= TARGET_FILE_BYTES,
        "node_count": len(nodes),
        "rendered_primitives": total_primitives,
        "rendered_triangles": total_triangles,
        "materials": len(materials),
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
