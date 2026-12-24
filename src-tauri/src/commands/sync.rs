use crate::services::sync_service::{
    apply_incoming_sync_data, extract_local_sync_data, PeerSyncPayload, PeerSyncResponse,
    SyncService,
};
use crate::AppState;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tauri::State;
use tokio::sync::Mutex;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncResultSummary {
    pub sent_books: usize,
    pub sent_sessions: usize,
    pub received_books: usize,
    pub received_sessions: usize,
    pub message: String,
    pub host_device_name: String,
    pub timestamp: String,
}

#[tauri::command]
pub async fn start_sync_server(
    sync_service: State<'_, Arc<Mutex<SyncService>>>,
) -> Result<(), String> {
    let mut service = sync_service.lock().await;
    service.start_server().await.map_err(|e| e.to_string())?;
    service.remember_server(true).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn stop_sync_server(
    sync_service: State<'_, Arc<Mutex<SyncService>>>,
) -> Result<(), String> {
    let mut service = sync_service.lock().await;
    service.stop_server().await.map_err(|e| e.to_string())?;
    service.remember_server(false).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_sync_server_status(
    sync_service: State<'_, Arc<Mutex<SyncService>>>,
) -> Result<bool, String> {
    let service = sync_service.lock().await;
    Ok(service.is_running())
}

#[tauri::command]
pub async fn get_sync_pairing_token(
    sync_service: State<'_, Arc<Mutex<SyncService>>>,
) -> Result<String, String> {
    let service = sync_service.lock().await;
    service.get_pairing_token().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn rotate_sync_pairing_token(
    sync_service: State<'_, Arc<Mutex<SyncService>>>,
) -> Result<String, String> {
    let service = sync_service.lock().await;
    service.rotate_pairing_token().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn sync_with_companion(
    state: State<'_, AppState>,
    ip: String,
    port: u16,
    token: String,
    since: Option<String>,
) -> Result<SyncResultSummary, String> {
    if token.trim().is_empty() {
        return Err("Pairing token cannot be empty".to_string());
    }

    let ip = ip
        .trim()
        .parse::<std::net::Ipv4Addr>()
        .map_err(|_| "Enter the IPv4 address shown on your desktop.".to_string())?;
    if port == 0
        || ip.is_loopback()
        || ip.is_unspecified()
        || ip.is_multicast()
        || ip.is_broadcast()
    {
        return Err("Invalid companion address or port.".to_string());
    }
    let ip = ip.to_string();

    // 1. Extract local sync payload to send to peer
    let local_payload: PeerSyncPayload = {
        let conn = state.db.get_connection().map_err(|e| e.to_string())?;
        extract_local_sync_data(&conn, since.as_deref()).map_err(|e| e.to_string())?
    };
    let sent_books = local_payload.books.len();
    let sent_sessions = local_payload.sessions.len();

    // 2. Perform HTTP request to companion device
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(12))
        .build()
        .map_err(|e| format!("Failed to create HTTP client: {}", e))?;

    let url = format!("http://{}:{}/sync/v2", ip, port);
    let peer_resp: PeerSyncResponse =
        crate::services::peer_transport::exchange(&client, &url, token.trim(), &local_payload)
            .await?;

    // 3. Apply peer's returned data to local DB
    let (received_books, received_sessions) = {
        let mut conn = state.db.get_connection().map_err(|e| e.to_string())?;
        apply_incoming_sync_data(&mut *conn, &peer_resp.host_data)
            .map_err(|e| format!("Failed to apply incoming sync data: {}", e))?
    };

    let now = chrono::Utc::now().to_rfc3339();

    Ok(SyncResultSummary {
        sent_books,
        sent_sessions,
        received_books,
        received_sessions,
        message: format!(
            "Synced with {}: sent {} books, updated {} books and {} streaks/sessions",
            peer_resp.host_data.device_name, sent_books, received_books, received_sessions
        ),
        host_device_name: peer_resp.host_data.device_name,
        timestamp: now,
    })
}

#[tauri::command]
pub async fn sync_with_desktop(
    state: State<'_, AppState>,
    ip: String,
    port: u16,
    token: String,
) -> Result<String, String> {
    let summary = sync_with_companion(state, ip, port, token, None).await?;
    Ok(summary.message)
}

#[tauri::command]
pub fn list_sync_history(
    state: State<'_, AppState>,
) -> Result<Vec<crate::services::sync_history::Revision>, String> {
    let conn = state.db.get_connection().map_err(|e| e.to_string())?;
    crate::services::sync_history::list(&conn).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn restore_sync_history(state: State<'_, AppState>, id: i64) -> Result<(), String> {
    let mut conn = state.db.get_connection().map_err(|e| e.to_string())?;
    crate::services::sync_history::restore(&mut conn, id).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn forget_sync_host(state: State<'_, AppState>) -> Result<(), String> {
    let conn = state.db.get_connection().map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM settings WHERE key IN ('sync_host_ip','sync_host_port','sync_host_token','sync_last_synced_at')",[])
        .map(|_|()).map_err(|e|e.to_string())
}

#[tauri::command]
pub async fn ensure_reading_backup(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<String>, String> {
    use tauri::Manager;
    let root = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || {
        crate::services::reading_backup::snapshot(&db, &root).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn recover_reading_backup(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    day: String,
) -> Result<u64, String> {
    use tauri::Manager;
    let root = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || {
        crate::services::reading_backup::recover(&db, &root, &day).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}
