import { ChatGPTAdapter } from './adapters/chatgpt-adapter.js';
import { GeminiAdapter } from './adapters/gemini-adapter.js';
import { RetryEngine } from './retry-engine.js';
import { Notifications } from './notifications.js';
import { Logger } from '../shared/logger.js';
import { ThemeManager } from './theme-manager.js';

let engine = null;
let themeManager = null;
let notifications = null;
let messageListener = null;

function cleanup() {
  engine?.stop();
  themeManager?.stop();
  notifications?.stop();
  if (messageListener) chrome.runtime.onMessage.removeListener?.(messageListener);
  engine = null;
  themeManager = null;
  notifications = null;
  messageListener = null;
  window.__RETRY_NEKO_ACTIVE__ = false;
}

function sendRuntimeMessage(message) {
  try {
    const result = chrome.runtime.sendMessage(message);
    result?.catch?.(() => cleanup());
  } catch (_) {
    cleanup();
  }
}

async function init() {
  cleanup();
  Logger.debugMode = false;

  const host = window.location.hostname;
  const adapter = ['chatgpt.com', 'chat.openai.com'].includes(host)
    ? new ChatGPTAdapter()
    : host === 'gemini.google.com'
      ? new GeminiAdapter()
      : null;
  if (!adapter) return;

  themeManager = new ThemeManager();
  themeManager.init();
  notifications = new Notifications();
  engine = new RetryEngine(adapter, notifications);

  await engine.start((state, retryCount) => {
    sendRuntimeMessage({ type: 'STATE_UPDATE', state, retryCount });
  });

  messageListener = (message, sender, sendResponse) => {
    if (!engine) return false;
    if (message.type === 'GET_STATE') {
      sendResponse({
        state: engine.state,
        retryCount: engine.retryCount,
        diagnostics: engine.getDiagnostics()
      });
    } else if (message.type === 'RESET_STATE') {
      engine.resetState();
      sendResponse({ success: true });
    } else if (message.type === 'GET_THEME') {
      sendResponse({ palette: themeManager.getPalette() });
    }
    return false;
  };
  chrome.runtime.onMessage.addListener(messageListener);
  window.__RETRY_NEKO_ACTIVE__ = true;
}

const start = () => init().catch(error => {
  Logger.error('Init', 'Initialization failed:', error);
  cleanup();
});

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', start, { once: true });
} else {
  start();
}
window.addEventListener('beforeunload', cleanup, { once: true });
