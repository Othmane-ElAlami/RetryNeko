export class Notifications {
  constructor() {
    this.container = null;
    this.timers = new Set();
    this._injectStyles();
  }

  _injectStyles() {
    if (document.getElementById('retryneko-styles')) return;
    
    const style = document.createElement('style');
    style.id = 'retryneko-styles';
    style.textContent = `
      #retryneko-notification-container {
        position: fixed;
        bottom: 24px;
        right: 24px;
        z-index: 999999;
        display: flex;
        flex-direction: column;
        gap: 8px;
        pointer-events: none;
      }
      .retryneko-toast {
        background-color: color-mix(in srgb, var(--rn-bg, #1e1e2e) 94%, var(--rn-text, #cdd6f4));
        color: var(--rn-text, #cdd6f4);
        border: 1px solid var(--rn-border, #313244);
        border-left: 4px solid var(--rn-accent, #cba6f7);
        padding: 12px 16px;
        border-radius: 6px;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
        font-size: 14px;
        box-shadow: 0 4px 12px rgba(0,0,0,0.5);
        opacity: 0;
        transform: translateY(20px);
        transition: opacity 0.3s ease, transform 0.3s ease;
        pointer-events: auto;
        display: flex;
        flex-direction: column;
      }
      .retryneko-toast.show {
        opacity: 1;
        transform: translateY(0);
      }
      .retryneko-toast-title {
        font-weight: 600;
        margin-bottom: 4px;
        color: var(--rn-accent, #cba6f7);
      }
    `;
    document.head.appendChild(style);
  }

  show(message, duration = 3000) {
    if (!this.container) {
      this.container = document.createElement('div');
      this.container.id = 'retryneko-notification-container';
      document.body.appendChild(this.container);
    }

    const toast = document.createElement('div');
    toast.className = 'retryneko-toast';
    
    const title = document.createElement('div');
    title.className = 'retryneko-toast-title';
    title.textContent = 'RetryNeko';
    
    const body = document.createElement('div');
    body.textContent = message;
    
    toast.appendChild(title);
    toast.appendChild(body);
    
    this.container.appendChild(toast);

    // Trigger animation
    requestAnimationFrame(() => {
      toast.classList.add('show');
    });

    this._schedule(() => {
      toast.classList.remove('show');
      this._schedule(() => {
        if (toast.parentNode) toast.parentNode.removeChild(toast);
      }, 300);
    }, duration);
  }

  _schedule(callback, delay) {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      callback();
    }, delay);
    this.timers.add(timer);
  }

  stop() {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    this.container?.remove();
    this.container = null;
    document.getElementById('retryneko-styles')?.remove();
  }
}
