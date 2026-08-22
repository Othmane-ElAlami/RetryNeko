import { DEFAULT_STATS } from '../shared/stats.js';

// Keep track of state per tab to update the badge correctly
const tabStates = new Map();
let statsUpdateQueue = Promise.resolve();

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'STATE_UPDATE' && sender.tab) {
    const tabId = sender.tab.id;
    const current = tabStates.get(tabId) || {};
    tabStates.set(tabId, { ...current, state: message.state, retryCount: message.retryCount });
    updateBadge(tabId, message.state, message.retryCount).catch(() => {});
  } else if (message.type === 'THEME_UPDATE' && sender.tab) {
    const tabId = sender.tab.id;
    const current = tabStates.get(tabId) || {};
    tabStates.set(tabId, { ...current, accent: message.palette.accent });
    updateIcon(tabId, message.palette.accent).catch(() => {});
  } else if (message.type === 'INCREMENT_STAT') {
    const platform = message.platform;
    statsUpdateQueue = statsUpdateQueue.catch(() => {}).then(async () => {
      const data = await chrome.storage.local.get('stats');
      const stats = { ...DEFAULT_STATS, ...(data.stats || {}) };
      if (['chatgpt', 'gemini'].includes(platform)) {
        stats[platform]++;
        await chrome.storage.local.set({ stats });
      }
      return stats;
    });
    statsUpdateQueue.then(
      stats => sendResponse({ stats }),
      error => sendResponse({ error: String(error) })
    );
    return true;
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  tabStates.delete(tabId);
});

chrome.tabs.onActivated.addListener((activeInfo) => {
  const state = tabStates.get(activeInfo.tabId);
  if (state) {
    if (state.state) updateBadge(activeInfo.tabId, state.state, state.retryCount).catch(() => {});
    if (state.accent) updateIcon(activeInfo.tabId, state.accent).catch(() => {});
  } else {
    chrome.action.setBadgeText({ text: '', tabId: activeInfo.tabId }).catch(() => {});
    updateIcon(activeInfo.tabId, '#3b82f6').catch(() => {}); // default
  }
});

async function updateBadge(tabId, state, retryCount) {
  let text = '';
  let color = '#a6adc8'; // Default grey

  if (state === 'PAUSED' || state === 'IDLE' || state === 'SUCCESS') {
    text = '';
  } else if (state === 'GENERATING' || state === 'WAITING_TO_RETRY' || state === 'FAILURE_DETECTED') {
    text = '...';
    color = '#89b4fa'; // blue
  } else if (state === 'RETRYING') {
    text = retryCount.toString();
    color = '#cba6f7'; // violet
  } else if (state === 'MAX_RETRIES_REACHED') {
    text = '!';
    color = '#f38ba8'; // red
  }

  // Fallback to show count if we've retried at least once and are waiting/generating again
  if (retryCount > 0 && text === '...') {
    text = retryCount.toString();
  }

  await Promise.all([
    chrome.action.setBadgeText({ text, tabId }),
    chrome.action.setBadgeBackgroundColor({ color, tabId })
  ]);
}

async function updateIcon(tabId, colorStr) {
  if (!colorStr) return;
  try {
    const response = await fetch(chrome.runtime.getURL('icons/icon32.png'));
    const blob = await response.blob();
    const bitmap = await createImageBitmap(blob);
    
    const canvas = new OffscreenCanvas(32, 32);
    const ctx = canvas.getContext('2d');
    
    // Draw original
    ctx.drawImage(bitmap, 0, 0, 32, 32);
    
    // Tint using source-in
    ctx.globalCompositeOperation = 'source-in';
    ctx.fillStyle = colorStr;
    ctx.fillRect(0, 0, 32, 32);
    
    const imageData = ctx.getImageData(0, 0, 32, 32);
    
    await chrome.action.setIcon({
      imageData: { '32': imageData },
      tabId: tabId
    });
    bitmap.close?.();
  } catch (e) {
    console.error("Failed to set icon color:", e);
  }
}
