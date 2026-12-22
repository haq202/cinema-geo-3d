#![forbid(unsafe_code)]

pub mod bbox;
pub mod spline;

pub use shared_models::{BoundingBox, CameraKeyframe, GeoPoint};
use thiserror::Error;

#[derive(Debug, Error, Clone, PartialEq, Eq)]
pub enum SpatialError {
    #[error("invalid bounding box: {0}")]
    InvalidBoundingBox(&'static str),
    #[error("empty point set")]
    EmptyPointSet,
    #[error("invalid camera spline: {0}")]
    InvalidSpline(&'static str),
    #[error("invalid geo point: {0}")]
    InvalidGeoPoint(&'static str),
    #[error("invalid search radius: {0}")]
    InvalidRadius(&'static str),
}

pub mod geo {
    use super::{GeoPoint, SpatialError};

    /// Mean WGS84 spherical Earth radius in meters.
    pub const EARTH_RADIUS_METERS: f64 = 6_371_008.8;
    /// Maximum supported PostGIS search radius (half Earth circumference in meters).
    pub const MAX_SEARCH_RADIUS_METERS: f64 = 20_037_508.34;

    /// Validates WGS84 latitude `[-90, 90]` and longitude `[-180, 180]` with finite values.
    pub fn validate_geo_point(point: &GeoPoint) -> Result<(), SpatialError> {
        if !point.lat.is_finite() || !point.lon.is_finite() {
            return Err(SpatialError::InvalidGeoPoint(
                "coordinates must be finite numbers",
            ));
        }
        if !(-90.0..=90.0).contains(&point.lat) {
            return Err(SpatialError::InvalidGeoPoint(
                "latitude must be within [-90, 90]",
            ));
        }
        if !(-180.0..=180.0).contains(&point.lon) {
            return Err(SpatialError::InvalidGeoPoint(
                "longitude must be within [-180, 180]",
            ));
        }
        Ok(())
    }

    /// Validates a positive finite search radius in meters bounded to Earth scale.
    pub fn validate_radius_meters(radius_m: f64) -> Result<f64, SpatialError> {
        if !radius_m.is_finite() || radius_m <= 0.0 {
            return Err(SpatialError::InvalidRadius(
                "radius must be a positive finite number",
            ));
        }
        if radius_m > MAX_SEARCH_RADIUS_METERS {
            return Err(SpatialError::InvalidRadius(
                "radius exceeds maximum Earth-scale bound",
            ));
        }
        Ok(radius_m)
    }

    /// Computes great-circle Haversine distance in meters between two validated WGS84 points.
    pub fn haversine_distance_meters(a: &GeoPoint, b: &GeoPoint) -> Result<f64, SpatialError> {
        validate_geo_point(a)?;
        validate_geo_point(b)?;

        let lat1 = a.lat.to_radians();
        let lat2 = b.lat.to_radians();
        let d_lat = (b.lat - a.lat).to_radians();
        let d_lon = (b.lon - a.lon).to_radians();

        let sin_d_lat = (d_lat * 0.5).sin();
        let sin_d_lon = (d_lon * 0.5).sin();
        let h = sin_d_lat * sin_d_lat + lat1.cos() * lat2.cos() * sin_d_lon * sin_d_lon;
        let clamped_h = h.clamp(0.0, 1.0);
        let c = 2.0 * clamped_h.sqrt().atan2((1.0 - clamped_h).sqrt());
        Ok(EARTH_RADIUS_METERS * c)
    }
}

#[cfg(test)]
mod tests {
    use super::geo::*;
    use super::*;

    #[test]
    fn geo_validation_rejects_nan_inf_and_out_of_bounds() {
        assert!(validate_geo_point(&GeoPoint {
            lat: 35.6595,
            lon: 139.7004
        })
        .is_ok());
        assert!(validate_geo_point(&GeoPoint {
            lat: -90.0,
            lon: 180.0
        })
        .is_ok());

        assert!(validate_geo_point(&GeoPoint {
            lat: 90.0001,
            lon: 0.0
        })
        .is_err());
        assert!(validate_geo_point(&GeoPoint {
            lat: 0.0,
            lon: -180.1
        })
        .is_err());
        assert!(validate_geo_point(&GeoPoint {
            lat: f64::NAN,
            lon: 0.0
        })
        .is_err());
        assert!(validate_geo_point(&GeoPoint {
            lat: 0.0,
            lon: f64::INFINITY
        })
        .is_err());

        assert!(validate_radius_meters(500.0).is_ok());
        assert!(validate_radius_meters(0.0).is_err());
        assert!(validate_radius_meters(-10.0).is_err());
        assert!(validate_radius_meters(f64::NAN).is_err());
        assert!(validate_radius_meters(f64::INFINITY).is_err());
        assert!(validate_radius_meters(MAX_SEARCH_RADIUS_METERS + 1.0).is_err());
    }

    #[test]
    fn haversine_handles_antimeridian_and_poles() {
        let west = GeoPoint {
            lat: 0.0,
            lon: 179.5,
        };
        let east = GeoPoint {
            lat: 0.0,
            lon: -179.5,
        };
        let dist_antimeridian = haversine_distance_meters(&west, &east).unwrap();
        // 1 degree at equator ~ 111.195 km
        assert!((dist_antimeridian - 111_195.0).abs() < 200.0);

        let north_pole = GeoPoint {
            lat: 90.0,
            lon: 0.0,
        };
        let south_pole = GeoPoint {
            lat: -90.0,
            lon: 123.0,
        };
        let pole_to_pole = haversine_distance_meters(&north_pole, &south_pole).unwrap();
        assert!((pole_to_pole - std::f64::consts::PI * EARTH_RADIUS_METERS).abs() < 1.0);
    }
}
