export const DEFAULT_STATS = { chatgpt: 0, gemini: 0 };

export class Stats {
  static async get() {
    const data = await chrome.storage.local.get('stats');
    return { ...DEFAULT_STATS, ...(data.stats || {}) };
  }

  static async increment(platform) {
    if (chrome.runtime?.sendMessage) {
      try {
        const response = await chrome.runtime.sendMessage({ type: 'INCREMENT_STAT', platform });
        if (response?.stats) return response.stats;
      } catch (_) {
        // The background may be unavailable briefly during an extension reload.
      }
    }

    return this.incrementDirect(platform);
  }

  static async incrementDirect(platform) {
    const stats = await this.get();
    if (typeof stats[platform] !== 'undefined') {
      stats[platform]++;
      await chrome.storage.local.set({ stats });
    }
    return stats;
  }

  static onChange(callback) {
    const listener = (changes, area) => {
      if (area === 'local' && changes.stats) {
        callback(changes.stats.newValue);
      }
    };

    chrome.storage.onChanged.addListener(listener);
    return () => chrome.storage.onChanged.removeListener?.(listener);
  }
}

