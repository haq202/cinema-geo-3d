#![forbid(unsafe_code)]

pub mod glb;
pub mod metadata;

pub use shared_models::{AssetMetadata, BoundingBox};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum AssetError {
    #[error("empty GLB payload")]
    EmptyPayload,
    #[error("payload size {size} exceeds max allowed {max_bytes} bytes")]
    PayloadTooLarge { size: usize, max_bytes: usize },
    #[error("invalid GLB header: {0}")]
    InvalidHeader(&'static str),
    #[error("unsupported GLB version {0}; expected version 2")]
    UnsupportedVersion(u32),
    #[error("invalid GLB chunk: {0}")]
    InvalidChunk(&'static str),
    #[error("GLB JSON chunk size {size} exceeds cap {max_bytes} bytes")]
    JsonChunkTooLarge { size: usize, max_bytes: usize },
    #[error("invalid glTF JSON: {0}")]
    InvalidGltfJson(#[from] serde_json::Error),
    #[error("external URI is not allowed in GLB assets: {0}")]
    ExternalUriNotAllowed(&'static str),
    #[error("invalid glTF metadata: {0}")]
    InvalidMetadata(&'static str),
    #[error(transparent)]
    Spatial(#[from] spatial_core::SpatialError),
}

/// Strictly validates a `.glb` v2 binary container and extracts mesh/bounding-box metadata.
pub fn validate_and_inspect_glb(
    bytes: &[u8],
    max_bytes: usize,
) -> Result<AssetMetadata, AssetError> {
    let parsed = glb::parse_glb(bytes, max_bytes)?;
    metadata::extract_metadata(&parsed)
}

#[cfg(test)]
mod tests {
    use super::*;

    pub(crate) fn build_synthetic_glb(json_str: &str, bin_data: &[u8]) -> Vec<u8> {
        let mut json_bytes = json_str.as_bytes().to_vec();
        while !json_bytes.len().is_multiple_of(4) {
            json_bytes.push(b' ');
        }

        let mut bin_bytes = bin_data.to_vec();
        while !bin_bytes.len().is_multiple_of(4) {
            bin_bytes.push(0);
        }

        let has_bin = !bin_bytes.is_empty();
        let total_len = 12 + 8 + json_bytes.len() + if has_bin { 8 + bin_bytes.len() } else { 0 };

        let mut out = Vec::with_capacity(total_len);
        out.extend_from_slice(b"glTF");
        out.extend_from_slice(&2u32.to_le_bytes());
        out.extend_from_slice(&(total_len as u32).to_le_bytes());

        out.extend_from_slice(&(json_bytes.len() as u32).to_le_bytes());
        out.extend_from_slice(&glb::CHUNK_TYPE_JSON.to_le_bytes());
        out.extend_from_slice(&json_bytes);

        if has_bin {
            out.extend_from_slice(&(bin_bytes.len() as u32).to_le_bytes());
            out.extend_from_slice(&glb::CHUNK_TYPE_BIN.to_le_bytes());
            out.extend_from_slice(&bin_bytes);
        }
        out
    }

    #[test]
    fn valid_glb_returns_expected_metadata() {
        let json = r#"{
            "asset": { "version": "2.0" },
            "nodes": [{ "mesh": 0 }, { "mesh": 0 }],
            "meshes": [{
                "primitives": [{
                    "attributes": { "POSITION": 0 },
                    "indices": 1,
                    "mode": 4
                }]
            }],
            "accessors": [
                { "count": 4, "type": "VEC3", "min": [-1.0, 0.0, -2.0], "max": [1.0, 3.0, 2.0] },
                { "count": 6, "type": "SCALAR" }
            ],
            "buffers": [{ "byteLength": 64 }]
        }"#;
        let glb = build_synthetic_glb(json, &[0u8; 64]);
        let meta = validate_and_inspect_glb(&glb, 1024 * 1024).unwrap();

        assert_eq!(meta.glb_version, 2);
        assert_eq!(meta.byte_size, glb.len() as u64);
        assert_eq!(meta.mesh_count, 1);
        assert_eq!(meta.node_count, 2);
        assert_eq!(meta.triangle_count, 2);
        assert_eq!(meta.bounding_box.min, [-1.0, 0.0, -2.0]);
        assert_eq!(meta.bounding_box.max, [1.0, 3.0, 2.0]);
    }

    #[test]
    fn rejects_wrong_magic_version_oversized_truncated_and_external_uri() {
        let json = r#"{"asset":{"version":"2.0"},"meshes":[],"nodes":[]}"#;
        let valid = build_synthetic_glb(json, &[]);

        // Empty and oversized payloads
        assert!(matches!(
            validate_and_inspect_glb(&[], 1024),
            Err(AssetError::EmptyPayload)
        ));
        assert!(matches!(
            validate_and_inspect_glb(&valid, valid.len() - 1),
            Err(AssetError::PayloadTooLarge { .. })
        ));

        // Wrong magic bytes
        let mut bad_magic = valid.clone();
        bad_magic[0..4].copy_from_slice(b"NOPE");
        assert!(matches!(
            validate_and_inspect_glb(&bad_magic, 4096),
            Err(AssetError::InvalidHeader(_))
        ));

        // Unsupported GLB v1
        let mut v1 = valid.clone();
        v1[4..8].copy_from_slice(&1u32.to_le_bytes());
        assert!(matches!(
            validate_and_inspect_glb(&v1, 4096),
            Err(AssetError::UnsupportedVersion(1))
        ));

        // 4-byte aligned JSON chunk length exceeding MAX_JSON_CHUNK_BYTES
        let mut oversized_json = valid.clone();
        let over_cap = (glb::MAX_JSON_CHUNK_BYTES + 4) as u32;
        oversized_json[12..16].copy_from_slice(&over_cap.to_le_bytes());
        assert!(matches!(
            validate_and_inspect_glb(&oversized_json, 4096),
            Err(AssetError::JsonChunkTooLarge { .. })
        ));

        // Truncated payload
        let truncated = &valid[..valid.len() - 4];
        assert!(matches!(
            validate_and_inspect_glb(truncated, 4096),
            Err(AssetError::InvalidHeader(_))
        ));

        // Unknown chunk type after JSON (28-byte aligned JSON chunk)
        let mut with_unknown_chunk = Vec::new();
        let json_b = b"{\"asset\":{\"version\":\"2.0\"}} ";
        assert!(json_b.len().is_multiple_of(4));
        let total = 12 + 8 + json_b.len() + 8 + 4;
        with_unknown_chunk.extend_from_slice(b"glTF");
        with_unknown_chunk.extend_from_slice(&2u32.to_le_bytes());
        with_unknown_chunk.extend_from_slice(&(total as u32).to_le_bytes());
        with_unknown_chunk.extend_from_slice(&(json_b.len() as u32).to_le_bytes());
        with_unknown_chunk.extend_from_slice(&glb::CHUNK_TYPE_JSON.to_le_bytes());
        with_unknown_chunk.extend_from_slice(json_b);
        with_unknown_chunk.extend_from_slice(&4u32.to_le_bytes());
        with_unknown_chunk.extend_from_slice(&0x1234_5678u32.to_le_bytes());
        with_unknown_chunk.extend_from_slice(&[1, 2, 3, 4]);
        assert!(matches!(
            validate_and_inspect_glb(&with_unknown_chunk, 4096),
            Err(AssetError::InvalidChunk(msg)) if msg.contains("second GLB chunk must be BIN")
        ));

        // Truncated BIN chunk header
        let mut trunc_bin = Vec::new();
        let total_trunc_bin = 12 + 8 + json_b.len() + 4;
        trunc_bin.extend_from_slice(b"glTF");
        trunc_bin.extend_from_slice(&2u32.to_le_bytes());
        trunc_bin.extend_from_slice(&(total_trunc_bin as u32).to_le_bytes());
        trunc_bin.extend_from_slice(&(json_b.len() as u32).to_le_bytes());
        trunc_bin.extend_from_slice(&glb::CHUNK_TYPE_JSON.to_le_bytes());
        trunc_bin.extend_from_slice(json_b);
        trunc_bin.extend_from_slice(&[0, 0, 0, 0]);
        assert!(matches!(
            validate_and_inspect_glb(&trunc_bin, 4096),
            Err(AssetError::InvalidChunk("truncated BIN chunk header"))
        ));

        // External URI and unsafe data: URI rejection
        let ext_uri_json = r#"{
            "asset":{"version":"2.0"},
            "buffers":[{"uri":"../secret.bin","byteLength":16}]
        }"#;
        let ext_glb = build_synthetic_glb(ext_uri_json, &[]);
        assert!(matches!(
            validate_and_inspect_glb(&ext_glb, 4096),
            Err(AssetError::ExternalUriNotAllowed(_))
        ));

        let svg_img_json = r#"{
            "asset":{"version":"2.0"},
            "images":[{"uri":"data:image/svg+xml;base64,PHN2Zz48L3N2Zz4="}]
        }"#;
        let svg_glb = build_synthetic_glb(svg_img_json, &[]);
        assert!(matches!(
            validate_and_inspect_glb(&svg_glb, 4096),
            Err(AssetError::ExternalUriNotAllowed(_))
        ));

        let html_img_json = r#"{
            "asset":{"version":"2.0"},
            "images":[{"uri":"data:text/html;base64,PHNjcmlwdD4="}]
        }"#;
        let html_glb = build_synthetic_glb(html_img_json, &[]);
        assert!(matches!(
            validate_and_inspect_glb(&html_glb, 4096),
            Err(AssetError::ExternalUriNotAllowed(_))
        ));

        let png_img_json = r#"{
            "asset":{"version":"2.0"},
            "images":[{"uri":"data:image/png;base64,iVBORw0KGgo="}]
        }"#;
        let png_glb = build_synthetic_glb(png_img_json, &[]);
        assert!(validate_and_inspect_glb(&png_glb, 4096).is_ok());
    }
}
