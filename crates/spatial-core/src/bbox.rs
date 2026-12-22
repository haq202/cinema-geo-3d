use crate::{BoundingBox, SpatialError};

/// Validates that all bounding box coordinates are finite and `min[i] <= max[i]`.
pub fn validate_bbox(bbox: &BoundingBox) -> Result<(), SpatialError> {
    for i in 0..3 {
        if !bbox.min[i].is_finite() || !bbox.max[i].is_finite() {
            return Err(SpatialError::InvalidBoundingBox(
                "coordinates must be finite",
            ));
        }
        if bbox.min[i] > bbox.max[i] {
            return Err(SpatialError::InvalidBoundingBox(
                "min coordinate exceeds max coordinate",
            ));
        }
    }
    Ok(())
}

/// Builds a bounding box enclosing a non-empty slice of finite 3D points.
pub fn from_points(points: &[[f64; 3]]) -> Result<BoundingBox, SpatialError> {
    if points.is_empty() {
        return Err(SpatialError::EmptyPointSet);
    }

    let mut min = [f64::INFINITY; 3];
    let mut max = [f64::NEG_INFINITY; 3];
    for pt in points {
        for i in 0..3 {
            if !pt[i].is_finite() {
                return Err(SpatialError::InvalidBoundingBox(
                    "point contains NaN or Inf",
                ));
            }
            if pt[i] < min[i] {
                min[i] = pt[i];
            }
            if pt[i] > max[i] {
                max[i] = pt[i];
            }
        }
    }
    Ok(BoundingBox { min, max })
}

/// Returns the union of two validated bounding boxes.
pub fn union(a: &BoundingBox, b: &BoundingBox) -> Result<BoundingBox, SpatialError> {
    validate_bbox(a)?;
    validate_bbox(b)?;
    Ok(BoundingBox {
        min: [
            a.min[0].min(b.min[0]),
            a.min[1].min(b.min[1]),
            a.min[2].min(b.min[2]),
        ],
        max: [
            a.max[0].max(b.max[0]),
            a.max[1].max(b.max[1]),
            a.max[2].max(b.max[2]),
        ],
    })
}

/// Returns the center `[x, y, z]` of a validated bounding box.
pub fn center(bbox: &BoundingBox) -> Result<[f64; 3], SpatialError> {
    validate_bbox(bbox)?;
    Ok([
        0.5 * bbox.min[0] + 0.5 * bbox.max[0],
        0.5 * bbox.min[1] + 0.5 * bbox.max[1],
        0.5 * bbox.min[2] + 0.5 * bbox.max[2],
    ])
}

/// Returns `[dx, dy, dz]` extents of a validated bounding box.
pub fn extents(bbox: &BoundingBox) -> Result<[f64; 3], SpatialError> {
    validate_bbox(bbox)?;
    Ok([
        bbox.max[0] - bbox.min[0],
        bbox.max[1] - bbox.min[1],
        bbox.max[2] - bbox.min[2],
    ])
}

/// Returns the Euclidean diagonal length of a validated bounding box.
pub fn diagonal(bbox: &BoundingBox) -> Result<f64, SpatialError> {
    let ext = extents(bbox)?;
    Ok(ext[0].hypot(ext[1]).hypot(ext[2]))
}

/// Returns the volume of a validated bounding box.
pub fn volume(bbox: &BoundingBox) -> Result<f64, SpatialError> {
    let ext = extents(bbox)?;
    Ok(ext[0] * ext[1] * ext[2])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bbox_operations_work_on_valid_inputs() {
        let a = from_points(&[[-1.0, 0.0, 2.0], [3.0, 4.0, 6.0]]).unwrap();
        let b = from_points(&[[0.0, -2.0, 1.0], [1.0, 2.0, 8.0]]).unwrap();
        let merged = union(&a, &b).unwrap();

        assert_eq!(merged.min, [-1.0, -2.0, 1.0]);
        assert_eq!(merged.max, [3.0, 4.0, 8.0]);
        assert_eq!(center(&merged).unwrap(), [1.0, 1.0, 4.5]);
        assert_eq!(extents(&merged).unwrap(), [4.0, 6.0, 7.0]);
        assert!((diagonal(&merged).unwrap() - 101.0_f64.sqrt()).abs() < 1e-12);
        assert_eq!(volume(&merged).unwrap(), 168.0);
    }

    #[test]
    fn bbox_rejects_empty_inverted_and_non_finite() {
        assert_eq!(from_points(&[]), Err(SpatialError::EmptyPointSet));
        assert!(from_points(&[[0.0, f64::NAN, 1.0]]).is_err());

        let inverted = BoundingBox {
            min: [2.0, 0.0, 0.0],
            max: [1.0, 1.0, 1.0],
        };
        assert!(validate_bbox(&inverted).is_err());
        assert!(center(&inverted).is_err());

        let infinite = BoundingBox {
            min: [0.0, 0.0, 0.0],
            max: [f64::INFINITY, 1.0, 1.0],
        };
        assert!(validate_bbox(&infinite).is_err());
    }
}
