use crate::error::Result;
use crate::AppState;
use serde::Deserialize;
use tauri::State;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
#[allow(dead_code)]
pub struct DiscordPresence {
    #[serde(default)]
    pub state: String,
    #[serde(default)]
    pub details: String,
    pub large_image_key: Option<String>,
    pub large_image_text: Option<String>,
}

#[tauri::command]
pub fn discord_connect(_state: State<'_, AppState>) -> Result<()> {
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        if let Some(discord) = &_state.discord {
            discord
                .connect()
                .map_err(|e| crate::error::ShioriError::Other(e))?;
        }
    }
    Ok(())
}

#[tauri::command]
pub fn discord_disconnect(_state: State<'_, AppState>) -> Result<()> {
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        if let Some(discord) = &_state.discord {
            discord
                .disconnect()
                .map_err(|e| crate::error::ShioriError::Other(e))?;
        }
    }
    Ok(())
}

#[tauri::command]
pub fn discord_set_activity(_presence: DiscordPresence, _state: State<'_, AppState>) -> Result<()> {
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        if let Some(discord) = &_state.discord {
            discord
                .set_activity(
                    &_presence.state,
                    &_presence.details,
                    _presence.large_image_key.as_deref(),
                    _presence.large_image_text.as_deref(),
                )
                .map_err(|e| crate::error::ShioriError::Other(e))?;
        }
    }
    Ok(())
}

#[tauri::command]
pub fn discord_clear_activity(_state: State<'_, AppState>) -> Result<()> {
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        if let Some(discord) = &_state.discord {
            discord
                .clear_activity()
                .map_err(|e| crate::error::ShioriError::Other(e))?;
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn discord_resolve_image(url: String) -> Result<String> {
    // Perform a HEAD request to follow redirects and get the final URL
    // Discord's image proxy drops 301/302 redirects, so we must resolve it here.
    // We use a custom reqwest client to bypass frontend CORS restrictions.
    static HTTP_CLIENT: once_cell::sync::Lazy<reqwest::Client> = once_cell::sync::Lazy::new(|| {
        reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(5))
            .redirect(reqwest::redirect::Policy::limited(5))
            .build()
            .unwrap_or_default()
    });

    // SSRF guard: only resolve URLs that pass the safe-URL checks (https +
    // public host). Unsafe URLs are returned unchanged, never requested.
    if !crate::is_safe_url(&url) {
        log::warn!("Blocked unsafe Discord image URL: {}", url);
        return Ok(url);
    }

    match HTTP_CLIENT.head(&url).send().await {
        Ok(response) => {
            // Return the final resolved URL after redirects
            Ok(response.url().to_string())
        }
        Err(e) => {
            log::warn!("Failed to resolve Discord image URL {}: {}", url, e);
            // Fallback to original if it fails
            Ok(url)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn discord_presence_deserializes_camel_case_fields() {
        let json = r#"{
            "state": "Chapter 3",
            "details": "Reading Dune",
            "largeImageKey": "book_cover",
            "largeImageText": "Dune"
        }"#;
        let presence: DiscordPresence = serde_json::from_str(json).unwrap();
        assert_eq!(presence.state, "Chapter 3");
        assert_eq!(presence.details, "Reading Dune");
        assert_eq!(presence.large_image_key.as_deref(), Some("book_cover"));
        assert_eq!(presence.large_image_text.as_deref(), Some("Dune"));
    }
}
