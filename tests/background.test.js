import { describe, expect, it, vi } from 'vitest';

describe('Background statistics serialization', () => {
  it('does not lose simultaneous increments from different tabs', async () => {
    vi.resetModules();
    let runtimeListener;
    let storedStats = { chatgpt: 0, gemini: 0 };
    global.chrome = {
      runtime: {
        onMessage: { addListener: vi.fn(listener => { runtimeListener = listener; }) }
      },
      storage: {
        local: {
          get: vi.fn(async () => ({ stats: { ...storedStats } })),
          set: vi.fn(async ({ stats }) => { storedStats = { ...stats }; })
        }
      },
      tabs: {
        onRemoved: { addListener: vi.fn() },
        onActivated: { addListener: vi.fn() }
      },
      action: {
        setBadgeText: vi.fn().mockResolvedValue(),
        setBadgeBackgroundColor: vi.fn().mockResolvedValue(),
        setIcon: vi.fn().mockResolvedValue()
      }
    };

    await import('../src/background/background.js');
    const increment = platform => new Promise(resolve => {
      expect(runtimeListener({ type: 'INCREMENT_STAT', platform }, { tab: { id: Math.random() } }, resolve)).toBe(true);
    });

    const [first, second] = await Promise.all([increment('chatgpt'), increment('chatgpt')]);

    expect(first.stats.chatgpt).toBe(1);
    expect(second.stats.chatgpt).toBe(2);
    expect(storedStats.chatgpt).toBe(2);
  });
});
