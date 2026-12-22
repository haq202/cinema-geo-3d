use crate::{CameraKeyframe, SpatialError};

/// Maximum allowed deviation from unit quaternion norm `1.0`.
pub const QUATERNION_NORM_TOLERANCE: f64 = 1e-3;
pub const MIN_FOV_DEG: f32 = 1.0;
pub const MAX_FOV_DEG: f32 = 179.0;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SampledCamera {
    pub position: [f64; 3],
    pub quaternion: [f64; 4],
    pub fov: Option<f32>,
}

/// Validates a non-empty sequence of camera keyframes for spline playback.
pub fn validate_keyframes(keyframes: &[CameraKeyframe]) -> Result<(), SpatialError> {
    if keyframes.is_empty() {
        return Err(SpatialError::InvalidSpline(
            "keyframe sequence must not be empty",
        ));
    }

    let mut prev_ts: Option<f64> = None;
    for kf in keyframes {
        if !kf.position.iter().all(|v| v.is_finite()) {
            return Err(SpatialError::InvalidSpline(
                "keyframe position must be finite",
            ));
        }
        if !kf.quaternion.iter().all(|v| v.is_finite()) {
            return Err(SpatialError::InvalidSpline(
                "keyframe quaternion must be finite",
            ));
        }
        let norm_sq: f64 = kf.quaternion.iter().map(|v| v * v).sum();
        let norm = norm_sq.sqrt();
        if norm == 0.0 || (norm - 1.0).abs() > QUATERNION_NORM_TOLERANCE {
            return Err(SpatialError::InvalidSpline(
                "keyframe quaternion must be non-zero unit length",
            ));
        }
        if !kf.timestamp_sec.is_finite() || kf.timestamp_sec < 0.0 {
            return Err(SpatialError::InvalidSpline(
                "keyframe timestamp_sec must be finite and >= 0",
            ));
        }
        if let Some(prev) = prev_ts {
            if kf.timestamp_sec <= prev {
                return Err(SpatialError::InvalidSpline(
                    "keyframe timestamps must be strictly increasing",
                ));
            }
        }
        prev_ts = Some(kf.timestamp_sec);

        if let Some(fov) = kf.fov {
            if !fov.is_finite() || !(MIN_FOV_DEG..=MAX_FOV_DEG).contains(&fov) {
                return Err(SpatialError::InvalidSpline(
                    "keyframe fov must be finite and within [1, 179] degrees",
                ));
            }
        }
    }

    Ok(())
}

/// Samples position (Catmull-Rom) and orientation (shortest-arc slerp) at `time_sec`.
pub fn sample_spline(
    keyframes: &[CameraKeyframe],
    time_sec: f64,
) -> Result<SampledCamera, SpatialError> {
    validate_keyframes(keyframes)?;
    if !time_sec.is_finite() {
        return Err(SpatialError::InvalidSpline("sample time must be finite"));
    }

    if keyframes.len() == 1 || time_sec <= keyframes[0].timestamp_sec {
        let first = keyframes[0];
        return Ok(SampledCamera {
            position: first.position,
            quaternion: normalize_quat(first.quaternion),
            fov: first.fov,
        });
    }

    let last_idx = keyframes.len() - 1;
    if time_sec >= keyframes[last_idx].timestamp_sec {
        let last = keyframes[last_idx];
        return Ok(SampledCamera {
            position: last.position,
            quaternion: normalize_quat(last.quaternion),
            fov: last.fov,
        });
    }

    let idx = keyframes
        .windows(2)
        .position(|w| time_sec >= w[0].timestamp_sec && time_sec <= w[1].timestamp_sec)
        .unwrap_or(last_idx - 1);

    let k0 = &keyframes[idx.saturating_sub(1)];
    let k1 = &keyframes[idx];
    let k2 = &keyframes[idx + 1];
    let k3 = &keyframes[(idx + 2).min(last_idx)];

    let span = k2.timestamp_sec - k1.timestamp_sec;
    let u = ((time_sec - k1.timestamp_sec) / span).clamp(0.0, 1.0);

    let position = catmull_rom(k0.position, k1.position, k2.position, k3.position, u);
    if !position.iter().all(|v| v.is_finite()) {
        return Err(SpatialError::InvalidSpline(
            "interpolated position overflowed",
        ));
    }
    let quaternion = slerp_quat(k1.quaternion, k2.quaternion, u);
    let fov = match (k1.fov, k2.fov) {
        (Some(a), Some(b)) => Some(a + (b - a) * (u as f32)),
        (Some(a), None) => Some(a),
        (None, Some(b)) => Some(b),
        (None, None) => None,
    };

    Ok(SampledCamera {
        position,
        quaternion,
        fov,
    })
}

fn catmull_rom(p0: [f64; 3], p1: [f64; 3], p2: [f64; 3], p3: [f64; 3], t: f64) -> [f64; 3] {
    let t2 = t * t;
    let t3 = t2 * t;
    let mut out = [0.0; 3];
    for i in 0..3 {
        out[i] = 0.5
            * ((2.0 * p1[i])
                + (-p0[i] + p2[i]) * t
                + (2.0 * p0[i] - 5.0 * p1[i] + 4.0 * p2[i] - p3[i]) * t2
                + (-p0[i] + 3.0 * p1[i] - 3.0 * p2[i] + p3[i]) * t3);
    }
    out
}

fn normalize_quat(q: [f64; 4]) -> [f64; 4] {
    let norm = (q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]).sqrt();
    if norm == 0.0 {
        return [0.0, 0.0, 0.0, 1.0];
    }
    [q[0] / norm, q[1] / norm, q[2] / norm, q[3] / norm]
}

fn slerp_quat(a: [f64; 4], b: [f64; 4], t: f64) -> [f64; 4] {
    let q1 = normalize_quat(a);
    let mut q2 = normalize_quat(b);

    let mut dot = q1[0] * q2[0] + q1[1] * q2[1] + q1[2] * q2[2] + q1[3] * q2[3];
    if dot < 0.0 {
        dot = -dot;
        q2 = [-q2[0], -q2[1], -q2[2], -q2[3]];
    }

    if dot > 0.9995 {
        return normalize_quat([
            q1[0] + t * (q2[0] - q1[0]),
            q1[1] + t * (q2[1] - q1[1]),
            q1[2] + t * (q2[2] - q1[2]),
            q1[3] + t * (q2[3] - q1[3]),
        ]);
    }

    let theta_0 = dot.clamp(-1.0, 1.0).acos();
    let theta = theta_0 * t;
    let sin_theta_0 = theta_0.sin();
    let s1 = (theta_0 - theta).sin() / sin_theta_0;
    let s2 = theta.sin() / sin_theta_0;

    normalize_quat([
        s1 * q1[0] + s2 * q2[0],
        s1 * q1[1] + s2 * q2[1],
        s1 * q1[2] + s2 * q2[2],
        s1 * q1[3] + s2 * q2[3],
    ])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn kf(ts: f64, pos: [f64; 3], quat: [f64; 4], fov: Option<f32>) -> CameraKeyframe {
        CameraKeyframe {
            position: pos,
            quaternion: quat,
            timestamp_sec: ts,
            fov,
        }
    }

    #[test]
    fn spline_samples_positions_and_slerp_quaternions() {
        let half_90_y = std::f64::consts::FRAC_PI_4;
        let q_90_y = [0.0, half_90_y.sin(), 0.0, half_90_y.cos()];
        let frames = vec![
            kf(0.0, [0.0, 0.0, 0.0], [0.0, 0.0, 0.0, 1.0], Some(50.0)),
            kf(2.0, [2.0, 4.0, 0.0], q_90_y, Some(70.0)),
            kf(4.0, [4.0, 0.0, 0.0], q_90_y, Some(70.0)),
        ];

        let mid = sample_spline(&frames, 1.0).unwrap();
        assert!((mid.fov.unwrap() - 60.0).abs() < 1e-4);
        let q_norm: f64 = mid.quaternion.iter().map(|v| v * v).sum::<f64>().sqrt();
        assert!((q_norm - 1.0).abs() < 1e-9);
        assert!(mid.position[0] > 0.0 && mid.position[0] < 2.0);
        // Antipodal quaternion shortest-arc slerp test (q and -q represent same orientation)
        let antipodal_frames = vec![
            kf(0.0, [0.0; 3], [0.0, 0.0, 0.0, 1.0], None),
            kf(
                2.0,
                [1.0, 0.0, 0.0],
                [0.0, -half_90_y.sin(), 0.0, -half_90_y.cos()],
                None,
            ),
        ];
        let anti_mid = sample_spline(&antipodal_frames, 1.0).unwrap();
        let expected_angle = std::f64::consts::FRAC_PI_8;
        assert!((anti_mid.quaternion[1].abs() - expected_angle.sin()).abs() < 1e-6);
        assert!((anti_mid.quaternion[3].abs() - expected_angle.cos()).abs() < 1e-6);
    }

    #[test]
    fn spline_rejects_invalid_quaternions_timestamps_and_fov() {
        assert!(validate_keyframes(&[]).is_err());

        // Zero quaternion
        assert!(validate_keyframes(&[kf(0.0, [0.0; 3], [0.0; 4], None)]).is_err());
        // Non-unit quaternion
        assert!(validate_keyframes(&[kf(0.0, [0.0; 3], [0.0, 0.0, 0.0, 2.0], None)]).is_err());
        // Negative timestamp
        assert!(validate_keyframes(&[kf(-1.0, [0.0; 3], [0.0, 0.0, 0.0, 1.0], None)]).is_err());
        // Duplicate timestamps
        assert!(validate_keyframes(&[
            kf(1.0, [0.0; 3], [0.0, 0.0, 0.0, 1.0], None),
            kf(1.0, [1.0, 0.0, 0.0], [0.0, 0.0, 0.0, 1.0], None),
        ])
        .is_err());
        // Unsorted / decreasing timestamps
        assert!(validate_keyframes(&[
            kf(2.0, [0.0; 3], [0.0, 0.0, 0.0, 1.0], None),
            kf(1.0, [1.0, 0.0, 0.0], [0.0, 0.0, 0.0, 1.0], None),
        ])
        .is_err());
        // Invalid FOV
        assert!(
            validate_keyframes(&[kf(0.0, [0.0; 3], [0.0, 0.0, 0.0, 1.0], Some(180.0))]).is_err()
        );
        // NaN / Inf inputs
        assert!(
            validate_keyframes(&[kf(0.0, [f64::NAN, 0.0, 0.0], [0.0, 0.0, 0.0, 1.0], None)])
                .is_err()
        );
        assert!(
            validate_keyframes(&[kf(0.0, [0.0; 3], [0.0, 0.0, f64::INFINITY, 1.0], None)]).is_err()
        );
        assert!(validate_keyframes(&[kf(f64::NAN, [0.0; 3], [0.0, 0.0, 0.0, 1.0], None)]).is_err());
        assert!(
            validate_keyframes(&[kf(0.0, [0.0; 3], [0.0, 0.0, 0.0, 1.0], Some(f32::NAN))]).is_err()
        );
        assert!(sample_spline(&[kf(0.0, [0.0; 3], [0.0, 0.0, 0.0, 1.0], None)], f64::NAN).is_err());
    }
}
