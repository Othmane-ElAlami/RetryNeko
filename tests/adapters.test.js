import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatGPTAdapter } from '../src/content/adapters/chatgpt-adapter.js';
import { GeminiAdapter } from '../src/content/adapters/gemini-adapter.js';

describe('ChatGPTAdapter', () => {
  let adapter;

  beforeEach(() => {
    adapter = new ChatGPTAdapter();
    document.body.innerHTML = '';
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('prefers a usable native retry over edit fallback and attachments', () => {
    document.body.innerHTML = `
      <div data-message-author-role="user"><div dir="auto">prompt</div><img src="blob:test"></div>
      <div data-message-author-role="assistant" data-message-id="a1">
        <div role="alert">Something went wrong</div>
        <button aria-label="Retry">Retry</button>
      </div>`;

    const response = adapter.getLatestAssistantResponse();
    expect(adapter.detectFailure(response)).toBe(true);
    expect(adapter.getRetryAction(response, { editFallback: true }).type).toBe('native');
  });

  it.each([
    '<img src="blob:test">',
    '<div data-testid="file-attachment">report.pdf</div>',
    '<div data-file-id="file-1">report.pdf</div>',
    '<button aria-label="Uploaded file report.pdf"></button>'
  ])('blocks edit fallback for attachment markup %s', attachment => {
    document.body.innerHTML = `
      <div data-message-author-role="user"><div dir="auto">keep attachment</div>${attachment}</div>
      <div data-message-author-role="assistant" data-message-id="a1"><div role="alert">Network error</div></div>`;

    expect(adapter.getRetryAction(adapter.getLatestAssistantResponse(), { editFallback: true })).toBeNull();
  });

  it('selects the user message immediately preceding the failed response', () => {
    document.body.innerHTML = `
      <div data-message-author-role="user" id="u1"><div dir="auto">old prompt</div></div>
      <div data-message-author-role="assistant" id="a1">old answer</div>
      <div data-message-author-role="user" id="u2"><div dir="auto">correct prompt</div></div>
      <div data-message-author-role="assistant" id="a2"><div role="alert">Network error</div></div>
      <div data-message-author-role="user" id="draft"><div dir="auto">unrelated draft</div></div>`;

    const action = adapter.getRetryAction(document.getElementById('a2'), { editFallback: true });
    expect(action.node.id).toBe('u2');
    expect(action.captureEditorText).toBe(true);
  });

  it('uses the stable conversation turn so Edit controls and the replacement editor stay in scope', () => {
    document.body.innerHTML = `
      <section data-testid="conversation-turn-1" id="turn">
        <div data-message-author-role="user" id="user">prompt</div>
        <button aria-label="Edit message">Edit</button>
      </section>
      <div data-message-author-role="assistant"><div role="alert">Network error</div></div>`;

    const action = adapter.getRetryAction(adapter.getLatestAssistantResponse(), { editFallback: true });
    expect(action.node.id).toBe('turn');
  });

  it('recognizes a detached content-block notice and targets the latest unattached user turn', () => {
    document.body.innerHTML = `
      <section data-testid="conversation-turn-1">
        <div data-message-author-role="user"><button aria-label="Walkthrough.md">Walkthrough.md</button></div>
      </section>
      <section data-testid="conversation-turn-2"><div data-message-author-role="assistant">Earlier answer</div></section>
      <section data-testid="conversation-turn-3" id="latest-user-turn">
        <div data-message-author-role="user">Hello ChatGPT</div>
        <button aria-label="Edit message">Edit</button>
      </section>
      <section data-testid="conversation-turn-4"><div data-message-author-role="assistant"></div></section>
      <div data-message-author-role="assistant" data-message-id="content-block">
        This content can’t be shown
        <span>Additional access information</span>
      </div>`;

    const response = adapter.getLatestAssistantResponse();
    const action = adapter.getRetryAction(response, { editFallback: true });

    expect(adapter.detectFailure(response)).toBe(true);
    expect(action?.type).toBe('edit-resubmit');
    expect(action?.node.id).toBe('latest-user-turn');
    expect(action?.captureEditorText).toBe(true);
  });

  it('defers multiline Unicode, emoji, quotes, and Markdown capture to the source editor', () => {
    const original = 'line one\n"quotes" – العربية 😺\n```js\nconst x = 1;\n```';
    const user = document.createElement('div');
    user.setAttribute('data-message-author-role', 'user');
    const text = document.createElement('div');
    text.setAttribute('data-user-message-copy', '');
    text.textContent = original;
    user.appendChild(text);
    const response = document.createElement('div');
    response.setAttribute('data-message-author-role', 'assistant');
    response.textContent = 'Network error';
    document.body.append(user, response);

    const action = adapter.getRetryAction(response, { editFallback: true });
    expect(action.captureEditorText).toBe(true);
    expect(action.text).toBeUndefined();
  });

  it('never clicks a delayed Edit control after automation is cancelled', async () => {
    vi.useFakeTimers();
    document.body.innerHTML = `
      <div data-message-author-role="user" id="user"><div dir="auto">prompt</div><button aria-label="Edit">Edit</button></div>`;
    const button = document.querySelector('button');
    const clickSpy = vi.spyOn(button, 'click');
    let allowed = true;

    const opening = adapter.openEditMode(document.getElementById('user'), () => allowed);
    allowed = false;
    await vi.advanceTimersByTimeAsync(100);

    expect(await opening).toBe(false);
    expect(clickSpy).not.toHaveBeenCalled();
  });

  it('requires a semantic submit control and returns exact editor text', () => {
    document.body.innerHTML = `
      <div data-message-author-role="user" id="user">
        <textarea>  exact text\n</textarea>
        <button aria-label="Copy">Copy</button>
        <button data-testid="send-button">Save & Submit</button>
      </div>`;

    const state = adapter.getEditorState(document.getElementById('user'));
    expect(state.text).toBe('  exact text\n');
    expect(state.submitBtn.dataset.testid).toBe('send-button');
  });

  it('recognizes structural error UI without depending on literal English text', () => {
    document.body.innerHTML = `
      <div data-message-author-role="user"><div dir="auto">prompt</div></div>
      <div data-message-author-role="assistant" id="answer"><div data-testid="generation-error">Erreur temporaire</div></div>`;
    expect(adapter.detectFailure(document.getElementById('answer'))).toBe(true);
  });

  it('does not use a Retry control from an older ChatGPT turn', () => {
    document.body.innerHTML = `
      <section data-testid="conversation-turn-1"><div data-message-author-role="assistant"><button aria-label="Retry">Retry</button></div></section>
      <section data-testid="conversation-turn-2"><div data-message-author-role="assistant"><div role="alert">Network error</div></div></section>`;
    expect(adapter.getRetryAction(adapter.getLatestAssistantResponse(), { editFallback: false })).toBeNull();
  });

  it('confirms a native retry only after generation actually starts', async () => {
    vi.useFakeTimers();
    document.body.innerHTML = `
      <div data-message-author-role="assistant" data-message-id="a1"><button aria-label="Retry">Retry</button></div>`;
    const button = document.querySelector('button');
    button.addEventListener('click', () => {
      const stop = document.createElement('button');
      stop.setAttribute('data-testid', 'stop-button');
      document.body.appendChild(stop);
    });

    const execution = adapter.executeRetry({ type: 'native', node: button });
    await vi.advanceTimersByTimeAsync(100);
    expect(await execution).toBe(true);
  });

  it('does not report an inert native click as a completed retry', async () => {
    vi.useFakeTimers();
    document.body.innerHTML = `
      <div data-message-author-role="assistant" data-message-id="a1"><button aria-label="Retry">Retry</button></div>`;
    const button = document.querySelector('button');

    const execution = adapter.executeRetry({ type: 'native', node: button });
    await vi.advanceTimersByTimeAsync(3000);
    expect(await execution).toBe(false);
  });
});

describe('GeminiAdapter', () => {
  let adapter;

  beforeEach(() => {
    adapter = new GeminiAdapter();
    document.body.innerHTML = '';
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('uses the response container so retry controls remain scoped to the model turn', () => {
    document.body.innerHTML = `
      <response-container id="response"><message-content>I can't generate that.</message-content><button aria-label="Redo">Redo</button></response-container>`;
    const response = adapter.getLatestAssistantResponse();
    expect(response.id).toBe('response');
    expect(adapter.detectFailure(response)).toBe(true);
    expect(adapter.getRetryAction(response).node.getAttribute('aria-label')).toBe('Redo');
  });

  it('recognizes capability refusals phrased without a leading first-person contraction', () => {
    document.body.innerHTML = `
      <response-container id="response"><message-content>My little hands can't reach out to flip your switch just yet.</message-content><button aria-label="Redo">Redo</button></response-container>`;
    const response = adapter.getLatestAssistantResponse();
    expect(adapter.detectFailure(response)).toBe(true);
    expect(adapter.getRetryAction(response)?.node.getAttribute('aria-label')).toBe('Redo');
  });

  it('accepts the engine action object and clicks Try again exactly once', async () => {
    document.body.innerHTML = `
      <response-container id="response"><div>Something went wrong</div><button aria-label="Redo">Redo</button></response-container>`;
    const redo = document.querySelector('[aria-label="Redo"]');
    const redoSpy = vi.spyOn(redo, 'click');
    redo.addEventListener('click', () => {
      const menuItem = document.createElement('button');
      menuItem.setAttribute('role', 'menuitem');
      menuItem.textContent = 'Try again';
      document.body.appendChild(menuItem);
    });
    const menuClick = vi.fn();
    document.body.addEventListener('click', event => {
      if (event.target.getAttribute?.('role') === 'menuitem') {
        menuClick();
        const stop = document.createElement('button');
        stop.setAttribute('aria-label', 'Stop response');
        document.body.appendChild(stop);
      }
    });

    const execution = adapter.executeRetry({ type: 'native', node: redo });
    await vi.advanceTimersByTimeAsync(100);

    expect(await execution).toBe(true);
    expect(redoSpy).toHaveBeenCalledTimes(1);
    expect(menuClick).toHaveBeenCalledTimes(1);
  });

  it('aborts menu selection after manual cancellation', async () => {
    document.body.innerHTML = `
      <response-container><div>Something went wrong</div><button aria-label="Redo">Redo</button></response-container>`;
    const redo = document.querySelector('button');
    let allowed = true;
    redo.addEventListener('click', () => { allowed = false; });

    const execution = adapter.executeRetry({ type: 'native', node: redo }, () => allowed);
    await vi.advanceTimersByTimeAsync(100);
    expect(await execution).toBe(false);
  });

  it('does not expose any edit-resubmit action', () => {
    document.body.innerHTML = `
      <response-container><div>Something went wrong</div></response-container>
      <div data-message-author-role="user"><button aria-label="Edit">Edit</button></div>`;
    expect(adapter.getRetryAction(adapter.getLatestAssistantResponse(), { editFallback: true })).toBeNull();
  });

  it('does not use a Redo control from an older Gemini response', () => {
    document.body.innerHTML = `
      <response-container><div>Old answer</div><button aria-label="Redo">Redo</button></response-container>
      <response-container><div role="alert">Something went wrong</div></response-container>`;
    expect(adapter.getRetryAction(adapter.getLatestAssistantResponse())).toBeNull();
  });

  it('does not report an inert Redo click as a completed retry', async () => {
    document.body.innerHTML = '<response-container><div>Something went wrong</div><button aria-label="Redo">Redo</button></response-container>';
    const redo = document.querySelector('button');
    const execution = adapter.executeRetry({ type: 'native', node: redo });
    await vi.advanceTimersByTimeAsync(3000);
    expect(await execution).toBe(false);
  });
});
