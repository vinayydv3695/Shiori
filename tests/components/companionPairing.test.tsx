import { TooltipProvider } from "@/components/ui/tooltip";
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CompanionDiscovery } from '@/components/companion/CompanionDiscovery';
import { DesktopCompanionSettings } from '@/components/settings/DesktopCompanionSettings';

const mocks = vi.hoisted(() => ({
  sync: vi.fn(), invoke: vi.fn(), scan: vi.fn(), mounted: vi.fn(),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }));
vi.mock('@/lib/sync', () => ({ SyncClient: {
  getServerStatus: async () => true, getPairingToken: async () => 'local',
  rotatePairingToken: async () => 'rotated',
} }));
vi.mock('@/store/peerSyncStore', () => ({
  usePeerSyncStore: () => ({
    discoveredDevices: [{ name: 'Laptop', ip: '192.168.1.4', port: 8081 }],
    scanDevices: mocks.scan, syncWithDevice: mocks.sync, autoSyncEnabled: true,
  }),
}));
vi.mock('html5-qrcode', () => ({
  Html5QrcodeScanner: class {
    constructor(id: string) { mocks.mounted(Boolean(document.getElementById(id))); }
    render(success: (code: string) => void) {
      const code = 'shiori://companion?ip=192.168.1.4&port=8081&token=remote';
      success(code);
      success(code);
    }
    async clear() {}
  },
}));
describe('Companion pairing', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.sync.mockResolvedValue({});
    mocks.invoke.mockImplementation(async (name: string) => name === 'get_local_ips'
      ? [{ip:'10.0.0.8'}, {ip:'192.168.1.5'}] : '<svg></svg>');
  });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
  it('mounts the camera target before creating the scanner and pairs once', async () => {
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => ({getTracks: () => []}) } });
    render(<CompanionDiscovery />);
    fireEvent.click(screen.getByText('Scan QR'));
    await waitFor(() => expect(mocks.mounted).toHaveBeenCalledWith(true));
    expect(mocks.sync).toHaveBeenCalledExactlyOnceWith('192.168.1.4', 8081, 'remote');
  });
  it('regenerates the QR when switching interfaces, including after token rotation', async () => {
    render(<TooltipProvider><DesktopCompanionSettings /></TooltipProvider>);
    fireEvent.click(await screen.findByText('192.168.1.5'));
    await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('generate_pairing_qr',
      {ip:'192.168.1.5', port:8081, token:'local'}));
    fireEvent.click(screen.getByLabelText('Rotate Token'));
    await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('generate_pairing_qr',
      {ip:'192.168.1.5', port:8081, token:'rotated'}));
  });
  it('asks for the other desktop’s token instead of sending its own', async () => {
    render(<TooltipProvider><DesktopCompanionSettings /></TooltipProvider>);
    fireEvent.click(screen.getByText('Sync Now'));
    expect(mocks.sync).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Pairing token from Laptop'), {target:{value:'remote'}});
    fireEvent.click(screen.getByText('Pair and sync'));
    await waitFor(() => expect(mocks.sync).toHaveBeenCalledWith('192.168.1.4',8081,'remote','Laptop'));
  });
});
