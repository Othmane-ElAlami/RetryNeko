import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, Settings, sanitizeSettings } from '../src/shared/settings.js';

describe('Settings validation and persistence', () => {
  let stored;
  let listeners;

  beforeEach(() => {
    stored = {};
    listeners = new Set();
    global.chrome = {
      storage: {
        sync: {
          get: vi.fn(async defaults => ({ ...defaults, ...stored })),
          set: vi.fn(async values => Object.assign(stored, values))
        },
        onChanged: {
          addListener: vi.fn(listener => listeners.add(listener)),
          removeListener: vi.fn(listener => listeners.delete(listener))
        }
      }
    };
  });

  it('sanitizes corrupted persisted values', async () => {
    stored = {
      enabled: 'yes',
      maxRetries: -50,
      retryDelay: 999999999,
      enableGemini: null
    };

    expect(await Settings.get()).toEqual({
      ...DEFAULT_SETTINGS,
      maxRetries: 1,
      retryDelay: 30000
    });
    expect(stored).toMatchObject({
      enabled: true,
      maxRetries: 1,
      retryDelay: 30000,
      enableGemini: true
    });
  });

  it.each([
    ['maxRetries', '', 1],
    ['maxRetries', 0, 1],
    ['maxRetries', -9, 1],
    ['maxRetries', 200000, 20],
    ['maxRetries', 'not-a-number', 5],
    ['retryDelay', '', 500],
    ['retryDelay', 0, 500],
    ['retryDelay', -1, 500],
    ['retryDelay', 999999999, 30000],
    ['retryDelay', 'not-a-number', 2000]
  ])('stores a safe %s value for input %j', async (key, input, expected) => {
    const result = await Settings.set({ [key]: input });
    expect(result[key]).toBe(expected);
    expect(stored[key]).toBe(expected);
  });

  it('does not coerce invalid boolean types into enabled settings', () => {
    expect(sanitizeSettings({ enabled: 'false', enableChatGPT: 0 })).toMatchObject({
      enabled: true,
      enableChatGPT: true
    });
  });

  it('returns an unsubscribe function for storage listeners', () => {
    const callback = vi.fn();
    const unsubscribe = Settings.onChange(callback);
    expect(listeners.size).toBe(1);

    const listener = [...listeners][0];
    listener({ maxRetries: { newValue: -100 } }, 'sync');
    expect(callback).toHaveBeenCalledWith({ maxRetries: 1 });

    unsubscribe();
    expect(listeners.size).toBe(0);
  });
});
