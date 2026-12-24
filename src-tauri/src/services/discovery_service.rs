use anyhow::{Result, anyhow};
use mdns_sd::{ServiceDaemon, ServiceEvent, ServiceInfo};
use std::collections::HashMap;
use std::sync::Arc;
use tokio::sync::Mutex;
use log::info;
use std::time::Duration;

pub const MDNS_SERVICE_TYPE: &str = "_shiori._tcp.local.";

use std::net::{IpAddr, Ipv4Addr};

fn usable(ip: Ipv4Addr) -> bool {
    !ip.is_loopback() && !ip.is_unspecified() && !ip.is_broadcast() && !ip.is_multicast()
}

pub fn local_ipv4_addresses() -> Vec<Ipv4Addr> {
    let primary = local_ip_address::local_ip().ok();
    let mut addresses: Vec<_> = local_ip_address::list_afinet_netifas()
        .unwrap_or_default().into_iter().map(|(_, ip)| ip).chain(primary)
        .filter_map(|ip| match ip {
            IpAddr::V4(v4) if usable(v4) => Some(v4),
            _ => None,
        }).collect();
    addresses.sort_by_key(|ip| (!ip.is_private(), Some(IpAddr::V4(*ip)) != primary, *ip));
    addresses.dedup();
    addresses
}

pub struct DiscoveryService {
    mdns: Option<ServiceDaemon>,
    registered_service: Arc<Mutex<Option<String>>>,
}

impl DiscoveryService {
    pub fn new() -> Result<Self> {
        let mdns = ServiceDaemon::new().ok();
        if mdns.is_none() {
            log::warn!("Failed to create mDNS daemon (common on Android without multicast permissions).");
        }
        Ok(Self {
            mdns,
            registered_service: Arc::new(Mutex::new(None)),
        })
    }

    pub fn dummy() -> Self {
        Self {
            mdns: None,
            registered_service: Arc::new(Mutex::new(None)),
        }
    }

    pub async fn start_broadcast(&self, port: u16) -> Result<()> {
        let mut registered = self.registered_service.lock().await;
        if registered.is_some() {
            return Ok(()); // Already broadcasting
        }

        // Get local IP
        let hostname = hostname::get()
            .unwrap_or_else(|_| "Shiori_Desktop".into())
            .to_string_lossy()
            .to_string();
        
        // Remove spaces and invalid chars for instance name
        let instance_name = hostname.replace(" ", "_");
        let full_name = format!("{}.{}", instance_name, MDNS_SERVICE_TYPE);

        // The SRV target is a host name, not the service instance name.
        let host_label: String = instance_name.chars()
            .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
            .take(63).collect();
        let host_label = host_label.trim_matches('-');
        let target = format!("{}.local.", if host_label.is_empty() { "shiori" } else { host_label });

        let properties = HashMap::from([
            ("app".to_string(), "Shiori".to_string()),
            ("version".to_string(), env!("CARGO_PKG_VERSION").to_string()),
            ("os".to_string(), std::env::consts::OS.to_string()),
        ]);

        let service_info = ServiceInfo::new(
            MDNS_SERVICE_TYPE,
            &instance_name,
            &target,
            "",
            port,
            Some(properties),
        ).map_err(|e| anyhow!("Failed to create service info: {}", e))?.enable_addr_auto();

        if let Some(mdns) = &self.mdns {
            mdns.register(service_info).map_err(|e| anyhow!("Failed to register mDNS service: {}", e))?;
            *registered = Some(full_name);
            info!("mDNS broadcast started for {}", instance_name);
        } else {
            return Err(anyhow!("Discovery unavailable. Use QR or manual pairing."));
        }

        Ok(())
    }

    pub async fn stop_broadcast(&self) -> Result<()> {
        let mut registered = self.registered_service.lock().await;
        if let Some(full_name) = registered.take() {
            if let Some(mdns) = &self.mdns {
                mdns.unregister(&full_name).map_err(|e| anyhow!("Failed to unregister mDNS service: {}", e))?;
                info!("mDNS broadcast stopped for {}", full_name);
            }
        }
        Ok(())
    }

    pub async fn scan_companions(&self) -> Result<Vec<CompanionInstance>> {
        let mdns = match &self.mdns {
            Some(m) => m,
            None => return Ok(Vec::new()),
        };
        let receiver = mdns.browse(MDNS_SERVICE_TYPE).map_err(|e| anyhow!("Failed to browse mDNS: {}", e))?;
        
        let mut instances = Vec::new();
        let mut seen = std::collections::HashSet::new();
        let local = local_ipv4_addresses();
        
        // Allow time for Wi-Fi multicast delivery and retries
        let timeout = tokio::time::sleep(Duration::from_secs(5));
        tokio::pin!(timeout);

        loop {
            tokio::select! {
                _ = &mut timeout => {
                    break;
                }
                event = receiver.recv_async() => {
                    if let Ok(event) = event {
                        match event {
                            ServiceEvent::ServiceResolved(info) => {
                                let os = info.get_property_val_str("os").map(|s| s.to_string());
                                let raw_name = info.get_fullname();
                                let clean_name = raw_name
                                    .strip_suffix("._shiori._tcp.local.")
                                    .unwrap_or(raw_name)
                                    .replace('_', " ");

                                // The companion HTTP listener binds IPv4 only.
                                for ip in info.get_addresses_v4() {
                                    if local.contains(&ip) || !usable(ip) || !seen.insert((ip, info.get_port())) {
                                        continue;
                                    }
                                    instances.push(CompanionInstance {
                                        name: clean_name.clone(), ip: ip.to_string(),
                                        port: info.get_port(), os: os.clone(),
                                    });
                                }
                            }
                            _ => {}
                        }
                    } else {
                        break;
                    }
                }
            }
        }

        // We can stop browsing
        let _ = mdns.stop_browse(MDNS_SERVICE_TYPE);

        Ok(instances)
    }
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
pub struct CompanionInstance {
    pub name: String,
    pub ip: String,
    pub port: u16,
    pub os: Option<String>,
}
