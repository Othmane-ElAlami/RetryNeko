export const DEFAULT_SETTINGS = {
  enabled: true,
  maxRetries: 5,
  retryDelay: 2000,
  enableChatGPT: true,
  enableGemini: true,
  editFallback: true,
  showNotifications: true
};

export const SETTINGS_LIMITS = {
  maxRetries: { min: 1, max: 20 },
  retryDelay: { min: 500, max: 30000 }
};

export function sanitizeSettingValue(key, value, fallback = DEFAULT_SETTINGS[key]) {
  if (['enabled', 'enableChatGPT', 'enableGemini', 'editFallback', 'showNotifications'].includes(key)) {
    return typeof value === 'boolean' ? value : fallback;
  }

  if (key === 'maxRetries' || key === 'retryDelay') {
    const numericValue = Number(value);
    if (!Number.isFinite(numericValue)) return fallback;

    const { min, max } = SETTINGS_LIMITS[key];
    return Math.min(max, Math.max(min, Math.round(numericValue)));
  }

  return value;
}

export function sanitizeSettings(settings = {}) {
  const sanitized = {};
  for (const [key, defaultValue] of Object.entries(DEFAULT_SETTINGS)) {
    sanitized[key] = sanitizeSettingValue(key, settings[key], defaultValue);
  }
  return sanitized;
}

export class Settings {
  static async get() {
    const data = await chrome.storage.sync.get(DEFAULT_SETTINGS);
    const sanitized = sanitizeSettings({ ...DEFAULT_SETTINGS, ...data });
    const repairs = {};
    for (const key of Object.keys(DEFAULT_SETTINGS)) {
      if (Object.prototype.hasOwnProperty.call(data, key) && data[key] !== sanitized[key]) {
        repairs[key] = sanitized[key];
      }
    }
    if (Object.keys(repairs).length > 0) {
      await chrome.storage.sync.set(repairs);
    }
    return sanitized;
  }

  static async set(settings) {
    const current = await this.get();
    const next = sanitizeSettings({ ...current, ...settings });
    const knownKeys = Object.keys(settings).filter(key => key in DEFAULT_SETTINGS);
    const valuesToStore = Object.fromEntries(knownKeys.map(key => [key, next[key]]));
    if (knownKeys.length > 0) {
      await chrome.storage.sync.set(valuesToStore);
    }
    return next;
  }

  static onChange(callback) {
    const listener = (changes, area) => {
      if (area === 'sync') {
        const newSettings = {};
        for (const [key, { newValue }] of Object.entries(changes)) {
          if (key in DEFAULT_SETTINGS) {
            newSettings[key] = sanitizeSettingValue(key, newValue, DEFAULT_SETTINGS[key]);
          }
        }
        if (Object.keys(newSettings).length > 0) callback(newSettings);
      }
    };

    chrome.storage.onChanged.addListener(listener);
    return () => chrome.storage.onChanged.removeListener?.(listener);
  }
}
