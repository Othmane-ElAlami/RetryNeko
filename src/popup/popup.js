import { Settings } from '../shared/settings.js';
import { Stats } from '../shared/stats.js';

document.addEventListener('DOMContentLoaded', async () => {
  const elements = {
    enabled: document.getElementById('enabled'),
    maxRetries: document.getElementById('maxRetries'),
    retryDelay: document.getElementById('retryDelay'),
    showNotifications: document.getElementById('showNotifications'),
    enableChatGPT: document.getElementById('enableChatGPT'),
    enableGemini: document.getElementById('enableGemini'),
    editFallback: document.getElementById('editFallback'),
    attemptCount: document.getElementById('attemptCount'),
    statusText: document.getElementById('statusText'),
    totalStats: document.getElementById('totalStats'),
    resetButton: document.getElementById('resetButton')
  };

  let settings = await Settings.get();

  function renderSettings() {
    elements.enabled.checked = settings.enabled;
    elements.maxRetries.value = settings.maxRetries;
    elements.retryDelay.value = settings.retryDelay;
    elements.showNotifications.checked = settings.showNotifications;
    elements.enableChatGPT.checked = settings.enableChatGPT;
    elements.enableGemini.checked = settings.enableGemini;
    elements.editFallback.checked = settings.editFallback;
  }
  renderSettings();

  async function saveBoolean(key, element) {
    settings = await Settings.set({ [key]: element.checked });
    renderSettings();
    await updateStatus();
  }

  async function saveNumber(key, element) {
    settings = await Settings.set({ [key]: element.value });
    renderSettings();
    await updateStatus();
  }

  elements.enabled.addEventListener('change', () => saveBoolean('enabled', elements.enabled).catch(() => {}));
  elements.maxRetries.addEventListener('change', () => saveNumber('maxRetries', elements.maxRetries).catch(() => {}));
  elements.retryDelay.addEventListener('change', () => saveNumber('retryDelay', elements.retryDelay).catch(() => {}));
  elements.showNotifications.addEventListener('change', () => saveBoolean('showNotifications', elements.showNotifications).catch(() => {}));
  elements.enableChatGPT.addEventListener('change', () => saveBoolean('enableChatGPT', elements.enableChatGPT).catch(() => {}));
  elements.enableGemini.addEventListener('change', () => saveBoolean('enableGemini', elements.enableGemini).catch(() => {}));
  elements.editFallback.addEventListener('change', () => saveBoolean('editFallback', elements.editFallback).catch(() => {}));

  function renderStatus(state) {
    const statuses = {
      IDLE: ['Watching', 'status-watching'],
      GENERATING: ['Generating...', 'status-watching'],
      FAILURE_DETECTED: ['Failure detected', 'status-error'],
      WAITING_TO_RETRY: ['Retry scheduled', 'status-retrying'],
      OPENING_EDIT: ['Opening edit...', 'status-retrying'],
      EDIT_READY: ['Edit ready', 'status-retrying'],
      RESUBMITTING: ['Resubmitting...', 'status-retrying'],
      RETRYING: ['Retrying', 'status-retrying'],
      SUCCESS: ['Success', 'status-success'],
      MAX_RETRIES_REACHED: ['Max Retries Reached', 'status-error'],
      PAUSED: ['Paused', 'status-idle']
    };
    const [text, className] = statuses[state] || ['Inactive', 'status-idle'];
    elements.statusText.textContent = text;
    elements.statusText.className = className;
  }

  async function updateStatus() {
    settings = await Settings.get();
    renderSettings();
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tabs.length === 0) return;

    try {
      const response = await chrome.tabs.sendMessage(tabs[0].id, { type: 'GET_STATE' });
      if (!response) throw new Error('No content-script response');
      elements.attemptCount.textContent = `${response.retryCount} / ${settings.maxRetries}`;
      renderStatus(response.state);

      const host = new URL(tabs[0].url).hostname;
      const platform = ['chatgpt.com', 'chat.openai.com'].includes(host)
        ? 'chatgpt'
        : host === 'gemini.google.com'
          ? 'gemini'
          : null;
      const stats = await Stats.get();
      elements.totalStats.textContent = platform ? String(stats[platform]) : '0';
    } catch (_) {
      elements.attemptCount.textContent = `0 / ${settings.maxRetries}`;
      renderStatus(null);
      elements.totalStats.textContent = '0';
    }
  }

  async function updateTheme() {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tabs.length === 0) return;
    try {
      const response = await chrome.tabs.sendMessage(tabs[0].id, { type: 'GET_THEME' });
      if (!response?.palette) return;
      const root = document.documentElement;
      root.style.setProperty('--bg-color', response.palette.bg);
      root.style.setProperty('--panel-bg', `color-mix(in srgb, ${response.palette.bg} 94%, ${response.palette.text})`);
      root.style.setProperty('--text-color', response.palette.text);
      root.style.setProperty('--border-color', response.palette.border);
      root.style.setProperty('--primary-accent', response.palette.accent);
      root.style.setProperty('--secondary-accent', response.palette.accent);
    } catch (_) {
      // Keep the popup's default palette on unsupported pages.
    }
  }

  elements.resetButton.addEventListener('click', async () => {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tabs.length === 0) return;
    try {
      await chrome.tabs.sendMessage(tabs[0].id, { type: 'RESET_STATE' });
      await updateStatus();
    } catch (_) {
      // The active tab may not be supported.
    }
  });

  await Promise.all([updateStatus(), updateTheme()]);
  const statusInterval = setInterval(() => updateStatus().catch(() => {}), 1000);
  window.addEventListener('unload', () => clearInterval(statusInterval), { once: true });
});
