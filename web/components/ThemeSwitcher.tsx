import { useEffect, useState } from 'react';

const STORAGE_KEY = 'sizhi-theme';
const choices = [
  { value: 'system', label: '跟随系统', icon: <path d="M4 4h16q2 0 2 2v10q0 1-2 1H4q-2 0-2-1V6q0-2 2-2ZM12 17v4m-5 0h10" /> },
  { value: 'light', label: '浅色', icon: <><circle cx="12" cy="12" r="4" /><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5" /></> },
  { value: 'dark', label: '暗色', icon: <path d="M20.8 14.3A9.2 9.2 0 1 1 9.7 3.2a8 8 0 0 0 11.1 11.1Z" /> },
] as const;
type Preference = (typeof choices)[number]['value'];

function preference(input?: string | null): Preference {
  return input === 'light' || input === 'dark' ? input : 'system';
}

export function ThemeSwitcher() {
  const [current, setCurrent] = useState<Preference>(() => preference(document.documentElement.dataset.preference));

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      const root = document.documentElement;
      root.dataset.preference = current;
      root.dataset.theme = current === 'system' ? (media.matches ? 'dark' : 'light') : current;
    };
    apply();
    if (current === 'system') {
      media.addEventListener('change', apply);
      return () => media.removeEventListener('change', apply);
    }
  }, [current]);

  useEffect(() => {
    function sync(event: StorageEvent) {
      if ((event.key === STORAGE_KEY || event.key === null) && event.storageArea === window.localStorage) {
        setCurrent(preference(event.newValue));
      }
    }
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);

  function select(value: Preference) {
    setCurrent(value);
    try {
      window.localStorage.setItem(STORAGE_KEY, value);
    } catch {
      // 禁用本地存储时，仍允许本页切换。
    }
  }

  return (
    <div className="theme-switcher" role="group" aria-label="外观">
      {choices.map(({ value, label, icon }) => (
        <button type="button" key={value} aria-label={label} title={label}
          aria-pressed={current === value} onClick={() => select(value)}>
          <svg width="17" height="17" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.8"
            fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{icon}</svg>
        </button>
      ))}
    </div>
  );
}
