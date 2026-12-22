use std::sync::Arc;
use std::time::Duration;

use sqlx::postgres::PgPoolOptions;
use sqlx::PgPool;

use crate::config::AppConfig;
use crate::error::AppError;
use crate::services::{QueueService, StorageService};

#[derive(Clone)]
pub struct AppState {
    pub db: PgPool,
    pub storage: Arc<StorageService>,
    pub queue: Arc<QueueService>,
    pub config: Arc<AppConfig>,
}

impl AppState {
    /// Initializes bounded PostgreSQL pool, MinIO S3 client, and Redis queue connection.
    pub async fn from_config(config: AppConfig) -> Result<Self, AppError> {
        let db = PgPoolOptions::new()
            .max_connections(20)
            .acquire_timeout(Duration::from_secs(5))
            .connect(&config.database_url)
            .await
            .map_err(|err| {
                AppError::ServiceUnavailable(format!("postgres connect failed: {err}"))
            })?;

        let storage = Arc::new(StorageService::from_config(&config));
        let queue = Arc::new(QueueService::connect(&config.redis_url).await?);

        Ok(Self {
            db,
            storage,
            queue,
            config: Arc::new(config),
        })
    }

    /// Applies embedded SQLx PostgreSQL migrations on startup.
    pub async fn run_migrations(&self) -> Result<(), AppError> {
        sqlx::migrate!("./src/db/migrations")
            .run(&self.db)
            .await
            .map_err(|err| AppError::Internal(format!("database migration failed: {err}")))
    }

    /// Executes a lightweight runtime query verifying PostgreSQL connectivity with a 5s timeout.
    pub async fn ping_db(&self) -> Result<(), AppError> {
        let query = sqlx::query("SELECT 1").execute(&self.db);
        tokio::time::timeout(Duration::from_secs(5), query)
            .await
            .map_err(|_| AppError::ServiceUnavailable("postgres ping timed out".to_string()))?
            .map_err(|err| AppError::ServiceUnavailable(format!("postgres ping failed: {err}")))?;
        Ok(())
    }
}
