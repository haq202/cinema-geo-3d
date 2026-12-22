use serde::de::IgnoredAny;
use serde::Deserialize;
use shared_models::{AssetMetadata, BoundingBox};
use spatial_core::bbox;

use crate::glb::{validate_embedded_uris, ParsedGlb};
use crate::AssetError;

const MODE_TRIANGLES: u32 = 4;
const MODE_TRIANGLE_STRIP: u32 = 5;
const MODE_TRIANGLE_FAN: u32 = 6;

#[derive(Debug, Deserialize)]
pub struct GltfDocument {
    pub asset: GltfAsset,
    #[serde(default)]
    pub nodes: Vec<IgnoredAny>,
    #[serde(default)]
    pub meshes: Vec<GltfMesh>,
    #[serde(default)]
    pub accessors: Vec<GltfAccessor>,
    #[serde(default)]
    pub buffers: Vec<GltfBuffer>,
    #[serde(default)]
    pub images: Vec<GltfImage>,
}

#[derive(Debug, Deserialize)]
pub struct GltfAsset {
    pub version: String,
}

#[derive(Debug, Deserialize)]
pub struct GltfMesh {
    #[serde(default)]
    pub primitives: Vec<GltfPrimitive>,
}

#[derive(Debug, Default, Deserialize)]
pub struct GltfAttributes {
    #[serde(rename = "POSITION", default)]
    pub position: Option<usize>,
}

#[derive(Debug, Deserialize)]
pub struct GltfPrimitive {
    #[serde(default)]
    pub attributes: GltfAttributes,
    #[serde(default)]
    pub indices: Option<usize>,
    #[serde(default)]
    pub mode: Option<u32>,
}

#[derive(Debug, Deserialize)]
pub struct GltfAccessor {
    pub count: u64,
    #[serde(default)]
    pub min: Option<Vec<f64>>,
    #[serde(default)]
    pub max: Option<Vec<f64>>,
}

#[derive(Debug, Deserialize)]
pub struct GltfBuffer {
    #[serde(rename = "byteLength")]
    pub byte_length: u64,
    #[serde(default)]
    pub uri: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct GltfImage {
    #[serde(default)]
    pub uri: Option<String>,
}

/// Extracts polycount, node/mesh counts, and aggregated 3D bounding box from parsed GLB.
pub fn extract_metadata(parsed: &ParsedGlb<'_>) -> Result<AssetMetadata, AssetError> {
    let doc: GltfDocument = serde_json::from_slice(parsed.json_bytes)?;
    if doc.asset.version != "2.0" {
        return Err(AssetError::InvalidMetadata(
            "glTF asset.version must be 2.0",
        ));
    }
    validate_embedded_uris(&doc)?;

    let mut total_buffer_bytes: u64 = 0;
    for (idx, buf) in doc.buffers.iter().enumerate() {
        match buf.uri.as_deref() {
            None => {
                if idx > 0 {
                    return Err(AssetError::InvalidMetadata(
                        "only buffer[0] may omit uri in GLB",
                    ));
                }
                let bin = parsed.bin_bytes.ok_or(AssetError::InvalidMetadata(
                    "GLB buffer[0] requires BIN chunk",
                ))?;
                if buf.byte_length > bin.len() as u64 {
                    return Err(AssetError::InvalidMetadata(
                        "buffer[0].byteLength exceeds BIN chunk length",
                    ));
                }
            }
            Some(uri) => {
                let (_, payload) = uri
                    .split_once(',')
                    .ok_or(AssetError::InvalidMetadata("invalid buffer data URI"))?;
                if buf.byte_length > payload.len() as u64 {
                    return Err(AssetError::InvalidMetadata(
                        "buffer.byteLength exceeds inline data URI payload",
                    ));
                }
            }
        }
        total_buffer_bytes =
            total_buffer_bytes
                .checked_add(buf.byte_length)
                .ok_or(AssetError::InvalidMetadata(
                    "total buffer byteLength overflow",
                ))?;
    }

    let mesh_count = u32::try_from(doc.meshes.len())
        .map_err(|_| AssetError::InvalidMetadata("mesh count overflow"))?;
    let node_count = u32::try_from(doc.nodes.len())
        .map_err(|_| AssetError::InvalidMetadata("node count overflow"))?;

    let mut triangle_count: u64 = 0;
    let mut aggregated_bbox: Option<BoundingBox> = None;

    for mesh in &doc.meshes {
        for prim in &mesh.primitives {
            let pos_accessor_idx = prim.attributes.position;
            if let Some(pos_idx) = pos_accessor_idx {
                let accessor = doc
                    .accessors
                    .get(pos_idx)
                    .ok_or(AssetError::InvalidMetadata(
                        "POSITION accessor out of bounds",
                    ))?;
                if accessor.count > total_buffer_bytes {
                    return Err(AssetError::InvalidMetadata(
                        "POSITION accessor count exceeds declared buffer bytes",
                    ));
                }
                if let (Some(min), Some(max)) = (&accessor.min, &accessor.max) {
                    if min.len() != 3 || max.len() != 3 {
                        return Err(AssetError::InvalidMetadata(
                            "POSITION accessor min/max must have 3 components",
                        ));
                    }
                    let prim_bbox = BoundingBox {
                        min: [min[0], min[1], min[2]],
                        max: [max[0], max[1], max[2]],
                    };
                    bbox::validate_bbox(&prim_bbox)?;
                    aggregated_bbox = Some(match aggregated_bbox {
                        Some(existing) => bbox::union(&existing, &prim_bbox)?,
                        None => prim_bbox,
                    });
                }
            }

            let element_count = if let Some(idx_acc) = prim.indices {
                let acc = doc
                    .accessors
                    .get(idx_acc)
                    .ok_or(AssetError::InvalidMetadata(
                        "indices accessor out of bounds",
                    ))?;
                if acc.count > total_buffer_bytes {
                    return Err(AssetError::InvalidMetadata(
                        "indices accessor count exceeds declared buffer bytes",
                    ));
                }
                acc.count
            } else if let Some(pos_idx) = pos_accessor_idx {
                doc.accessors
                    .get(pos_idx)
                    .ok_or(AssetError::InvalidMetadata(
                        "POSITION accessor out of bounds",
                    ))?
                    .count
            } else {
                0
            };

            let mode = prim.mode.unwrap_or(MODE_TRIANGLES);
            let prim_tris = match mode {
                MODE_TRIANGLES => element_count / 3,
                MODE_TRIANGLE_STRIP | MODE_TRIANGLE_FAN => element_count.saturating_sub(2),
                _ => 0,
            };
            triangle_count = triangle_count
                .checked_add(prim_tris)
                .ok_or(AssetError::InvalidMetadata("triangle count overflow"))?;
            if triangle_count > i64::MAX as u64 {
                return Err(AssetError::InvalidMetadata(
                    "triangle count exceeds PostgreSQL BIGINT range",
                ));
            }
        }
    }

    let bounding_box = aggregated_bbox.unwrap_or(BoundingBox {
        min: [0.0, 0.0, 0.0],
        max: [0.0, 0.0, 0.0],
    });

    Ok(AssetMetadata {
        byte_size: parsed.byte_size,
        triangle_count,
        mesh_count,
        node_count,
        bounding_box,
        glb_version: parsed.version,
    })
}

#[cfg(test)]
mod tests {
    use crate::tests::build_synthetic_glb;
    use crate::{validate_and_inspect_glb, AssetError};

    #[test]
    fn handles_triangle_strip_fan_and_non_indexed_triangles() {
        let json = r#"{
            "asset": { "version": "2.0" },
            "meshes": [{
                "primitives": [
                    { "attributes": { "POSITION": 0 }, "mode": 5 },
                    { "attributes": { "POSITION": 1 }, "mode": 6 },
                    { "attributes": { "POSITION": 2 } }
                ]
            }],
            "accessors": [
                { "count": 5, "type": "VEC3", "min": [0.0, 0.0, 0.0], "max": [1.0, 1.0, 1.0] },
                { "count": 4, "type": "VEC3", "min": [-2.0, -1.0, 0.0], "max": [0.5, 2.0, 3.0] },
                { "count": 6, "type": "VEC3", "min": [0.0, 0.0, 0.0], "max": [1.0, 1.0, 1.0] }
            ],
            "buffers": [{ "byteLength": 128 }]
        }"#;
        let glb = build_synthetic_glb(json, &[0u8; 128]);
        let meta = validate_and_inspect_glb(&glb, 4096).unwrap();

        // Strip(5) => 3, Fan(4) => 2, Non-indexed Triangles(6) => 2 => total 7
        assert_eq!(meta.triangle_count, 7);
        assert_eq!(meta.bounding_box.min, [-2.0, -1.0, 0.0]);
        assert_eq!(meta.bounding_box.max, [1.0, 2.0, 3.0]);
    }

    #[test]
    fn rejects_spoofed_accessor_count_oob_accessor_and_invalid_bbox() {
        // Spoofed u64::MAX accessor count without backing buffer bytes
        let spoof_json = r#"{
            "asset": { "version": "2.0" },
            "meshes": [{ "primitives": [{ "attributes": { "POSITION": 0 }, "mode": 5 }] }],
            "accessors": [{ "count": 18446744073709551615 }],
            "buffers": [{ "byteLength": 16 }]
        }"#;
        let spoof_glb = build_synthetic_glb(spoof_json, &[0u8; 16]);
        assert!(matches!(
            validate_and_inspect_glb(&spoof_glb, 4096),
            Err(AssetError::InvalidMetadata(_))
        ));

        // Out-of-bounds accessor index
        let oob_json = r#"{
            "asset": { "version": "2.0" },
            "meshes": [{ "primitives": [{ "attributes": { "POSITION": 99 } }] }]
        }"#;
        let oob_glb = build_synthetic_glb(oob_json, &[]);
        assert!(matches!(
            validate_and_inspect_glb(&oob_glb, 4096),
            Err(AssetError::InvalidMetadata(_))
        ));

        // Inverted bounding box
        let inv_bbox_json = r#"{
            "asset": { "version": "2.0" },
            "meshes": [{ "primitives": [{ "attributes": { "POSITION": 0 } }] }],
            "accessors": [{ "count": 3, "min": [5.0, 0.0, 0.0], "max": [1.0, 1.0, 1.0] }],
            "buffers": [{ "byteLength": 36 }]
        }"#;
        let inv_glb = build_synthetic_glb(inv_bbox_json, &[0u8; 36]);
        assert!(matches!(
            validate_and_inspect_glb(&inv_glb, 4096),
            Err(AssetError::Spatial(_))
        ));
    }
}
