import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { RetryEngine, STATES } from '../src/content/retry-engine.js';
import { BaseAdapter } from '../src/content/adapters/base-adapter.js';

describe('RetryEngine Comprehensive Tests', () => {
  let engine;
  let mockAdapter;
  let mockNotifications;
  let stateChanges = [];

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    stateChanges = [];
    
    global.chrome = {
      storage: {
        sync: {
          get: vi.fn().mockResolvedValue({ enabled: true, maxRetries: 3, retryDelay: 1000 }),
          set: vi.fn()
        },
        onChanged: {
          addListener: vi.fn(),
          removeListener: vi.fn()
        },
        local: {
          get: vi.fn().mockResolvedValue({ stats: { chatgpt: 0, gemini: 0 } }),
          set: vi.fn().mockResolvedValue()
        }
      },
      runtime: {
        sendMessage: vi.fn().mockResolvedValue({ stats: { chatgpt: 1, gemini: 0 } })
      }
    };

    mockAdapter = new BaseAdapter();
    mockAdapter.name = 'ChatGPT';
    mockAdapter.getConversationRoot = vi.fn().mockReturnValue(document.body);
    mockAdapter.isGenerating = vi.fn().mockReturnValue(false);
    mockAdapter.getLatestAssistantResponse = vi.fn().mockReturnValue(document.createElement('div'));
    mockAdapter.detectFailure = vi.fn().mockReturnValue(false);
    mockAdapter.getRetryAction = vi.fn().mockReturnValue(null);
    mockAdapter.getResponseFingerprint = vi.fn().mockReturnValue('mock-fp-1');

    mockNotifications = { show: vi.fn() };

    engine = new RetryEngine(mockAdapter, mockNotifications);
  });

  afterEach(() => {
    engine.stop();
    vi.clearAllTimers();
  });

  it('should initialize correctly', async () => {
    await engine.start((state) => stateChanges.push(state));
    expect(engine.state).toBe(STATES.IDLE);
  });

  it('recognizes generation before the assistant response node is mounted', async () => {
    mockAdapter.getLatestAssistantResponse.mockReturnValue(null);
    mockAdapter.isGenerating.mockReturnValue(true);

    await engine.start((state) => stateChanges.push(state));

    expect(engine.state).toBe(STATES.GENERATING);
    expect(stateChanges).toContain(STATES.GENERATING);
  });

  it('returns to idle when generation ends with an empty assistant response', async () => {
    const responseNode = document.createElement('div');
    mockAdapter.getLatestAssistantResponse.mockReturnValue(responseNode);
    mockAdapter.isGenerating.mockReturnValue(true);
    await engine.start();
    expect(engine.state).toBe(STATES.GENERATING);

    mockAdapter.isGenerating.mockReturnValue(false);
    await engine._processDOM();

    expect(engine.state).toBe(STATES.IDLE);
    expect(engine.retryCount).toBe(0);
  });

  it('should handle timer cancellation (manual interaction)', async () => {
    await engine.start((state) => stateChanges.push(state));
    
    const responseNode = document.createElement('div');
    const buttonNode = document.createElement('button');
    document.body.appendChild(responseNode);
    document.body.appendChild(buttonNode);
    
    mockAdapter.getLatestAssistantResponse.mockReturnValue(responseNode);
    mockAdapter.detectFailure.mockReturnValue(true);
    mockAdapter.getRetryAction.mockReturnValue({ type: 'native', node: buttonNode });
    mockAdapter.getResponseFingerprint.mockReturnValue('fp-failure-1');

    await engine._processDOM();
    expect(engine.state).toBe(STATES.WAITING_TO_RETRY);
    
    // Simulate user interaction (capture phase)
    const event = new MouseEvent('click', { bubbles: true, cancelable: true });
    // Workaround for JSDOM
    engine._userInteractionHandler({ type: 'click', isTrusted: true });

    expect(engine.state).toBe(STATES.IDLE);
    
    // Fast-forward, it should not click
    const clickSpy = vi.spyOn(buttonNode, 'click');
    await vi.runAllTimersAsync();
    await engine._processDOM();
    await vi.runAllTimersAsync();
    expect(clickSpy).not.toHaveBeenCalled();
    expect(engine.state).toBe(STATES.IDLE);
  });

  it('should not double-click on duplicate mutations (debounce/cooldown)', async () => {
    await engine.start((state) => stateChanges.push(state));
    
    const responseNode = document.createElement('div');
    const buttonNode = document.createElement('button');
    document.body.appendChild(responseNode);
    document.body.appendChild(buttonNode);

    mockAdapter.getLatestAssistantResponse.mockReturnValue(responseNode);
    mockAdapter.detectFailure.mockReturnValue(true);
    mockAdapter.getRetryAction.mockReturnValue({ type: 'native', node: buttonNode });
    mockAdapter.getResponseFingerprint.mockReturnValue('fp-failure-1');

    // Trigger processDOM twice rapidly
    engine._processDOM();
    engine._processDOM();

    expect(engine.state).toBe(STATES.WAITING_TO_RETRY);
    
    const clickSpy = vi.spyOn(buttonNode, 'click');
    // Ensure Date.now returns something > 0
    vi.setSystemTime(1000); 
    await vi.runAllTimersAsync();

    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(engine.retryCount).toBe(1);
  });

  it('should reset success on fingerprint change and no failure', async () => {
    await engine.start((state) => stateChanges.push(state));
    engine.retryCount = 2;
    engine.state = STATES.GENERATING; // Need to be in GENERATING for SUCCESS to trigger
    
    const responseNode = document.createElement('div');
    responseNode.textContent = "Success text!"; // Need text to trigger hasContent
    mockAdapter.getLatestAssistantResponse.mockReturnValue(responseNode);
    mockAdapter.detectFailure.mockReturnValue(false);
    mockAdapter.getResponseFingerprint.mockReturnValue('new-fp-success');
    
    await engine._processDOM();
    
    expect(engine.retryCount).toBe(0);
    expect(engine.state).toBe(STATES.SUCCESS);
  });

  it('should stop automation at max retries', async () => {
    await engine.start((state) => stateChanges.push(state));
    engine.settings.maxRetries = 2;
    engine.retryCount = 2;
    
    const responseNode = document.createElement('div');
    const buttonNode = document.createElement('button');
    document.body.appendChild(responseNode);
    document.body.appendChild(buttonNode);

    mockAdapter.getLatestAssistantResponse.mockReturnValue(responseNode);
    mockAdapter.detectFailure.mockReturnValue(true);
    mockAdapter.getRetryAction.mockReturnValue({ type: 'native', node: buttonNode });
    mockAdapter.getResponseFingerprint.mockReturnValue('fp-failure-2');

    await engine._processDOM();
    
    expect(engine.state).toBe(STATES.MAX_RETRIES_REACHED);
    const clickSpy = vi.spyOn(buttonNode, 'click');
    vi.runAllTimers();
    expect(clickSpy).not.toHaveBeenCalled();
  });

  it('should handle edit-resubmit strategy', async () => {
    await engine.start((state) => stateChanges.push(state));
    
    const responseNode = document.createElement('div');
    const userMsgNode = document.createElement('div');
    const submitBtn = document.createElement('button');
    document.body.appendChild(responseNode);
    document.body.appendChild(userMsgNode);
    document.body.appendChild(submitBtn);
    
    mockAdapter.getLatestAssistantResponse.mockReturnValue(responseNode);
    mockAdapter.detectFailure.mockReturnValue(true);
    mockAdapter.getRetryAction.mockReturnValue({ type: 'edit-resubmit', node: userMsgNode, text: 'Hello' });
    mockAdapter.getResponseFingerprint.mockReturnValue('fp-failure-edit');
    
    mockAdapter.openEditMode = vi.fn().mockResolvedValue(true);
    mockAdapter.getEditorState = vi.fn().mockReturnValue(null);
    
    await engine._processDOM();
    expect(engine.state).toBe(STATES.WAITING_TO_RETRY);
    
    await vi.advanceTimersByTimeAsync(2000); // trigger executeRetry
    
    expect(engine.state).toBe(STATES.OPENING_EDIT);
    expect(mockAdapter.openEditMode).toHaveBeenCalledWith(userMsgNode, expect.any(Function));
    
    const clickSpy = vi.spyOn(submitBtn, 'click');
    mockAdapter.getEditorState.mockReturnValue({ text: 'Hello', submitBtn: submitBtn });
    await engine._processDOM();
    expect(engine.state).toBe(STATES.RESUBMITTING);
    await vi.advanceTimersByTimeAsync(200); // wait for final submit
    
    expect(clickSpy).toHaveBeenCalled();
    expect(engine.state).toBe(STATES.RETRYING);
  });
});
