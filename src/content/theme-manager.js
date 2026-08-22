export class ThemeManager {
  constructor() {
    this.host = window.location.hostname;
    this.styleId = 'retryneko-theme-vars';
    
    this.palette = {
      bg: '#000000',
      text: '#ffffff',
      border: '#333333',
      accent: '#3b82f6',
      error: '#f87171',
      success: '#4ade80'
    };
    
    this.observer = null;
  }

  init() {
    this._injectStyleTag();
    this._extractTheme();
    this._startObserving();
  }

  getPalette() {
    return this.palette;
  }

  _injectStyleTag() {
    if (!document.getElementById(this.styleId)) {
      const style = document.createElement('style');
      style.id = this.styleId;
      document.head.appendChild(style);
    }
  }

  _applyTheme() {
    const style = document.getElementById(this.styleId);
    if (style) {
      style.textContent = `
        :root, .retryneko-theme {
          --rn-bg: ${this.palette.bg};
          --rn-text: ${this.palette.text};
          --rn-border: ${this.palette.border};
          --rn-accent: ${this.palette.accent};
          --rn-error: ${this.palette.error};
          --rn-success: ${this.palette.success};
        }
      `;
    }

    try {
      const sendResult = chrome.runtime.sendMessage({
        type: 'THEME_UPDATE',
        palette: this.palette
      });
      sendResult?.catch?.(() => this.stop());
    } catch (e) {
      this.stop();
    }
  }

  _extractTheme() {
    let changed = false;
    
    if (this.host.includes('chatgpt.com') || this.host.includes('chat.openai.com')) {
      const p = this._extractChatGPT();
      if (p) {
        this.palette = { ...this.palette, ...p };
        changed = true;
      }
    } else if (this.host.includes('gemini.google.com')) {
      const p = this._extractGemini();
      if (p) {
        this.palette = { ...this.palette, ...p };
        changed = true;
      }
    }

    // Always apply, even if default
    this._applyTheme();
  }

  _extractChatGPT() {
    // Inject a hidden probe element with Tailwind classes
    const probe = document.createElement('div');
    probe.className = 'bg-token-main-surface-primary text-token-text-primary border-token-border-light';
    probe.style.cssText = 'display: block; position: absolute; top: -9999px; left: -9999px; width: 1px; height: 1px; border-width: 1px; border-style: solid;';
    
    const accentProbe = document.createElement('div');
    // .text-token-text-brand is often the primary brand color
    accentProbe.className = 'text-token-text-brand';
    accentProbe.style.cssText = 'display: block; position: absolute; top: -9999px; left: -9999px; width: 1px; height: 1px;';
    
    document.body.appendChild(probe);
    document.body.appendChild(accentProbe);
    
    const computed = window.getComputedStyle(probe);
    const accentComputed = window.getComputedStyle(accentProbe);
    
    let bg = computed.backgroundColor;
    let text = computed.color;
    let border = computed.borderBottomColor;
    let accent = accentComputed.color;

    // Cleanup
    document.body.removeChild(probe);
    document.body.removeChild(accentProbe);

    // If bg is transparent or doesn't resolve, fallback
    if (!bg || bg === 'rgba(0, 0, 0, 0)' || bg === 'transparent') {
      return null;
    }
    
    // If accent doesn't resolve nicely or is grayscale (like white/black), fallback to default blue
    if (!accent || accent === 'rgba(0, 0, 0, 0)' || accent === 'transparent') {
        accent = null;
    } else {
        const match = accent.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
        if (match) {
            const r = parseInt(match[1]);
            const g = parseInt(match[2]);
            const b = parseInt(match[3]);
            if (Math.abs(r - g) < 20 && Math.abs(g - b) < 20) {
                accent = null; // grayscale
            }
        }
    }

    if (!accent) {
        accent = this.palette.accent; // Use default blue accent
    }

    return { bg, text, border, accent };
  }

  _extractGemini() {
    const bodyStyle = window.getComputedStyle(document.body);
    let bg = bodyStyle.backgroundColor;
    let text = bodyStyle.color;
    
    // Extract CSS variables from body
    const divider = bodyStyle.getPropertyValue('--mat-divider-color').trim();
    const surfaceTint = bodyStyle.getPropertyValue('--bard-color-surface-tint').trim();
    const primary = bodyStyle.getPropertyValue('--bard-color-primary').trim();
    
    let border = divider || 'rgba(128,128,128,0.2)';
    let accent = surfaceTint || primary || text;

    if (!bg || bg === 'rgba(0, 0, 0, 0)' || bg === 'transparent') {
      return null;
    }

    return { bg, text, border, accent };
  }

  _startObserving() {
    this.observer?.disconnect();
    this.observer = new MutationObserver((mutations) => {
      let shouldReExtract = false;
      for (const m of mutations) {
        if (m.attributeName === 'class' || m.attributeName === 'data-theme') {
          shouldReExtract = true;
          break;
        }
      }
      if (shouldReExtract) {
        // Debounce slightly to allow host framework to render new variables
        clearTimeout(this.extractTimer);
        this.extractTimer = setTimeout(() => {
          this.extractTimer = null;
          this._extractTheme();
        }, 50);
      }
    });

    this.observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme'] });
    this.observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });
  }

  stop() {
    this.observer?.disconnect();
    this.observer = null;
    clearTimeout(this.extractTimer);
    this.extractTimer = null;
  }
}
