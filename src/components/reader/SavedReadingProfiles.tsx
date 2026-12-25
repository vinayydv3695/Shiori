import { useState } from 'react';
import {
  normalizeReadingSettingsState,
  useReadingSettings,
  applyAllSettingsToDOM,
} from '@/store/premiumReaderStore';
import { normalizeMangaSettingsState, useMangaSettingsStore } from '@/store/mangaReaderStore';

type Profile = { name: string; settings: Record<string, unknown> };

function readProfiles(key: string): Profile[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) || '[]');
    return Array.isArray(saved)
      ? saved
          .filter((p) => typeof p?.name === 'string' && p.settings && typeof p.settings === 'object')
          .slice(0, 12)
      : [];
  } catch {
    return [];
  }
}

export function SavedReadingProfiles({ manga = false }: { manga?: boolean }) {
  const key = manga ? 'shiori-manga-profiles' : 'shiori-text-profiles';
  const [profiles, setProfiles] = useState(() => readProfiles(key));
  const [name, setName] = useState('');
  const [status, setStatus] = useState('');
  function write(next: Profile[], message: string) {
    try {
      localStorage.setItem(key, JSON.stringify(next));
      setProfiles(next);
      setName('');
      setStatus(message);
    } catch {
      setStatus('Could not save profiles on this device.');
    }
  }
  const label = name.trim();
  const existing = profiles.find((p) => p.name.toLowerCase() === label.toLowerCase());
  function save() {
    if (!label) return;
    const settings = manga
      ? normalizeMangaSettingsState(useMangaSettingsStore.getState())
      : normalizeReadingSettingsState(useReadingSettings.getState());
    write([...profiles.filter((p) => p !== existing), { name: label, settings }], 'Saved ' + label);
  }
  function apply(p: Profile) {
    if (manga) useMangaSettingsStore.setState(normalizeMangaSettingsState(p.settings));
    else {
      useReadingSettings.setState(normalizeReadingSettingsState(p.settings));
      applyAllSettingsToDOM(useReadingSettings.getState());
    }
    setStatus('Applied ' + p.name);
  }
  return (
    <details className={manga ? "mt-3 text-xs" : "reader-profiles mt-3 text-xs"}>
      <summary className="cursor-pointer py-2 font-semibold">My profiles ({profiles.length})</summary>
      <div className="flex gap-2 py-2">
        <input
          aria-label="Profile name"
          value={name}
          maxLength={32}
          onChange={(e) => setName(e.target.value)}
          className="min-w-0 flex-1 rounded-lg border border-current/20 bg-transparent px-2"
          placeholder={manga ? 'Manga, webtoon…' : 'Day, night, study…'}
        />
        <button
          type="button"
          disabled={!label || (!existing && profiles.length >= 12)}
          onClick={save}
          className="p-2 font-semibold disabled:opacity-50"
        >
          {existing ? 'Update' : 'Save current'}
        </button>
      </div>
      {profiles.map((p) => (
        <div key={p.name} className="flex items-center border-t border-current/10">
          <button type="button" className="flex-1 truncate py-3 text-left" onClick={() => apply(p)}>
            {p.name}
          </button>
          <button
            type="button"
            aria-label={'Remove ' + p.name}
            className="p-2 opacity-75"
            onClick={() =>
              write(
                profiles.filter((item) => item !== p),
                'Removed ' + p.name,
              )
            }
          >
            Remove
          </button>
        </div>
      ))}
      <span role="status">{status}</span>
    </details>
  );
}
