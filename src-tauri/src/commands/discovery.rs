use crate::services::discovery_service::CompanionInstance;
use crate::AppState;
use log::error;
use serde::Serialize;
use tauri::State;

#[derive(Serialize)]
pub struct LocalIpResponse {
    pub ip: String,
}

#[tauri::command]
pub async fn start_companion_broadcast(
    state: State<'_, AppState>,
    port: u16,
) -> Result<(), String> {
    state
        .discovery_service
        .start_broadcast(port)
        .await
        .map_err(|e| {
            error!("Failed to start mDNS broadcast: {}", e);
            e.to_string()
        })
}

#[tauri::command]
pub async fn stop_companion_broadcast(state: State<'_, AppState>) -> Result<(), String> {
    state.discovery_service.stop_broadcast().await.map_err(|e| {
        error!("Failed to stop mDNS broadcast: {}", e);
        e.to_string()
    })
}

#[tauri::command]
pub async fn scan_for_companions(
    state: State<'_, AppState>,
) -> Result<Vec<CompanionInstance>, String> {
    state
        .discovery_service
        .scan_companions()
        .await
        .map_err(|e| {
            error!("Failed to scan for companions: {}", e);
            e.to_string()
        })
}

#[tauri::command]
pub fn get_local_ips() -> Result<Vec<LocalIpResponse>, String> {
    Ok(crate::services::discovery_service::local_ipv4_addresses()
        .into_iter().map(|ip| LocalIpResponse { ip: ip.to_string() }).collect())
}

#[tauri::command]
pub fn generate_pairing_qr(ip: String, port: u16, token: Option<String>) -> Result<String, String> {
    let mut payload = format!("shiori://companion?ip={}&port={}", ip, port);
    if let Some(t) = token {
        payload.push_str(&format!("&token={}", t));
    }

    use qrcode::render::svg;
    use qrcode::QrCode;

    let code =
        QrCode::new(payload.as_bytes()).map_err(|e| format!("Failed to create QR code: {}", e))?;

    let svg_xml = code
        .render()
        .min_dimensions(200, 200)
        .dark_color(svg::Color("#000000"))
        .light_color(svg::Color("#ffffff"))
        .build();

    Ok(svg_xml)
}
