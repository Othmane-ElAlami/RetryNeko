import { BaseAdapter } from './base-adapter.js';

const MESSAGE_SELECTOR = '[data-message-author-role], [data-message-role]';
const ASSISTANT_SELECTOR = '[data-message-author-role="assistant"], [data-message-role="assistant"]';
const USER_SELECTOR = '[data-message-author-role="user"], [data-message-role="user"]';
const FAILURE_SIGNATURES = [
  'may violate our guardrails',
  'violate our content policies',
  'image generation failed',
  'something went wrong',
  'network error',
  'there was an error generating',
  'failed to generate',
  "this content can't be shown",
  'this content can’t be shown',
  'this content cannot be shown'
];

export class ChatGPTAdapter extends BaseAdapter {
  constructor() {
    super();
    this.name = 'ChatGPT';
  }

  isSupported() {
    return ['chatgpt.com', 'chat.openai.com'].includes(window.location.hostname);
  }

  getConversationRoot() {
    return document.querySelector('main') || document.body;
  }

  getLatestAssistantResponse() {
    const messages = Array.from(document.querySelectorAll(ASSISTANT_SELECTOR));
    return messages.at(-1) || null;
  }

  isGenerating() {
    const stopButtons = Array.from(document.querySelectorAll(
      '[data-testid="stop-button"], button[aria-label*="Stop generating" i], button[aria-label*="Stop response" i]'
    ));
    if (stopButtons.some(button => this.isUsableElement(button))) return true;

    const latest = this.getLatestAssistantResponse();
    if (latest?.matches('.result-streaming') || latest?.querySelector('.result-streaming')) return true;

    const sendButton = document.querySelector('[data-testid="send-button"]');
    return !!sendButton?.querySelector('svg path[d*="M3 3h18v18H3z"]');
  }

  isStopAction(target) {
    const button = target?.closest?.('button');
    if (!button) return false;
    const label = `${button.getAttribute('data-testid') || ''} ${button.getAttribute('aria-label') || ''}`.toLowerCase();
    return label.includes('stop-button') || label.includes('stop generating') || label.includes('stop response');
  }

  detectFailure(responseNode) {
    if (document.body.getAttribute('data-test-force-failure') === 'true') return true;

    const recentMessages = Array.from(document.querySelectorAll(MESSAGE_SELECTOR)).slice(-2);
    const scopes = new Set([responseNode, ...recentMessages]);
    for (const message of recentMessages) {
      const turn = message?.closest('article, [data-testid^="conversation-turn"], [data-message-id]');
      if (turn) scopes.add(turn);
    }

    for (const scope of scopes) {
      if (!scope) continue;
      const text = (scope.textContent || '').toLowerCase();
      if (FAILURE_SIGNATURES.some(signature => text.includes(signature))) return true;

      const structuralError = scope.querySelector?.(
        '[role="alert"], [data-testid*="error" i], [aria-live="assertive"], .text-token-text-error, .text-red-500, .text-red-400'
      );
      if (structuralError && this.isUsableElement(structuralError)) return true;
    }

    return false;
  }

  getRetryAction(responseNode, settings) {
    if (!responseNode) return null;

    const nativeButton = this._findNativeRetryButton(responseNode);
    if (nativeButton) return { type: 'native', node: nativeButton };

    if (!settings?.editFallback) return null;

    const userMessage = this._getPrecedingUserMessage(responseNode);
    if (!userMessage || this._hasAttachments(userMessage)) return null;

    const editTarget = userMessage.closest('[data-testid^="conversation-turn"]') || userMessage;
    return { type: 'edit-resubmit', node: editTarget, captureEditorText: true };
  }

  _findNativeRetryButton(responseNode) {
    const isRetryButton = button => {
      if (!this.isUsableElement(button)) return false;
      const testId = (button.getAttribute('data-testid') || '').toLowerCase();
      const label = (button.getAttribute('aria-label') || button.getAttribute('title') || button.textContent || '').toLowerCase().trim();
      return testId.includes('retry') || testId.includes('regenerate') ||
        /^(retry|regenerate|try again|redo)(\b|$)/i.test(label);
    };

    const localScope = responseNode.closest('[data-testid^="conversation-turn"], article') || responseNode.parentElement || responseNode;
    const localButton = Array.from(localScope.querySelectorAll('button, [role="button"]')).find(isRetryButton);
    return localButton || null;
  }

  _getPrecedingUserMessage(responseNode) {
    const messages = Array.from(document.querySelectorAll(MESSAGE_SELECTOR));
    let responseIndex = messages.findIndex(message => message === responseNode || message.contains(responseNode));
    if (responseIndex < 0) responseIndex = messages.length;

    for (let index = responseIndex - 1; index >= 0; index--) {
      const role = messages[index].getAttribute('data-message-author-role') || messages[index].getAttribute('data-message-role');
      if (role === 'user') return messages[index];
    }
    return Array.from(document.querySelectorAll(USER_SELECTOR)).at(-1) || null;
  }

  _hasAttachments(userMessage) {
    return !!userMessage.querySelector([
      'img',
      'video',
      'audio',
      '[data-testid*="attachment" i]',
      '[data-testid*="file" i]',
      '[data-attachment-id]',
      '[data-file-id]',
      '[class*="attachment" i]',
      '[class*="file-preview" i]',
      '[aria-label*="attachment" i]',
      '[aria-label*="uploaded file" i]',
      '[aria-label*="file" i]',
      'a[href*="/files/"]',
      'a[download]'
    ].join(','));
  }

  async openEditMode(userMessage, isStillAllowed = () => true) {
    const events = ['pointerenter', 'pointerover', 'mouseenter', 'mouseover', 'mousemove'];
    for (const type of events) {
      const EventCtor = type.startsWith('pointer') && typeof PointerEvent !== 'undefined' ? PointerEvent : MouseEvent;
      userMessage.dispatchEvent(new EventCtor(type, { bubbles: true, cancelable: true, pointerType: 'mouse' }));
    }

    await new Promise(resolve => setTimeout(resolve, 100));
    if (!isStillAllowed()) return false;

    const editButton = Array.from(userMessage.querySelectorAll('button, [role="button"]')).find(button => {
      if (!this.isUsableElement(button)) return false;
      const label = `${button.getAttribute('aria-label') || ''} ${button.getAttribute('title') || ''} ${button.textContent || ''}`.toLowerCase();
      return /(^|\s)edit(\s|$)/.test(label) && !label.includes('more actions');
    });

    if (!editButton || !isStillAllowed()) return false;
    editButton.click();
    return true;
  }

  getEditorState(userMessage) {
    const editor = userMessage.querySelector('textarea, [contenteditable="true"]');
    if (!editor) return null;

    const text = editor.tagName.toLowerCase() === 'textarea'
      ? editor.value
      : (editor.innerText ?? editor.textContent ?? '');

    const submitButton = Array.from(userMessage.querySelectorAll('button')).find(button => {
      if (!this.isUsableElement(button)) return false;
      const testId = (button.getAttribute('data-testid') || '').toLowerCase();
      const label = `${button.getAttribute('aria-label') || ''} ${button.textContent || ''}`.toLowerCase();
      return testId.includes('send') || /\b(send|submit|save)\b/.test(label);
    });

    if (!submitButton) return null;
    return { text, submitBtn: submitButton };
  }

  async executeRetry(action, isStillAllowed = () => true) {
    if (action?.type !== 'native' || !this.isUsableElement(action.node) || !isStillAllowed()) return false;
    const previousResponse = this.getLatestAssistantResponse();
    const previousFingerprint = this.getResponseFingerprint(previousResponse);
    action.node.click();

    for (let attempt = 0; attempt < 30; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 100));
      if (!isStillAllowed()) return false;
      if (this.isGenerating()) return true;

      const latestResponse = this.getLatestAssistantResponse();
      const latestFingerprint = this.getResponseFingerprint(latestResponse);
      if (latestResponse && (latestResponse !== previousResponse || latestFingerprint !== previousFingerprint)) {
        return true;
      }
    }
    return false;
  }

  getResponseFingerprint(responseNode) {
    if (!responseNode) return null;
    return responseNode.getAttribute('data-message-id') || super.getResponseFingerprint(responseNode);
  }
}
