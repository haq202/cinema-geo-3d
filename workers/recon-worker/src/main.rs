#![forbid(unsafe_code)]

mod config;
mod processor;

use std::time::Duration;

use redis::aio::MultiplexedConnection;
use shared_models::ReconJobPayload;
use tracing_subscriber::EnvFilter;

use crate::config::WorkerConfig;
use crate::processor::WorkerProcessor;

const MAX_BACKOFF_SECS: u64 = 30;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let config = WorkerConfig::from_env()?;

    tracing_subscriber::fmt()
        .json()
        .with_env_filter(
            EnvFilter::try_new(&config.rust_log).unwrap_or_else(|_| EnvFilter::new("info")),
        )
        .init();

    let redis_url = config.redis_url.clone();
    let queue_key = config.worker_queue_key.clone();
    let poll_timeout = config.worker_poll_timeout_secs;
    let processor = WorkerProcessor::from_config(config).await?;

    tracing::info!(%queue_key, poll_timeout, "recon-worker started");

    let redis_client = redis::Client::open(redis_url.as_str())
        .map_err(|err| format!("invalid redis config: {:?}", err.kind()))?;
    let redis_conn_cfg = redis::AsyncConnectionConfig::new()
        .set_connection_timeout(Duration::from_secs(5))
        .set_response_timeout(Duration::from_secs(poll_timeout.saturating_add(5)));

    let mut conn: Option<MultiplexedConnection> = None;
    let mut backoff_secs: u64 = 1;
    let shutdown = shutdown_signal();
    tokio::pin!(shutdown);

    loop {
        if conn.is_none() {
            let connect_res = tokio::select! {
                () = &mut shutdown => {
                    tracing::info!("shutdown signal received during redis connect");
                    break;
                }
                res = redis_client.get_multiplexed_async_connection_with_config(&redis_conn_cfg) => res
            };

            match connect_res {
                Ok(c) => {
                    conn = Some(c);
                }
                Err(err) => {
                    tracing::error!(error = %err, backoff_secs, "redis connect failed; retrying");
                    tokio::select! {
                        () = &mut shutdown => break,
                        () = tokio::time::sleep(Duration::from_secs(backoff_secs)) => {}
                    }
                    backoff_secs = (backoff_secs * 2).min(MAX_BACKOFF_SECS);
                    continue;
                }
            }
        }

        let Some(active_conn) = conn.as_mut() else {
            continue;
        };

        let mut brpop_cmd = redis::cmd("BRPOP");
        brpop_cmd.arg(&queue_key).arg(poll_timeout);

        let brpop_deadline = Duration::from_secs(poll_timeout.saturating_add(5));
        let pop_res: Result<Option<(String, String)>, redis::RedisError> = tokio::select! {
            () = &mut shutdown => {
                tracing::info!("shutdown signal received; stopping poll loop");
                break;
            }
            timed = tokio::time::timeout(brpop_deadline, brpop_cmd.query_async(active_conn)) => {
                match timed {
                    Ok(res) => res,
                    Err(_) => Err(redis::RedisError::from((
                        redis::ErrorKind::IoError,
                        "redis BRPOP timed out",
                    ))),
                }
            }
        };

        match pop_res {
            Ok(Some((_key, raw_payload))) => {
                backoff_secs = 1;
                match serde_json::from_str::<ReconJobPayload>(&raw_payload) {
                    Ok(payload) => {
                        if let Err(err) = processor.process_job(&payload).await {
                            tracing::error!(
                                job_id = %payload.job_id,
                                error = %err,
                                "failed processing reconstruction job"
                            );
                        }
                    }
                    Err(err) => {
                        tracing::error!(error = %err, "discarding malformed job payload");
                    }
                }
            }
            Ok(None) => {
                backoff_secs = 1;
            }
            Err(err) => {
                tracing::error!(error = %err, "redis BRPOP failed; reconnecting");
                conn = None;
                tokio::select! {
                    () = &mut shutdown => break,
                    () = tokio::time::sleep(Duration::from_secs(backoff_secs)) => {}
                }
                backoff_secs = (backoff_secs * 2).min(MAX_BACKOFF_SECS);
            }
        }
    }

    tracing::info!("recon-worker shut down cleanly");
    Ok(())
}

async fn shutdown_signal() {
    let ctrl_c = async {
        if let Err(err) = tokio::signal::ctrl_c().await {
            tracing::error!(error = %err, "failed to install Ctrl+C handler");
        }
    };

    #[cfg(unix)]
    let terminate = async {
        match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(mut sigterm) => {
                sigterm.recv().await;
            }
            Err(err) => {
                tracing::error!(error = %err, "failed to install SIGTERM handler");
            }
        }
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        () = ctrl_c => {},
        () = terminate => {},
    }
}
