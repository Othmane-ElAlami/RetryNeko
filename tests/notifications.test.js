import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Notifications } from '../src/content/notifications.js';

describe('Notifications cleanup', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    document.head.innerHTML = '';
    document.body.innerHTML = '';
    global.requestAnimationFrame = callback => callback();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('renders text safely and removes toasts and timers', async () => {
    const notifications = new Notifications();
    notifications.show('<img src=x onerror=alert(1)>', 1000);

    expect(document.querySelectorAll('.retryneko-toast')).toHaveLength(1);
    expect(document.querySelector('.retryneko-toast').textContent).toContain('<img src=x');
    expect(document.querySelector('.retryneko-toast img')).toBeNull();

    await vi.advanceTimersByTimeAsync(1300);
    expect(document.querySelectorAll('.retryneko-toast')).toHaveLength(0);

    notifications.show('second');
    notifications.stop();
    await vi.runAllTimersAsync();
    expect(document.getElementById('retryneko-notification-container')).toBeNull();
    expect(document.getElementById('retryneko-styles')).toBeNull();
  });
});
