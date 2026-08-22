import { BaseAdapter } from './base-adapter.js';

const FAILURE_SIGNATURES = [
  'i cannot fulfill this request',
  'i am unable to generate',
  'safety guidelines strictly prohibit',
  'something went wrong',
  'network error',
  'failed to generate',
  "i can't ",
  'i cannot ',
  "i'm unable to ",
  'i am unable to '
];

const CAPABILITY_FAILURE = /(?:\b(?:can't|cannot|unable to)\b.{0,120}\b(?:physically|reach|interact|access|perform|connect|control)\b|\b(?:physically|reach|interact|access|perform|connect|control)\b.{0,120}\b(?:can't|cannot|unable)\b)/i;

export class GeminiAdapter extends BaseAdapter {
  constructor() {
    super();
    this.name = 'Gemini';
  }

  isSupported() {
    return window.location.hostname === 'gemini.google.com';
  }

  getConversationRoot() {
    return document.querySelector('chat-window, message-list, .chat-history, main') || document.body;
  }

  getLatestAssistantResponse() {
    const preferredSelectors = ['response-container', '[data-author-role="model"]', '.model-response', 'message-content:not([is-user])'];
    for (const selector of preferredSelectors) {
      const responses = Array.from(document.querySelectorAll(selector));
      if (responses.length > 0) return responses.at(-1);
    }

    const bubbles = Array.from(document.querySelectorAll('.message-bubble, .chat-bubble, [role="article"]'));
    return bubbles.at(-1) || null;
  }

  isGenerating() {
    const stopButtons = Array.from(document.querySelectorAll('button[aria-label*="Stop" i]'));
    if (stopButtons.some(button => this.isUsableElement(button))) return true;

    return Array.from(document.querySelectorAll('mat-spinner, .gmat-mdc-circular-progress, [role="progressbar"]'))
      .some(loader => this.isUsableElement(loader));
  }

  isStopAction(target) {
    const button = target?.closest?.('button');
    return !!button && /stop/i.test(button.getAttribute('aria-label') || '');
  }

  detectFailure(responseNode) {
    if (!responseNode) return false;
    const text = (responseNode.textContent || '').toLowerCase();
    if (FAILURE_SIGNATURES.some(signature => text.includes(signature)) || CAPABILITY_FAILURE.test(text)) return true;

    const structuralError = responseNode.querySelector('[role="alert"], [aria-live="assertive"], [class*="error" i]');
    return !!structuralError && this.isUsableElement(structuralError);
  }

  getRetryAction(responseNode) {
    if (!responseNode) return null;

    const isRedoButton = button => {
      if (!this.isUsableElement(button)) return false;
      const testId = (button.getAttribute('data-test-id') || button.getAttribute('data-testid') || '').toLowerCase();
      const label = (button.getAttribute('aria-label') || button.getAttribute('title') || button.textContent || '').toLowerCase();
      return testId.includes('redo') || /\b(redo|retry|regenerate)\b/.test(label);
    };

    const localButton = Array.from(responseNode.querySelectorAll('button, [role="button"]')).find(isRedoButton);
    return localButton ? { type: 'native', node: localButton } : null;
  }

  async executeRetry(action, isStillAllowed = () => true) {
    if (action?.type !== 'native' || !this.isUsableElement(action.node) || !isStillAllowed()) return false;

    const previousResponse = this.getLatestAssistantResponse();
    const previousFingerprint = this.getResponseFingerprint(previousResponse);
    let menuClicked = false;
    action.node.click();
    for (let attempt = 0; attempt < 30; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 100));
      if (!isStillAllowed()) return false;

      if (!menuClicked) {
        const menuItem = Array.from(document.querySelectorAll(
          'button[role="menuitem"], [role="menuitem"], .mat-mdc-menu-item'
        )).find(item => {
          if (!this.isUsableElement(item)) return false;
          const label = (item.textContent || item.getAttribute('aria-label') || '').toLowerCase();
          return /\b(try again|retry|regenerate)\b/.test(label);
        });

        if (menuItem) {
          menuClicked = true;
          menuItem.click();
        }
      }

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
    const explicitId = responseNode.id || responseNode.getAttribute('data-id') || responseNode.getAttribute('data-message-id');
    if (explicitId) return explicitId;

    if (!this._nodeIds) {
      this._nodeIds = new WeakMap();
      this._nextNodeId = 1;
    }
    if (!this._nodeIds.has(responseNode)) {
      this._nodeIds.set(responseNode, `gemini_node_${this._nextNodeId++}`);
    }
    return this._nodeIds.get(responseNode);
  }
}
