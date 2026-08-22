import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BaseAdapter } from '../src/content/adapters/base-adapter.js';
import { RetryEngine, STATES } from '../src/content/retry-engine.js';

describe('RetryEngine lifecycle, races, and counters', () => {
  let adapter;
  let engine;
  let response;
  let retryButton;
  let notifications;
  let settingsListeners;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    document.body.innerHTML = '';
    settingsListeners = new Set();

    global.chrome = {
      storage: {
        sync: {
          get: vi.fn().mockResolvedValue({
            enabled: true,
            maxRetries: 3,
            retryDelay: 2000,
            enableChatGPT: true,
            enableGemini: true,
            editFallback: true,
            showNotifications: true
          }),
          set: vi.fn().mockResolvedValue()
        },
        local: {
          get: vi.fn().mockResolvedValue({ stats: { chatgpt: 0, gemini: 0 } }),
          set: vi.fn().mockResolvedValue()
        },
        onChanged: {
          addListener: vi.fn(listener => settingsListeners.add(listener)),
          removeListener: vi.fn(listener => settingsListeners.delete(listener))
        }
      },
      runtime: {
        sendMessage: vi.fn().mockResolvedValue({ stats: { chatgpt: 1, gemini: 0 } })
      }
    };

    response = document.createElement('div');
    response.textContent = 'failed';
    retryButton = document.createElement('button');
    document.body.append(response, retryButton);

    adapter = new BaseAdapter();
    adapter.name = 'ChatGPT';
    adapter.getLatestAssistantResponse = vi.fn(() => response);
    adapter.getResponseFingerprint = vi.fn(() => 'same-response');
    adapter.detectFailure = vi.fn(() => true);
    adapter.isGenerating = vi.fn(() => false);
    adapter.getRetryAction = vi.fn(() => ({ type: 'native', node: retryButton }));
    notifications = { show: vi.fn() };
    engine = new RetryEngine(adapter, notifications);
  });

  afterEach(() => {
    engine.stop();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  async function start() {
    await engine.start();
  }

  function changeSettings(changes) {
    for (const listener of settingsListeners) {
      listener(Object.fromEntries(Object.entries(changes).map(([key, value]) => [key, { newValue: value }])), 'sync');
    }
  }

  it('cancels a pending retry immediately when the site toggle is disabled', async () => {
    await start();
    await engine._processDOM();
    expect(engine.state).toBe(STATES.WAITING_TO_RETRY);
    const clickSpy = vi.spyOn(retryButton, 'click');

    changeSettings({ enableChatGPT: false });
    expect(engine.state).toBe(STATES.PAUSED);
    expect(engine.getDiagnostics().activeTimers.retry).toBe(false);
    await vi.runAllTimersAsync();

    expect(clickSpy).not.toHaveBeenCalled();
    expect(engine.retryCount).toBe(0);
  });

  it('cancels a pending retry immediately when the master toggle is disabled', async () => {
    await start();
    await engine._processDOM();
    const clickSpy = vi.spyOn(retryButton, 'click');

    changeSettings({ enabled: false });
    await vi.runAllTimersAsync();

    expect(engine.state).toBe(STATES.PAUSED);
    expect(clickSpy).not.toHaveBeenCalled();
    expect(engine.retryCount).toBe(0);
  });

  it('does not retry a different response after navigation or a turn change', async () => {
    await start();
    await engine._processDOM();
    const clickSpy = vi.spyOn(retryButton, 'click');
    adapter.getResponseFingerprint.mockReturnValue('different-response');

    await vi.advanceTimersByTimeAsync(2000);

    expect(clickSpy).not.toHaveBeenCalled();
    expect(engine.state).toBe(STATES.IDLE);
  });

  it('reset cancels the final edit submit timer', async () => {
    const submitButton = document.createElement('button');
    document.body.appendChild(submitButton);
    adapter.getRetryAction.mockReturnValue({ type: 'edit-resubmit', node: response, text: 'exact' });
    adapter.openEditMode = vi.fn().mockResolvedValue(true);
    adapter.getEditorState = vi.fn().mockReturnValue(null);
    await start();
    await engine._processDOM();
    await vi.advanceTimersByTimeAsync(2000);
    expect(engine.state).toBe(STATES.OPENING_EDIT);

    adapter.getEditorState.mockReturnValue({ text: 'exact', submitBtn: submitButton });
    const submitSpy = vi.spyOn(submitButton, 'click');
    await engine._processDOM();
    expect(engine.state).toBe(STATES.RESUBMITTING);

    engine.resetState();
    await vi.runAllTimersAsync();

    expect(submitSpy).not.toHaveBeenCalled();
    expect(engine.retryCount).toBe(0);
    expect(engine.state).toBe(STATES.IDLE);
    expect(Object.values(engine.getDiagnostics().activeTimers).every(value => !value)).toBe(true);
  });

  it('increments attempts, stats, and notifications only after edit resubmission actually clicks', async () => {
    const submitButton = document.createElement('button');
    document.body.appendChild(submitButton);
    adapter.getRetryAction.mockReturnValue({ type: 'edit-resubmit', node: response, text: 'exact' });
    adapter.openEditMode = vi.fn().mockResolvedValue(true);
    adapter.getEditorState = vi.fn().mockReturnValue(null);
    await start();
    await engine._processDOM();
    await vi.advanceTimersByTimeAsync(2000);

    expect(engine.retryCount).toBe(0);
    expect(chrome.runtime.sendMessage).not.toHaveBeenCalled();
    expect(notifications.show).not.toHaveBeenCalled();

    adapter.getEditorState.mockReturnValue({ text: 'exact', submitBtn: submitButton });
    await engine._processDOM();
    await vi.advanceTimersByTimeAsync(100);

    expect(engine.retryCount).toBe(1);
    expect(chrome.runtime.sendMessage).toHaveBeenCalledTimes(1);
    expect(notifications.show).toHaveBeenCalledTimes(1);
  });

  it('captures Markdown source from the Edit editor and aborts if it changes before submit', async () => {
    const submitButton = document.createElement('button');
    document.body.appendChild(submitButton);
    const source = 'line one\n```js\nconst x = 1;\n```\nالعربية 😺';
    adapter.getRetryAction.mockReturnValue({ type: 'edit-resubmit', node: response, captureEditorText: true });
    adapter.openEditMode = vi.fn().mockResolvedValue(true);
    adapter.getEditorState = vi.fn().mockReturnValue(null);
    await start();
    await engine._processDOM();
    await vi.advanceTimersByTimeAsync(2000);

    adapter.getEditorState.mockReturnValue({ text: source, submitBtn: submitButton });
    const submitSpy = vi.spyOn(submitButton, 'click');
    await engine._processDOM();
    expect(engine.originalText).toBe(source);
    expect(engine.state).toBe(STATES.RESUBMITTING);

    adapter.getEditorState.mockReturnValue({ text: `${source} changed`, submitBtn: submitButton });
    await vi.advanceTimersByTimeAsync(100);

    expect(submitSpy).not.toHaveBeenCalled();
    expect(engine.state).toBe(STATES.IDLE);
    expect(engine.retryCount).toBe(0);
  });

  it('stops exactly at the maximum across failures that reuse the same DOM node', async () => {
    engine.settings = null;
    await start();
    engine.settings.maxRetries = 3;
    const clickSpy = vi.spyOn(retryButton, 'click');

    for (let attempt = 1; attempt <= 3; attempt++) {
      adapter.detectFailure.mockReturnValue(true);
      adapter.isGenerating.mockReturnValue(false);
      await engine._processDOM();
      await vi.advanceTimersByTimeAsync(2000);
      expect(engine.retryCount).toBe(attempt);

      adapter.detectFailure.mockReturnValue(false);
      adapter.isGenerating.mockReturnValue(true);
      await engine._processDOM();
      expect(engine.state).toBe(STATES.GENERATING);
    }

    adapter.detectFailure.mockReturnValue(true);
    adapter.isGenerating.mockReturnValue(false);
    await engine._processDOM();

    expect(engine.state).toBe(STATES.MAX_RETRIES_REACHED);
    expect(clickSpy).toHaveBeenCalledTimes(3);
  });

  it('does not flicker to idle while a retried failure is rebuilding its action control', async () => {
    await start();
    engine.state = STATES.GENERATING;
    engine.retryCount = 1;
    adapter.getRetryAction.mockReturnValue(null);

    await engine._processDOM();

    expect(engine.state).toBe(STATES.GENERATING);
    expect(engine.retryCount).toBe(1);
  });

  it('a new manual generation clears an exhausted retry cycle', async () => {
    await start();
    engine.retryCount = 3;
    engine.state = STATES.MAX_RETRIES_REACHED;
    adapter.detectFailure.mockReturnValue(false);
    adapter.isGenerating.mockReturnValue(true);

    await engine._processDOM();

    expect(engine.retryCount).toBe(0);
    expect(engine.state).toBe(STATES.GENERATING);
  });

  it('respects an intentional Stop action and suppresses its resulting failure', async () => {
    await start();
    engine.state = STATES.GENERATING;
    adapter.isStopAction = vi.fn(() => true);
    engine._userInteractionHandler({ isTrusted: true, type: 'click', target: retryButton });
    expect(engine.state).toBe(STATES.IDLE);

    await engine._processDOM();
    await vi.runAllTimersAsync();

    expect(engine.retryCount).toBe(0);
    expect(engine.state).toBe(STATES.IDLE);
  });

  it('removes its storage and user-interaction listeners on stop', async () => {
    await start();
    expect(settingsListeners.size).toBe(1);
    engine.stop();
    expect(settingsListeners.size).toBe(0);
    expect(engine.started).toBe(false);
  });
});
