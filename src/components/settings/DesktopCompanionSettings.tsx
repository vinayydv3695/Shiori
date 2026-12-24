import { SyncHealthPanel } from '@/components/companion/SyncHealthPanel';
import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  QrCode,
  Wifi,
  MonitorSmartphone,
  Server,
  KeyRound,
  Copy,
  RotateCcw,
  RefreshCw,
  ArrowUpDown,
  Smartphone,
  Laptop,
  CheckCircle2,
  Zap,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { SyncClient, CompanionInstance } from '@/lib/sync';
import { usePeerSyncStore } from '@/store/peerSyncStore';
import { useToast } from '@/store/toastStore';
import { AppTooltip } from '@/components/ui/tooltip';

interface LocalIp {
  ip: string;
}

export function DesktopCompanionSettings() {
  const [running, setRunning] = useState(false);
  const [selectedIp, setSelectedIp] = useState('');
  const [peer, setPeer] = useState<CompanionInstance | null>(null);
  const [peerToken, setPeerToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [localIps, setLocalIps] = useState<LocalIp[]>([]);
  const [qrCodeSvg, setQrCodeSvg] = useState<string | null>(null);
  const [port] = useState(8081);
  const [token, setToken] = useState<string | null>(null);

  const toast = useToast();

  const {
    savedHost,
    discoveredDevices,
    isScanning,
    isSyncing,
    lastSyncedAt,
    lastSyncSummary,
    scanDevices,
    syncWithDevice,
  } = usePeerSyncStore();

  const fetchIpsAndToken = async () => {
    try {
      const running = await SyncClient.getServerStatus().catch(() => false);
      setRunning(running);

      const t = await SyncClient.getPairingToken();
      setToken(t);

      const ips = await invoke<LocalIp[]>('get_local_ips');
      setLocalIps(ips);
      setSelectedIp(current => ips.some(item => item.ip === current) ? current : ips[0]?.ip ?? '');
    } catch (e) {
      console.error('Failed to init companion settings', e);
    }
  };

  useEffect(() => {
    void fetchIpsAndToken();
    void scanDevices();
  }, [port, scanDevices]);

  useEffect(() => {
    let stale = false;
    setQrCodeSvg(null);
    if (!running || !token || !selectedIp) return;
    invoke<string>('generate_pairing_qr', { ip: selectedIp, port, token })
      .then(svg => { if (!stale) setQrCodeSvg(svg); })
      .catch(() => { if (!stale) setQrCodeSvg(''); });
    return () => { stale = true; };
  }, [selectedIp, token, port, running]);

  const rotateToken = async () => {
    try {
      setToken(await SyncClient.rotatePairingToken());
      toast.success('Pairing token rotated.');
    } catch {
      toast.error('Failed to rotate token');
    }
  };

  const toggleBroadcast = async () => {
    setBusy(true);
    try {
      if (running) {
        await SyncClient.stopServer();
        setRunning(false);
        await invoke('stop_companion_broadcast');
      } else {
        await SyncClient.startServer();
        setRunning(true);
        await fetchIpsAndToken();
        await invoke('start_companion_broadcast', { port }).catch(() =>
          toast.info('Server running. Use the QR code or enter the address manually.'));
      }
    } catch {
      toast.error(running ? 'Could not stop all sync services.' : 'Could not start sync. Check if port 8081 is already in use.');
    } finally {
      setBusy(false);
    }
  };

  const handleDeviceSync = async (device: CompanionInstance, supplied?: string) => {
    const saved = savedHost?.ip === device.ip && savedHost.port === device.port ? savedHost.token : undefined;
    const remoteToken = supplied?.trim() || saved;
    if (remoteToken) {
      try {
        await syncWithDevice(device.ip, device.port, remoteToken, device.name);
        setPeer(null);
        setPeerToken('');
        return;
      } catch {
        // Prompt again if the other device has rotated its token.
      }
    }
    setPeer(device);
    setPeerToken('');
  };

  return (
    <div className="space-y-6 max-w-4xl">
      <div>
        <h2 className="text-lg font-semibold flex items-center gap-2">
          <MonitorSmartphone className="w-5 h-5 text-primary" /> Sync over Wi-Fi
        </h2>
        <p className="text-sm text-muted-foreground mt-1">
          Open the same book on both devices to sync reading progress, bookmarks and sessions. Book files are not transferred.
        </p>
      </div>

      <SyncHealthPanel desktop />
      <div className="space-y-6">
        {/* Status Card */}
        <div className="bg-card border rounded-2xl p-4 shadow-sm flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div
              className={`p-2.5 rounded-xl ${
                running
                  ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                  : 'bg-muted-foreground/10 text-muted-foreground'
              }`}
            >
              <Server className="w-5 h-5" />
            </div>
            <div>
              <div className="font-semibold text-sm flex items-center gap-2">
                <span>P2P Sync Server</span>
                {running ? (
                  <span className="text-[10px] bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 font-medium px-2 py-0.5 rounded-full flex items-center gap-1">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse"></span>
                    Listening on port {port}
                  </span>
                ) : (
                  <span className="text-[10px] bg-muted text-muted-foreground px-2 py-0.5 rounded-full">
                    Stopped
                  </span>
                )}
              </div>
              <p className="text-xs text-muted-foreground mt-0.5">
                {running
                  ? 'Use a trusted Wi-Fi network. If discovery fails, scan the QR code.'
                  : 'Start the server before pairing your phone.'}
              </p>
            </div>
          </div>
          <Button
            variant={running ? 'outline' : 'default'}
            size="sm"
            onClick={toggleBroadcast} disabled={busy}
            className="text-xs h-8"
          >
            {running ? 'Stop server' : 'Start server'}
          </Button>
        </div>

        {/* 2-Column: QR Code & Connection Details */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {/* QR Code */}
          <div className="flex flex-col items-center justify-center border rounded-2xl p-6 bg-card shadow-sm space-y-4">
            <h3 className="text-sm font-semibold flex items-center gap-2">
              <QrCode className="w-4 h-4 text-primary" /> Pair your phone
            </h3>
            {running && qrCodeSvg ? (
              <div
                className="bg-white p-3 rounded-2xl shadow-sm border border-border/50 [&>svg]:w-44 [&>svg]:h-44"
                dangerouslySetInnerHTML={{ __html: qrCodeSvg }}
              />
            ) : (
              <div className="w-48 h-48 text-center bg-muted rounded-2xl flex items-center justify-center">
                <span className="text-muted-foreground text-xs">{!running ? 'Server stopped' : !selectedIp ? 'Connect to Wi-Fi and refresh addresses.' : qrCodeSvg === '' ? 'Use manual pairing.' : 'Loading QR…'}</span>
              </div>
            )}
            <p className="text-xs text-muted-foreground text-center max-w-[240px]">
              On your phone, open Settings → Wi-Fi Sync → Scan QR.
            </p>
          </div>

          {/* Details & Token */}
          <div className="space-y-4">
            <div className="border rounded-2xl p-4 bg-card shadow-sm space-y-3">
              <h3 className="text-sm font-semibold flex items-center gap-2">
                <Wifi className="w-4 h-4 text-primary" /> Local Network Info
              </h3>
              <div className="space-y-2 text-xs">
                <div className="flex justify-between items-center pb-2 border-b">
                  <span className="text-muted-foreground">Local Port</span>
                  <span className="font-mono font-medium">{port}</span>
                </div>
                <div>
                  <button type="button" onClick={() => void fetchIpsAndToken()} className="mb-2 text-primary underline">Refresh addresses</button>
                  <p className="mb-2">Choose the address on your phone’s Wi-Fi network to update the QR code.</p>
                  <div className="flex flex-wrap gap-1.5">
                    {localIps.map(({ ip }) => (
                      <button key={ip} type="button" aria-pressed={selectedIp === ip}
                        onClick={() => setSelectedIp(ip)}
                        className="font-mono bg-muted/60 px-2 py-2 rounded text-xs border aria-pressed:bg-primary aria-pressed:text-primary-foreground">
                        {ip}
                      </button>
                    ))}
                    {!localIps.length && <span>No IPv4 address found.</span>}
                  </div>
                </div>
              </div>
            </div>

            <div className="border rounded-2xl p-4 bg-card shadow-sm space-y-2.5">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold flex items-center gap-2">
                  <KeyRound className="w-4 h-4 text-primary" /> Pairing Token
                </h3>
                <div className="flex gap-1">
                  <Button
                    size="icon"
                    variant="ghost"
                    className="h-7 w-7"
                    onClick={() => {
                      if (token) {
                        void navigator.clipboard.writeText(token);
                        toast.success('Token copied to clipboard');
                      }
                    }}
                  >
                    <Copy className="h-3.5 w-3.5" />
                  </Button>
                  <AppTooltip content="Rotate Token">
                    <Button
                      size="icon"
                      variant="ghost"
                      className="h-7 w-7"
                      onClick={() => void rotateToken()}
                      aria-label="Rotate Token"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                    </Button>
                  </AppTooltip>
                </div>
              </div>
              <div className="bg-muted/40 border rounded-lg p-2 font-mono text-[11px] break-all select-all">
                {token || 'Loading token...'}
              </div>
              <p className="text-[11px] text-muted-foreground">
                Required for pairing. Automatically shared when scanning the QR code above.
              </p>
            </div>
          </div>
        </div>

        {/* Nearby Companion Devices Radar */}
        <div className="border rounded-2xl p-4 bg-card shadow-sm space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Zap className="w-4 h-4 text-primary" />
              <h3 className="text-sm font-semibold">Discovered Nearby Devices</h3>
            </div>
            <Button
              size="sm"
              variant="outline"
              className="h-7 text-xs gap-1.5"
              onClick={() => void scanDevices()}
              disabled={isScanning}
            >
              <RefreshCw className={`w-3 h-3 ${isScanning ? 'animate-spin' : ''}`} />
              {isScanning ? 'Scanning...' : 'Scan Devices'}
            </Button>
          </div>

          {discoveredDevices.length === 0 ? (
            <div className="text-center py-6 text-xs text-muted-foreground">
              {isScanning ? 'Scanning Wi-Fi network...' : 'No other servers found. To pair a phone, scan the QR code above from your phone.'}
            </div>
          ) : (
            <div className="space-y-2">
              {discoveredDevices.map((device, idx) => (
                <div
                  key={idx}
                  className="flex items-center justify-between p-3 border rounded-xl bg-background/50 text-xs"
                >
                  <div className="flex items-center gap-2.5">
                    {device.os?.toLowerCase().includes('android') ? (
                      <Smartphone className="w-4 h-4 text-primary" />
                    ) : (
                      <Laptop className="w-4 h-4 text-primary" />
                    )}
                    <div>
                      <div className="font-medium text-sm">{device.name}</div>
                      <div className="text-muted-foreground font-mono">{device.ip}:{device.port}</div>
                    </div>
                  </div>
                  <Button
                    size="sm"
                    className="h-7 text-xs gap-1"
                    onClick={() => void handleDeviceSync(device)}
                    disabled={isSyncing}
                  >
                    <ArrowUpDown className={`w-3 h-3 ${isSyncing ? 'animate-spin' : ''}`} />
                    Sync Now
                  </Button>
                </div>
              ))}
            </div>
          )}

          {peer && (
            <form className="flex flex-wrap gap-2" onSubmit={event => {
              event.preventDefault();
              void handleDeviceSync(peer, peerToken);
            }}>
              <label className="text-sm">Pairing token from {peer.name}
                <input type="password" autoComplete="off" className="block p-2 rounded border bg-background"
                  value={peerToken} onChange={event => setPeerToken(event.target.value)} />
              </label>
              <Button disabled={!peerToken.trim() || isSyncing} type="submit">Pair and sync</Button>
              <Button type="button" variant="outline" onClick={() => { setPeer(null); setPeerToken(''); }}>Cancel</Button>
            </form>
          )}
          {lastSyncSummary && (
            <div className="flex items-center gap-1.5 text-xs text-emerald-600 dark:text-emerald-400 pt-2 border-t">
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>
                Last sync: {lastSyncSummary.received_books} books, {lastSyncSummary.received_sessions} sessions with {lastSyncSummary.host_device_name} ({lastSyncedAt ? new Date(lastSyncedAt).toLocaleTimeString() : ''})
              </span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
