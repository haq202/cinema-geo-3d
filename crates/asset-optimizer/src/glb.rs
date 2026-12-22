use crate::metadata::GltfDocument;
use crate::AssetError;

pub const GLB_MAGIC: &[u8; 4] = b"glTF";
pub const GLB_VERSION_2: u32 = 2;
pub const GLB_HEADER_LEN: usize = 12;
pub const CHUNK_HEADER_LEN: usize = 8;
pub const CHUNK_TYPE_JSON: u32 = 0x4E4F_534A;
pub const CHUNK_TYPE_BIN: u32 = 0x004E_4942;
/// 16 MiB cap on the JSON chunk to prevent JSON-bomb memory exhaustion.
pub const MAX_JSON_CHUNK_BYTES: usize = 16 * 1024 * 1024;

#[derive(Debug, Clone, Copy)]
pub struct ParsedGlb<'a> {
    pub version: u32,
    pub byte_size: u64,
    pub json_bytes: &'a [u8],
    pub bin_bytes: Option<&'a [u8]>,
}

/// Parses and validates a GLB v2 binary container using checked bounds arithmetic.
pub fn parse_glb(bytes: &[u8], max_bytes: usize) -> Result<ParsedGlb<'_>, AssetError> {
    if bytes.is_empty() {
        return Err(AssetError::EmptyPayload);
    }
    if max_bytes == 0 || bytes.len() > max_bytes {
        return Err(AssetError::PayloadTooLarge {
            size: bytes.len(),
            max_bytes,
        });
    }
    if bytes.len() < GLB_HEADER_LEN {
        return Err(AssetError::InvalidHeader(
            "payload shorter than 12-byte GLB header",
        ));
    }
    if &bytes[0..4] != GLB_MAGIC {
        return Err(AssetError::InvalidHeader("invalid glTF magic bytes"));
    }

    let version = read_u32_le(bytes, 4)?;
    if version != GLB_VERSION_2 {
        return Err(AssetError::UnsupportedVersion(version));
    }

    let declared_len = read_u32_le(bytes, 8)? as usize;
    if declared_len != bytes.len() {
        return Err(AssetError::InvalidHeader(
            "declared GLB length does not match payload size",
        ));
    }

    // First chunk must be JSON
    let json_chunk_len = read_u32_le(bytes, GLB_HEADER_LEN)? as usize;
    let json_chunk_type = read_u32_le(bytes, GLB_HEADER_LEN + 4)?;
    if json_chunk_type != CHUNK_TYPE_JSON {
        return Err(AssetError::InvalidChunk("first GLB chunk must be JSON"));
    }
    if json_chunk_len == 0 || !json_chunk_len.is_multiple_of(4) {
        return Err(AssetError::InvalidChunk(
            "JSON chunk length must be non-zero and 4-byte aligned",
        ));
    }
    if json_chunk_len > MAX_JSON_CHUNK_BYTES {
        return Err(AssetError::JsonChunkTooLarge {
            size: json_chunk_len,
            max_bytes: MAX_JSON_CHUNK_BYTES,
        });
    }

    let json_start = GLB_HEADER_LEN
        .checked_add(CHUNK_HEADER_LEN)
        .ok_or(AssetError::InvalidChunk("offset overflow"))?;
    let json_end = json_start
        .checked_add(json_chunk_len)
        .ok_or(AssetError::InvalidChunk("JSON chunk length overflow"))?;
    if json_end > declared_len {
        return Err(AssetError::InvalidChunk(
            "JSON chunk extends past end of GLB payload",
        ));
    }
    let json_bytes = &bytes[json_start..json_end];

    let mut bin_bytes = None;
    if json_end < declared_len {
        let header_end = json_end
            .checked_add(CHUNK_HEADER_LEN)
            .ok_or(AssetError::InvalidChunk("chunk header offset overflow"))?;
        if header_end > declared_len {
            return Err(AssetError::InvalidChunk("truncated BIN chunk header"));
        }

        let chunk_len = read_u32_le(bytes, json_end)? as usize;
        let chunk_type = read_u32_le(bytes, json_end + 4)?;
        if chunk_type != CHUNK_TYPE_BIN {
            return Err(AssetError::InvalidChunk(
                "second GLB chunk must be BIN; unknown chunks are rejected",
            ));
        }
        if !chunk_len.is_multiple_of(4) {
            return Err(AssetError::InvalidChunk(
                "BIN chunk length must be 4-byte aligned",
            ));
        }

        let chunk_end = header_end
            .checked_add(chunk_len)
            .ok_or(AssetError::InvalidChunk("BIN chunk length overflow"))?;
        if chunk_end != declared_len {
            return Err(AssetError::InvalidChunk(
                "BIN chunk must end exactly at GLB total length",
            ));
        }
        bin_bytes = Some(&bytes[header_end..chunk_end]);
    }

    Ok(ParsedGlb {
        version,
        byte_size: bytes.len() as u64,
        json_bytes,
        bin_bytes,
    })
}

/// Rejects external, path-traversal, or active-content URIs in glTF buffers and images.
pub fn validate_embedded_uris(doc: &GltfDocument) -> Result<(), AssetError> {
    for buffer in &doc.buffers {
        if let Some(uri) = buffer.uri.as_deref() {
            if !uri.starts_with("data:application/octet-stream;base64,")
                && !uri.starts_with("data:application/gltf-buffer;base64,")
            {
                return Err(AssetError::ExternalUriNotAllowed(
                    "buffer URI must be omitted or an inline base64 glTF buffer data URI",
                ));
            }
        }
    }
    for image in &doc.images {
        if let Some(uri) = image.uri.as_deref() {
            if !uri.starts_with("data:image/png;base64,")
                && !uri.starts_with("data:image/jpeg;base64,")
                && !uri.starts_with("data:image/webp;base64,")
                && !uri.starts_with("data:image/ktx2;base64,")
            {
                return Err(AssetError::ExternalUriNotAllowed(
                    "image URI must be an inline base64 png/jpeg/webp/ktx2 data URI",
                ));
            }
        }
    }
    Ok(())
}

fn read_u32_le(bytes: &[u8], offset: usize) -> Result<u32, AssetError> {
    let end = offset
        .checked_add(4)
        .ok_or(AssetError::InvalidHeader("offset overflow"))?;
    let slice = bytes
        .get(offset..end)
        .ok_or(AssetError::InvalidHeader("unexpected end of GLB data"))?;
    Ok(u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]))
}
