// The QR token is generated from 32 random alphanumeric characters.
// A fresh server ticket limits a sync request to one use, even across restarts.
use super::sync_service::{PeerSyncPayload, PeerSyncResponse};
use ring::aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM};
use std::{
    collections::VecDeque,
    sync::{Arc, Mutex},
    time::Instant,
};

#[derive(Clone, Default)]
pub struct Tickets(Arc<Mutex<VecDeque<(String, Instant)>>>);

impl Tickets {
    pub fn issue(&self) -> String {
        let id = uuid::Uuid::new_v4().to_string();
        let mut queue = self.0.lock().unwrap();
        if queue.len() >= 128 {
            queue.pop_front();
        }
        queue.push_back((id.clone(), Instant::now()));
        id
    }

    pub fn consume(&self, id: &str) -> bool {
        let mut queue = self.0.lock().unwrap();
        let Some(i) = queue.iter().position(|(key, _)| key == id) else {
            return false;
        };
        queue.remove(i).unwrap().1.elapsed().as_secs() < 60
    }
}

const AUTH: &str = "Pairing could not be verified. Scan the desktop QR code again.";
const LIMIT: usize = 32 * 1024 * 1024;
fn key(token: &str) -> Result<LessSafeKey, String> {
    UnboundKey::new(&AES_256_GCM, token.as_bytes())
        .map(LessSafeKey::new)
        .map_err(|_| AUTH.into())
}

pub fn seal(token: &str, context: &str, value: &impl serde::Serialize) -> Result<Vec<u8>, String> {
    let nonce = rand::random::<[u8; 12]>();
    let mut data = serde_json::to_vec(value).map_err(|e| e.to_string())?;
    if data.len() + 28 > LIMIT {
        return Err("Sync data exceeds 32 MB".into());
    }
    key(token)?
        .seal_in_place_append_tag(
            Nonce::assume_unique_for_key(nonce),
            Aad::from(context.as_bytes()),
            &mut data,
        )
        .map_err(|_| AUTH)?;
    let mut packet = nonce.to_vec();
    packet.extend(data);
    Ok(packet)
}

pub fn open<T: serde::de::DeserializeOwned>(
    token: &str,
    context: &str,
    packet: &mut [u8],
) -> Result<T, String> {
    if packet.len() < 28 {
        return Err(AUTH.into());
    }
    let (nonce, data) = packet.split_at_mut(12);
    let plain = key(token)?
        .open_in_place(
            Nonce::try_assume_unique_for_key(nonce).map_err(|_| AUTH)?,
            Aad::from(context.as_bytes()),
            data,
        )
        .map_err(|_| AUTH)?;
    serde_json::from_slice(plain).map_err(|_| "Incompatible sync data. Update both devices.".into())
}

async fn read(mut response: reqwest::Response, max: usize) -> Result<Vec<u8>, String> {
    match response.status().as_u16() {
        200 => (),
        401 => return Err(AUTH.into()),
        404 | 405 => return Err("Update Shiori on both devices to use Wi-Fi sync.".into()),
        413 => return Err("Sync data exceeds 32 MB.".into()),
        _ => return Err("The companion could not complete sync.".into()),
    }
    let mut data = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "Connection interrupted")?
    {
        if data.len() + chunk.len() > max {
            return Err("Unexpected companion response size.".into());
        }
        data.extend_from_slice(&chunk);
    }
    Ok(data)
}

pub async fn exchange(
    client: &reqwest::Client,
    base: &str,
    token: &str,
    payload: &PeerSyncPayload,
) -> Result<PeerSyncResponse, String> {
    let offline = "Cannot reach desktop. Check Wi-Fi, the sync server and firewall.";
    let ticket = read(
        client
            .get(format!("{base}/ticket"))
            .send()
            .await
            .map_err(|_| offline)?,
        36,
    )
    .await?;
    let id = uuid::Uuid::try_parse_ascii(&ticket).map_err(|_| AUTH)?;
    let request = seal(token, &format!("request/{id}"), payload)?;
    // Include the client's fresh nonce so even a replayed ticket cannot replay an old reply.
    let reply = format!("reply/{id}/{:?}", &request[..12]);
    let response = client
        .post(format!("{base}/{id}"))
        .body(request)
        .send()
        .await
        .map_err(|_| offline)?;
    open(token, &reply, &mut read(response, LIMIT).await?)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn requires_fresh_ticket_and_authenticated_message() {
        let tickets = Tickets::default();
        let id = tickets.issue();
        assert!(tickets.consume(&id));
        assert!(!tickets.consume(&id));
        let token = "x".repeat(32);
        let mut packet = seal(&token, "request", &"private note").unwrap();
        assert!(open::<String>(&token, "reply", &mut packet.clone()).is_err());
        packet[13] ^= 1;
        assert!(open::<String>(&token, "request", &mut packet).is_err());
    }
}
