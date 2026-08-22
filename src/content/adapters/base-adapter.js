export class BaseAdapter {
  constructor() {
    this.name = 'BaseAdapter';
  }

  isSupported() {
    return false;
  }

  getConversationRoot() {
    return document.body;
  }

  getLatestAssistantResponse() {
    return null;
  }

  isGenerating() {
    return false;
  }

  detectFailure(responseNode) {
    return false;
  }

  getRetryAction(responseNode, settings) {
    return null;
  }

  isUsableElement(node) {
    if (!node || !node.isConnected || node.disabled || node.hidden) return false;
    if (node.getAttribute?.('aria-hidden') === 'true') return false;
    if (node.closest?.('[aria-hidden="true"], [inert]')) return false;

    for (let current = node; current && current !== document; current = current.parentElement) {
      const style = window.getComputedStyle?.(current);
      if (style && (style.display === 'none' || style.visibility === 'hidden')) return false;
    }
    return true;
  }

  isStopAction(target) {
    return false;
  }

  executeRetry(action, isStillAllowed = () => true) {
    if (!action?.node || !this.isUsableElement(action.node) || !isStillAllowed()) return false;
    action.node.click();
    return true;
  }

  getResponseFingerprint(responseNode) {
    // Return a unique identifier for this response to avoid duplicate clicks
    // If there's a data-id, use it. Otherwise, use a combination of text/structure hash or timestamp.
    if (!responseNode) return null;
    return responseNode.getAttribute('data-message-id') || 
           responseNode.getAttribute('data-id') || 
           responseNode.textContent.substring(0, 50);
  }
}
