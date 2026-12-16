use crate::{
    error::{Result, ShioriError},
    services::source_downloads::{DownloadJob, SourceDownloads, StartSourceDownloadRequest},
    sources::{serial::SerialManifest, Source},
};
use std::sync::Arc;
use tauri::State;

async fn source(state: &crate::AppState, id: &str) -> Result<Arc<dyn Source>> {
    let registry = state.plugin_registry.read().await;
    if !registry.is_enabled(id) {
        return Err(crate::sources::SourceError::SourceDisabled.into());
    }
    registry
        .get(id)
        .ok_or_else(|| ShioriError::Validation(format!("Unknown source: {id}")))
}

#[tauri::command]
pub async fn get_serial_manifest(
    state: State<'_, crate::AppState>,
    source_id: String,
    content_id: String,
) -> Result<SerialManifest> {
    source(&state, &source_id)
        .await?
        .get_serial_manifest(&content_id)
        .await
}

#[tauri::command]
pub async fn start_source_download(
    app: tauri::AppHandle,
    state: State<'_, crate::AppState>,
    downloads: State<'_, Arc<SourceDownloads>>,
    request: StartSourceDownloadRequest,
) -> Result<DownloadJob> {
    let StartSourceDownloadRequest::SerialEpub {
        source_id,
        content_id,
    } = request;
    let adapter = source(&state, &source_id).await?;
    let job = downloads.start(source_id, content_id).await?;
    if job.status != crate::services::source_downloads::DownloadStatus::Queued {
        return Ok(job);
    }
    match downloads.launch(job.job_id.clone(), adapter, app).await {
        Ok(launched) => Ok(launched),
        Err(ShioriError::Validation(ref msg)) if msg == "Download is already running" => Ok(job),
        Err(e) => Err(e),
    }
}

#[tauri::command]
pub async fn list_source_downloads(
    downloads: State<'_, Arc<SourceDownloads>>,
) -> Result<Vec<DownloadJob>> {
    Ok(downloads.list().await)
}

#[tauri::command]
pub async fn pause_source_download(
    app: tauri::AppHandle,
    downloads: State<'_, Arc<SourceDownloads>>,
    job_id: String,
) -> Result<DownloadJob> {
    downloads.stop(&job_id, false, &app).await
}

#[tauri::command]
pub async fn cancel_source_download(
    app: tauri::AppHandle,
    downloads: State<'_, Arc<SourceDownloads>>,
    job_id: String,
) -> Result<DownloadJob> {
    downloads.stop(&job_id, true, &app).await
}

#[tauri::command]
pub async fn resume_source_download(
    app: tauri::AppHandle,
    state: State<'_, crate::AppState>,
    downloads: State<'_, Arc<SourceDownloads>>,
    job_id: String,
) -> Result<DownloadJob> {
    let job = downloads
        .list()
        .await
        .into_iter()
        .find(|j| j.job_id == job_id)
        .ok_or_else(|| ShioriError::Validation("Unknown download job".into()))?;
    let adapter = source(&state, &job.source_id).await?;
    downloads.launch(job_id, adapter, app).await
}
