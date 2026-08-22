import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { STATES, RetryEngine } from '../src/content/retry-engine.js';
import { ChatGPTAdapter } from '../src/content/adapters/chatgpt-adapter.js';

describe('Regression Tests: ChatGPT Live Bug', () => {
    let engine;
    let adapter;
    
    beforeEach(() => {
        document.body.innerHTML = '';
        adapter = new ChatGPTAdapter();
        engine = new RetryEngine(adapter, { show: vi.fn() });
        engine.settings = { enabled: true, maxRetries: 5, retryDelay: 50, editFallback: true };
        vi.useFakeTimers();
    });

    afterEach(() => {
        engine.stop();
        vi.restoreAllMocks();
    });

    it('isGenerating = true AND native Retry exists -> Retry wins', async () => {
        document.body.innerHTML = `
            <div data-message-author-role="assistant" data-message-id="123">
                <div class="text-red-500">Error</div>
                Failed output.
                <button data-testid="stop-button">Stop generating</button>
            </div>
            <button aria-label="Regenerate">Regenerate</button>
        `;
        
        await engine._processDOM();
        
        expect(engine.state).toBe(STATES.WAITING_TO_RETRY);
        
        // Execute retry
        vi.runAllTimers();
        expect(engine.state).toBe(STATES.RETRYING);
    });

    it('Explicit ChatGPT failure text + Retry button + stale Stop button -> Failure wins', async () => {
        document.body.innerHTML = `
            <div data-message-author-role="user">
                <p>Test prompt</p>
                <div class="text-red-500">Something went wrong. Please try again.</div>
                <button>Retry</button>
            </div>
            <div data-message-author-role="assistant" data-message-id="124">
                <button data-testid="stop-button">Stop</button>
            </div>
        `;
        
        await engine._processDOM();
        
        expect(engine.state).toBe(STATES.WAITING_TO_RETRY);
        vi.runAllTimers();
        expect(engine.state).toBe(STATES.RETRYING);
    });

    it('Genuine active generation with no failure -> GENERATING', async () => {
        document.body.innerHTML = `
            <div data-message-author-role="assistant" data-message-id="125">
                Valid generation.
                <button data-testid="stop-button">Stop generating</button>
            </div>
        `;
        
        await engine._processDOM();
        expect(engine.state).toBe(STATES.GENERATING);
    });

    it('Native Retry disappears -> edit-resubmit fallback can activate', async () => {
        document.body.innerHTML = `
            <div data-message-author-role="user">
                <div dir="auto">Original prompt</div>
            </div>
            <div data-message-author-role="assistant" data-message-id="126">
                <div class="text-red-500">Network error.</div>
            </div>
        `;
        
        await engine._processDOM();
        
        expect(engine.state).toBe(STATES.WAITING_TO_RETRY);
        vi.runAllTimers();
        expect(engine.state).toBe(STATES.OPENING_EDIT);
    });

    it('MutationObserver fires repeatedly before DOM changes -> only one retry click occurs', async () => {
        document.body.innerHTML = `
            <div data-message-author-role="assistant" data-message-id="127">
                <div class="text-red-500">Error</div>
                <button aria-label="Retry">Retry</button>
            </div>
        `;
        
        let clickCount = 0;
        document.querySelector('button').addEventListener('click', () => clickCount++);
        
        await engine._processDOM();
        await engine._processDOM();
        await engine._processDOM();
        
        vi.runAllTimers();
        
        await engine._processDOM();
        
        expect(clickCount).toBe(1);
    });

    it('New generation starts while stale failed DOM temporarily remains -> no duplicate retry', async () => {
        document.body.innerHTML = `
            <div data-message-author-role="assistant" data-message-id="128">
                <div class="text-red-500">Error</div>
                <button aria-label="Retry">Retry</button>
            </div>
        `;
        
        await engine._processDOM(); // schedules retry
        vi.runAllTimers(); // executes retry -> RESUBMITTING

        // Simulate new generation starting
        document.body.innerHTML = `
            <div data-message-author-role="assistant" data-message-id="129">
                <button data-testid="stop-button">Stop generating</button>
            </div>
        `;
        
        await engine._processDOM(); // should see new FP and transition to GENERATING
        
        expect(engine.state).toBe(STATES.GENERATING);
    });
});
