import { afterEach, describe, expect, it, vi } from 'vitest';

describe('Popup UI', () => {
  afterEach(() => {
    window.dispatchEvent(new Event('unload'));
    vi.restoreAllMocks();
  });

  it('renders live state, persists every control, sanitizes numeric inputs, and resets the active tab', async () => {
    vi.resetModules();
    document.body.innerHTML = `
      <input id="enabled" type="checkbox"><input id="maxRetries" type="number">
      <input id="retryDelay" type="number"><input id="showNotifications" type="checkbox">
      <input id="enableChatGPT" type="checkbox"><input id="enableGemini" type="checkbox">
      <input id="editFallback" type="checkbox"><span id="attemptCount"></span>
      <span id="statusText"></span><span id="totalStats"></span><button id="resetButton">Reset</button>`;

    const storedSettings = {
      enabled: true,
      maxRetries: 5,
      retryDelay: 2000,
      showNotifications: true,
      enableChatGPT: true,
      enableGemini: true,
      editFallback: true
    };
    const sentMessages = [];
    global.chrome = {
      storage: {
        sync: {
          get: vi.fn(async defaults => ({ ...defaults, ...storedSettings })),
          set: vi.fn(async values => Object.assign(storedSettings, values))
        },
        local: {
          get: vi.fn().mockResolvedValue({ stats: { chatgpt: 4, gemini: 2 } })
        }
      },
      tabs: {
        query: vi.fn().mockResolvedValue([{ id: 7, url: 'https://chatgpt.com/c/test' }]),
        sendMessage: vi.fn(async (tabId, message) => {
          sentMessages.push({ tabId, message });
          if (message.type === 'GET_STATE') return { state: 'WAITING_TO_RETRY', retryCount: 2 };
          if (message.type === 'GET_THEME') return { palette: { bg: '#111', text: '#eee', border: '#333', accent: '#c9365e' } };
          if (message.type === 'RESET_STATE') return { success: true };
          return null;
        })
      }
    };

    await import('../src/popup/popup.js');
    document.dispatchEvent(new Event('DOMContentLoaded'));
    await vi.waitFor(() => expect(document.getElementById('statusText').textContent).toBe('Retry scheduled'));

    expect(document.getElementById('attemptCount').textContent).toBe('2 / 5');
    expect(document.getElementById('totalStats').textContent).toBe('4');
    expect(document.documentElement.style.getPropertyValue('--primary-accent')).toBe('#c9365e');

    const maxRetries = document.getElementById('maxRetries');
    maxRetries.value = '-50';
    maxRetries.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(storedSettings.maxRetries).toBe(1));
    expect(maxRetries.value).toBe('1');

    const retryDelay = document.getElementById('retryDelay');
    retryDelay.value = '999999999';
    retryDelay.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(storedSettings.retryDelay).toBe(30000));
    expect(retryDelay.value).toBe('30000');

    const toggleKeys = ['enabled', 'showNotifications', 'enableChatGPT', 'enableGemini', 'editFallback'];
    for (const key of toggleKeys) {
      const control = document.getElementById(key);
      control.checked = false;
      control.dispatchEvent(new Event('change'));
    }
    await vi.waitFor(() => expect(toggleKeys.every(key => storedSettings[key] === false)).toBe(true));

    document.getElementById('resetButton').click();
    await vi.waitFor(() => expect(sentMessages.some(entry => entry.message.type === 'RESET_STATE')).toBe(true));
  });
});
