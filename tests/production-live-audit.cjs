const puppeteer = require('puppeteer-core');
const path = require('path');

const PORT = Number(process.env.RETRYNEKO_E2E_PORT || 9223);
const BROWSER_URL = `http://127.0.0.1:${PORT}`;
const CHATGPT_URL = 'https://chatgpt.com/?model=auto';
const GEMINI_URL = 'https://gemini.google.com/app';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function getExtensionId(browser) {
  const target = browser.targets().find(candidate =>
    candidate.url().includes('/src/background/background.js') && candidate.url().startsWith('chrome-extension://')
  );
  if (target) return new URL(target.url()).hostname;

  const targets = await (await fetch(`${BROWSER_URL}/json/list`)).json();
  const worker = targets.find(candidate =>
    candidate.url?.includes('/src/background/background.js') && candidate.url.startsWith('chrome-extension://')
  );
  if (worker) return new URL(worker.url).hostname;

  const configuredId = process.env.RETRYNEKO_EXTENSION_ID || 'pnckmalnoahnhgjcnmfihdmnmkimlieg';
  const probe = await browser.newPage();
  try {
    const response = await probe.goto(`chrome-extension://${configuredId}/src/popup/popup.html`, {
      waitUntil: 'domcontentloaded',
      timeout: 10000
    });
    if (response?.ok()) return configuredId;
  } finally {
    await probe.close();
  }
  throw new Error('RetryNeko extension target was not found');
}

function observePage(page, label, events) {
  page.on('console', message => {
    if (['error', 'warning'].includes(message.type()) || message.text().includes('[RetryNeko]')) {
      events.push({ label, type: message.type(), text: message.text().slice(0, 1500) });
    }
  });
  page.on('pageerror', error => events.push({ label, type: 'pageerror', text: String(error).slice(0, 1500) }));
  page.on('requestfailed', request => {
    const failure = request.failure()?.errorText || '';
    if (!failure.includes('ERR_ABORTED')) {
      events.push({ label, type: 'requestfailed', text: `${failure} ${request.url()}`.slice(0, 1500) });
    }
  });
}

async function getOrCreatePage(browser, urlPart, targetUrl, label, events) {
  let page = (await browser.pages()).find(candidate => candidate.url().includes(urlPart));
  if (!page) page = await browser.newPage();
  observePage(page, label, events);
  if (!page.url().includes(urlPart)) {
    await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
  } else {
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
  }
  return page;
}

async function openPopup(browser, extensionId, activePage, events) {
  const popup = await browser.newPage();
  observePage(popup, 'popup', events);
  await popup.goto(`chrome-extension://${extensionId}/src/popup/popup.html`, {
    waitUntil: 'domcontentloaded',
    timeout: 30000
  });
  await activePage.bringToFront();
  await sleep(1200);
  return popup;
}

async function tabMessage(popup, urlPart, message) {
  return popup.evaluate(async ({ urlPart, message }) => {
    const tabs = await chrome.tabs.query({});
    const tab = tabs.find(candidate => candidate.url?.includes(urlPart));
    if (!tab) return { error: `No tab containing ${urlPart}` };
    try {
      return await chrome.tabs.sendMessage(tab.id, message);
    } catch (error) {
      return { error: String(error), tabId: tab.id, url: tab.url };
    }
  }, { urlPart, message });
}

async function activeTabMessage(popup, activePage, message) {
  await activePage.bringToFront();
  await sleep(150);
  return popup.evaluate(async message => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab) return { error: 'No active tab' };
    try {
      return await chrome.tabs.sendMessage(tab.id, message);
    } catch (error) {
      return { error: String(error), tabId: tab.id };
    }
  }, message);
}

async function storageSnapshot(popup) {
  return popup.evaluate(async () => ({
    sync: await chrome.storage.sync.get(null),
    local: await chrome.storage.local.get(null)
  }));
}

async function inspect(browser) {
  const events = [];
  const extensionId = await getExtensionId(browser);
  const chatgpt = await getOrCreatePage(browser, 'chatgpt.com', CHATGPT_URL, 'chatgpt', events);
  const gemini = await getOrCreatePage(browser, 'gemini.google.com', GEMINI_URL, 'gemini', events);
  const unsupported = await getOrCreatePage(browser, 'wikipedia.org', 'https://www.wikipedia.org/', 'unsupported', events);
  await sleep(5000);

  const popup = await openPopup(browser, extensionId, chatgpt, events);
  const chatState = await tabMessage(popup, 'chatgpt.com', { type: 'GET_STATE' });
  const geminiState = await tabMessage(popup, 'gemini.google.com', { type: 'GET_STATE' });
  const unsupportedState = await activeTabMessage(popup, unsupported, { type: 'GET_STATE' });
  await chatgpt.bringToFront();

  const result = {
    browser: await browser.version(),
    extensionId,
    manifest: await popup.evaluate(() => chrome.runtime.getManifest()),
    serviceWorkers: browser.targets().filter(target => target.type() === 'service_worker').map(target => target.url()),
    chatgpt: await chatgpt.evaluate(() => ({
      url: location.href,
      hasPrompt: !!document.querySelector('#prompt-textarea, #mobile-composer-prompt'),
      hasLoginButton: Array.from(document.querySelectorAll('a,button')).some(element => /^(log in|sign up)$/i.test(element.textContent.trim())),
      assistantMessages: document.querySelectorAll('[data-message-author-role="assistant"], [data-message-role="assistant"]').length
    })),
    gemini: await gemini.evaluate(() => ({
      url: location.href,
      hasPrompt: !!document.querySelector('rich-textarea, textarea, [contenteditable="true"]'),
      hasSignInButton: Array.from(document.querySelectorAll('a,button')).some(element => /sign in/i.test(element.textContent.trim())),
      accountLabel: document.querySelector('[aria-label*="Google Account" i]')?.getAttribute('aria-label') || null,
      modelResponses: document.querySelectorAll('response-container, message-content:not([is-user]), [data-author-role="model"]').length
    })),
    popup: await popup.evaluate(() => ({
      title: document.title,
      status: document.querySelector('#statusText')?.textContent,
      attempts: document.querySelector('#attemptCount')?.textContent,
      stats: document.querySelector('#totalStats')?.textContent,
      controls: Array.from(document.querySelectorAll('input,button')).map(element => ({
        id: element.id,
        type: element.type,
        value: element.value,
        checked: element.checked,
        text: element.textContent.trim()
      }))
    })),
    states: { chatgpt: chatState, gemini: geminiState, unsupported: unsupportedState },
    storage: await storageSnapshot(popup),
    events
  };

  await popup.screenshot({ path: path.resolve('artifacts', 'popup-live.png') });
  await popup.close();
  const unexpectedEvents = events.filter(event =>
    ['error', 'pageerror'].includes(event.type) && !event.text.includes('Page entered Back-Forward Cache')
  );
  result.unexpectedEvents = unexpectedEvents;
  result.pass = result.manifest.name === 'RetryNeko' &&
    result.chatgpt.hasPrompt && !result.chatgpt.hasLoginButton && !chatState.error &&
    result.gemini.hasPrompt && !!result.gemini.accountLabel && !geminiState.error &&
    !!unsupportedState.error && unexpectedEvents.length === 0;
  return result;
}

async function setPopupControl(popup, id, value) {
  await popup.evaluate(({ id, value }) => {
    const element = document.getElementById(id);
    if (element.type === 'checkbox') element.checked = value;
    else element.value = value;
    element.dispatchEvent(new Event('change', { bubbles: true }));
  }, { id, value });
  await sleep(250);
}

async function auditPopup(browser) {
  const events = [];
  const extensionId = await getExtensionId(browser);
  const chatgpt = await getOrCreatePage(browser, 'chatgpt.com', CHATGPT_URL, 'chatgpt', events);
  let popup = await openPopup(browser, extensionId, chatgpt, events);
  const cases = [];

  for (const [id, input, key, expected] of [
    ['maxRetries', '', 'maxRetries', 1],
    ['maxRetries', '0', 'maxRetries', 1],
    ['maxRetries', '-12', 'maxRetries', 1],
    ['maxRetries', '999999', 'maxRetries', 20],
    ['maxRetries', 'not-a-number', 'maxRetries', 1],
    ['retryDelay', '0', 'retryDelay', 500],
    ['retryDelay', '-100', 'retryDelay', 500],
    ['retryDelay', '999999999', 'retryDelay', 30000],
    ['retryDelay', 'not-a-number', 'retryDelay', 500]
  ]) {
    await setPopupControl(popup, id, input);
    const stored = await storageSnapshot(popup);
    cases.push({ id, input, stored: stored.sync[key], expected, pass: stored.sync[key] === expected });
  }

  const toggles = [];
  for (const id of ['enabled', 'enableChatGPT', 'enableGemini', 'editFallback', 'showNotifications']) {
    await setPopupControl(popup, id, false);
    let stored = await storageSnapshot(popup);
    toggles.push({ id, value: false, stored: stored.sync[id], pass: stored.sync[id] === false });
    await setPopupControl(popup, id, true);
    stored = await storageSnapshot(popup);
    toggles.push({ id, value: true, stored: stored.sync[id], pass: stored.sync[id] === true });
  }

  await setPopupControl(popup, 'maxRetries', '3');
  await setPopupControl(popup, 'retryDelay', '2000');
  await popup.close();
  popup = await openPopup(browser, extensionId, chatgpt, events);
  const reopened = await popup.evaluate(() => ({
    enabled: document.getElementById('enabled').checked,
    enableChatGPT: document.getElementById('enableChatGPT').checked,
    enableGemini: document.getElementById('enableGemini').checked,
    editFallback: document.getElementById('editFallback').checked,
    showNotifications: document.getElementById('showNotifications').checked,
    maxRetries: document.getElementById('maxRetries').value,
    retryDelay: document.getElementById('retryDelay').value,
    status: document.getElementById('statusText').textContent
  }));
  const storage = await storageSnapshot(popup);
  await popup.close();

  return {
    cases,
    toggles,
    reopened,
    storage,
    events,
    pass: cases.every(test => test.pass) && toggles.every(test => test.pass) &&
      reopened.maxRetries === '3' && reopened.retryDelay === '2000' &&
      ['enabled', 'enableChatGPT', 'enableGemini', 'editFallback', 'showNotifications'].every(key => reopened[key]) &&
      !events.some(event => ['error', 'pageerror'].includes(event.type))
  };
}

async function inspectDom(browser) {
  const pages = await browser.pages();
  const chatgpt = pages.find(page => page.url().includes('chatgpt.com'));
  const gemini = pages.find(page => page.url().includes('gemini.google.com'));
  if (!chatgpt || !gemini) throw new Error('ChatGPT and Gemini tabs must be open');

  return {
    chatgpt: await chatgpt.evaluate(() => ({
      prompt: document.querySelector('#prompt-textarea, #mobile-composer-prompt')?.outerHTML.slice(0, 2000),
      buttons: Array.from(document.querySelectorAll('button')).map(button => ({
        text: button.textContent.trim().slice(0, 100),
        aria: button.getAttribute('aria-label'),
        testid: button.getAttribute('data-testid'),
        title: button.getAttribute('title')
      })).filter(button => button.text || button.aria || button.testid).slice(-80),
      userMessages: Array.from(document.querySelectorAll('[data-message-author-role="user"], [data-message-role="user"]')).slice(-2).map(node => node.outerHTML.slice(0, 4000)),
      assistantMessages: Array.from(document.querySelectorAll('[data-message-author-role="assistant"], [data-message-role="assistant"]')).slice(-2).map(node => node.outerHTML.slice(0, 4000))
      ,resources: performance.getEntriesByType('resource').map(entry => entry.name).filter(name => /conversation|message|completion|sentinel/i.test(name)).slice(-50)
    })),
    gemini: await gemini.evaluate(() => ({
      promptCandidates: Array.from(document.querySelectorAll('rich-textarea, textarea, [contenteditable="true"]')).slice(-10).map(node => node.outerHTML.slice(0, 2000)),
      buttons: Array.from(document.querySelectorAll('button, [role="button"]')).map(button => ({
        text: button.textContent.trim().slice(0, 100),
        aria: button.getAttribute('aria-label'),
        testid: button.getAttribute('data-test-id') || button.getAttribute('data-testid'),
        title: button.getAttribute('title')
      })).filter(button => button.text || button.aria || button.testid).slice(-100),
      account: document.querySelector('[aria-label*="Google Account" i]')?.outerHTML.slice(0, 1000) || null
    })),
    pass: true
  };
}

async function waitFor(check, timeoutMs, label, intervalMs = 250) {
  const deadline = Date.now() + timeoutMs;
  let lastValue;
  while (Date.now() < deadline) {
    lastValue = await check();
    if (lastValue) return lastValue;
    await sleep(intervalMs);
  }
  throw new Error(`Timed out waiting for ${label}; last value: ${JSON.stringify(lastValue)}`);
}

async function focusChatGPTComposer(page, selector) {
  const point = await page.evaluate(value => {
    const rect = document.querySelector(value)?.getBoundingClientRect();
    return rect ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 } : null;
  }, selector);
  if (!point) throw new Error('ChatGPT composer is not visible');
  await page.mouse.click(point.x, point.y);
}

async function clearChatGPTComposer(page, selector) {
  await page.evaluate(value => {
    const editor = document.querySelector(value);
    if (!editor) return;
    editor.focus();
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(editor);
    selection.removeAllRanges();
    selection.addRange(range);
    document.execCommand('delete');
  }, selector);
}

async function insertChatGPTComposerText(page, text) {
  const inputSession = await page.createCDPSession();
  await inputSession.send('Input.insertText', { text });
  await inputSession.detach();
}

async function clickChatGPTSend(page) {
  await page.waitForSelector('[data-testid="send-button"], button[aria-label="Send prompt" i]', { timeout: 30000 });
  const clicked = await page.evaluate(() => {
    const button = document.querySelector('[data-testid="send-button"], button[aria-label="Send prompt" i]');
    if (!button) return false;
    if (window.__retryNekoAudit) window.__retryNekoAudit.ignoreNextClick = true;
    button.click();
    return true;
  });
  if (!clicked) throw new Error('ChatGPT Send button is not visible');
}

async function sendChatGPTPrompt(page, text) {
  const before = await page.evaluate(() => ({
    users: document.querySelectorAll('[data-message-author-role="user"], [data-message-role="user"]').length,
    assistants: document.querySelectorAll('[data-message-author-role="assistant"], [data-message-role="assistant"]').length
  }));
  const promptSelector = '#prompt-textarea, #mobile-composer-prompt';
  await page.waitForSelector(promptSelector, { timeout: 30000 });
  await focusChatGPTComposer(page, promptSelector);
  await clearChatGPTComposer(page, promptSelector);
  await insertChatGPTComposerText(page, text);
  await clickChatGPTSend(page);

  await waitFor(
    () => page.evaluate(expected => document.querySelectorAll('[data-message-author-role="user"], [data-message-role="user"]').length === expected, before.users + 1),
    30000,
    'one new ChatGPT user message'
  );
  const generationObserved = await waitFor(
    () => page.evaluate(expectedAssistants => {
      const stop = document.querySelector('[data-testid="stop-button"], button[aria-label*="Stop generating" i], button[aria-label*="Stop response" i]');
      const assistants = document.querySelectorAll('[data-message-author-role="assistant"], [data-message-role="assistant"]').length;
      return !!stop || assistants >= expectedAssistants;
    }, before.assistants + 1),
    30000,
    'ChatGPT generation to start'
  );
  await waitFor(
    () => page.evaluate(expected => {
      const assistants = Array.from(document.querySelectorAll('[data-message-author-role="assistant"], [data-message-role="assistant"]'));
      const stop = document.querySelector('[data-testid="stop-button"], button[aria-label*="Stop generating" i], button[aria-label*="Stop response" i]');
      const last = assistants.at(-1);
      return assistants.length >= expected && !stop && (last?.textContent || '').trim().length > 0;
    }, before.assistants + 1),
    180000,
    'ChatGPT generation to finish',
    500
  );

  const after = await page.evaluate(() => {
    const users = Array.from(document.querySelectorAll('[data-message-author-role="user"], [data-message-role="user"]'));
    const assistants = Array.from(document.querySelectorAll('[data-message-author-role="assistant"], [data-message-role="assistant"]'));
    return {
      users: users.length,
      assistants: assistants.length,
      lastUserText: (users.at(-1)?.innerText || users.at(-1)?.textContent || '').trim(),
      lastAssistantText: (assistants.at(-1)?.innerText || assistants.at(-1)?.textContent || '').trim().slice(0, 1000)
    };
  });
  return { text, before, after, generationObserved, oneSubmission: after.users === before.users + 1 };
}

async function auditChatGPTSuccess(browser) {
  const events = [];
  const extensionId = await getExtensionId(browser);
  const page = (await browser.pages()).find(candidate => candidate.url().includes('chatgpt.com')) || await browser.newPage();
  observePage(page, 'chatgpt-success', events);
  await page.goto(CHATGPT_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await sleep(3000);
  const popup = await openPopup(browser, extensionId, page, events);
  await popup.evaluate(async () => chrome.storage.sync.set({
    enabled: true,
    enableChatGPT: true,
    enableGemini: true,
    editFallback: true,
    showNotifications: true,
    maxRetries: 3,
    retryDelay: 2000
  }));
  await tabMessage(popup, 'chatgpt.com', { type: 'RESET_STATE' });
  const beforeStorage = await storageSnapshot(popup);
  const metricsBefore = await page.metrics();

  const prompts = [
    'Reply with exactly: RetryNeko short success',
    'Write a calm, harmless explanation of why retry limits prevent loops in about 220 words.',
    'Think carefully, calculate 17 multiplied by 19, and give the result with one short verification sentence.'
  ];
  const runs = [];
  for (const prompt of prompts) {
    runs.push(await sendChatGPTPrompt(page, prompt));
    await sleep(3500);
  }

  const state = await tabMessage(popup, 'chatgpt.com', { type: 'GET_STATE' });
  const afterStorage = await storageSnapshot(popup);
  const metricsAfter = await page.metrics();
  const transitions = state.diagnostics?.stateHistory?.map(entry => entry.to) || [];
  const retryToasts = await page.evaluate(() => document.querySelectorAll('.retryneko-toast').length);
  await popup.close();

  const unexpectedEvents = events.filter(event =>
    ['error', 'pageerror'].includes(event.type) && !event.text.includes('Page entered Back-Forward Cache')
  );
  return {
    runs,
    state,
    transitions,
    statsBefore: beforeStorage.local.stats,
    statsAfter: afterStorage.local.stats,
    retryToasts,
    performance: {
      taskDurationDelta: metricsAfter.TaskDuration - metricsBefore.TaskDuration,
      jsHeapDelta: metricsAfter.JSHeapUsedSize - metricsBefore.JSHeapUsedSize,
      mutationBatches: state.diagnostics?.mutationBatches,
      processRuns: state.diagnostics?.processRuns
    },
    events,
    unexpectedEvents,
    pass: runs.every(run => run.oneSubmission && run.generationObserved && run.after.lastAssistantText.length > 0) &&
      transitions.includes(STATES_GENERATING) && transitions.includes(STATES_SUCCESS) &&
      state.retryCount === 0 && beforeStorage.local.stats.chatgpt === afterStorage.local.stats.chatgpt &&
      retryToasts === 0 && unexpectedEvents.length === 0
  };
}

async function installChatAuditProbe(page) {
  await page.evaluate(() => {
    window.__retryNekoAudit = { clicks: [], failures: [], toasts: [], editorSources: [] };
    const classify = element => {
      const button = element?.closest?.('button, [role="button"]');
      if (!button) return null;
      const label = `${button.getAttribute('data-testid') || ''} ${button.getAttribute('aria-label') || ''} ${button.getAttribute('title') || ''} ${button.textContent || ''}`.toLowerCase();
      if (/retry|regenerate|try again|redo/.test(label)) return 'native-retry';
      if (/edit message|^\s*edit\s*$/.test(label)) return 'edit';
      if (/send|submit|save/.test(label)) return 'submit';
      return null;
    };
    document.addEventListener('click', event => {
      if (window.__retryNekoAudit.ignoreNextClick) {
        window.__retryNekoAudit.ignoreNextClick = false;
        return;
      }
      const kind = classify(event.target);
      if (kind) window.__retryNekoAudit.clicks.push({ kind, at: Date.now(), trusted: event.isTrusted });
    }, true);
    const scan = () => {
      const bodyText = document.body.innerText.toLowerCase();
      const retry = Array.from(document.querySelectorAll('button, [role="button"]')).find(button => {
        const label = `${button.getAttribute('data-testid') || ''} ${button.getAttribute('aria-label') || ''} ${button.textContent || ''}`.toLowerCase();
        return /retry|regenerate|try again|redo/.test(label) && getComputedStyle(button).display !== 'none';
      });
      if (retry && /network error|something went wrong|error generating|failed/.test(bodyText) && window.__retryNekoAudit.failures.length === 0) {
        window.__retryNekoAudit.failures.push({ at: Date.now(), label: retry.getAttribute('aria-label') || retry.textContent.trim() });
      }
      const editSource = document.querySelector('textarea[aria-label="Edit message" i]');
      if (editSource && !window.__retryNekoAudit.editorSources.some(item => item.text === editSource.value)) {
        window.__retryNekoAudit.editorSources.push({ at: Date.now(), text: editSource.value });
      }
      for (const toast of document.querySelectorAll('.retryneko-toast')) {
        const text = toast.textContent.trim();
        if (!window.__retryNekoAudit.toasts.some(item => item.text === text)) {
          window.__retryNekoAudit.toasts.push({ at: Date.now(), text });
        }
      }
    };
    new MutationObserver(scan).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true });
    scan();
  });
}

async function typeAndSendChatGPT(page, text) {
  const selector = '#prompt-textarea, #mobile-composer-prompt';
  await page.waitForSelector(selector, { timeout: 30000 });
  await focusChatGPTComposer(page, selector);
  await clearChatGPTComposer(page, selector);
  await insertChatGPTComposerText(page, text);
  await clickChatGPTSend(page);
}

async function insertAndSendChatGPT(page, text) {
  const selector = '#prompt-textarea, #mobile-composer-prompt';
  await page.waitForSelector(selector, { timeout: 30000 });
  await focusChatGPTComposer(page, selector);
  await clearChatGPTComposer(page, selector);
  await insertChatGPTComposerText(page, text);
  await clickChatGPTSend(page);
}

async function auditChatGPTNativeRetry(browser) {
  const events = [];
  const extensionId = await getExtensionId(browser);
  const page = (await browser.pages()).find(candidate => candidate.url().includes('chatgpt.com')) || await browser.newPage();
  observePage(page, 'chatgpt-native', events);
  await page.goto(CHATGPT_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await sleep(2500);
  await installChatAuditProbe(page);
  const popup = await openPopup(browser, extensionId, page, events);
  await popup.evaluate(async () => chrome.storage.sync.set({
    enabled: true,
    enableChatGPT: true,
    editFallback: true,
    showNotifications: true,
    maxRetries: 3,
    retryDelay: 2000
  }));
  await tabMessage(popup, 'chatgpt.com', { type: 'RESET_STATE' });
  const seed = await sendChatGPTPrompt(page, 'Reply with exactly: RetryNeko native seed');
  await sleep(3500);
  await tabMessage(popup, 'chatgpt.com', { type: 'RESET_STATE' });
  await page.evaluate(() => { window.__retryNekoAudit = { clicks: [], failures: [], toasts: [], editorSources: [] }; });
  const beforeStorage = await storageSnapshot(popup);

  const requestTimeline = [];
  let blockedResponses = 0;
  let recoveryResponses = 0;
  const requestHandler = request => {
    if (request.method() === 'POST' && /\/backend-api\/f\/conversation(?:\?|$)/.test(request.url())) {
      const record = { at: Date.now(), url: request.url(), firstRequest: requestTimeline.length === 0 };
      requestTimeline.push(record);
    }
  };
  page.on('request', requestHandler);
  const fetchSession = await page.createCDPSession();
  await fetchSession.send('Fetch.enable', {
    patterns: [{ urlPattern: '*://chatgpt.com/backend-api/f/conversation*', requestStage: 'Response' }]
  });
  fetchSession.on('Fetch.requestPaused', async event => {
    const extensionClicked = await page.evaluate(() =>
      Boolean(window.__retryNekoAudit?.clicks?.some(click => click.kind === 'native-retry'))
    ).catch(() => false);
    if (!extensionClicked && event.responseStatusCode) {
      blockedResponses += 1;
      await fetchSession.send('Fetch.fulfillRequest', {
        requestId: event.requestId,
        responseCode: 500,
        responseHeaders: [{ name: 'content-type', value: 'application/json' }],
        body: Buffer.from(JSON.stringify({ error: { message: 'RetryNeko accepted-turn live-test failure' } })).toString('base64')
      }).catch(() => {});
      return;
    }
    recoveryResponses += 1;
    await fetchSession.send('Fetch.continueResponse', { requestId: event.requestId }).catch(() => {});
  });

  const stateSamples = [];
  let sampling = true;
  const sampler = (async () => {
    while (sampling) {
      const state = await tabMessage(popup, 'chatgpt.com', { type: 'GET_STATE' });
      if (!state.error) stateSamples.push({ at: Date.now(), state: state.state, retryCount: state.retryCount });
      await sleep(100);
    }
  })();

  const prompt = `RetryNeko native live recovery ${Date.now()}: reply with exactly RECOVERED`;
  const countsBefore = await page.evaluate(() => ({
    users: document.querySelectorAll('[data-message-author-role="user"], [data-message-role="user"]').length,
    assistants: document.querySelectorAll('[data-message-author-role="assistant"], [data-message-role="assistant"]').length
  }));
  await typeAndSendChatGPT(page, prompt);

  await waitFor(
    () => page.evaluate(() => window.__retryNekoAudit?.clicks?.some(click => click.kind === 'native-retry')),
    120000,
    'RetryNeko native Retry click',
    200
  );
  await waitFor(
    () => page.evaluate(expected => {
      const assistants = Array.from(document.querySelectorAll('[data-message-author-role="assistant"], [data-message-role="assistant"]'));
      const stop = document.querySelector('[data-testid="stop-button"], button[aria-label*="Stop generating" i]');
      return assistants.length >= expected && !stop && (assistants.at(-1)?.textContent || '').includes('RECOVERED');
    }, countsBefore.assistants + 1),
    180000,
    'ChatGPT native retry recovery response',
    500
  );
  await sleep(3500);
  sampling = false;
  await sampler;

  page.off('request', requestHandler);
  await fetchSession.send('Fetch.disable').catch(() => {});
  await fetchSession.detach().catch(() => {});
  const state = await tabMessage(popup, 'chatgpt.com', { type: 'GET_STATE' });
  const afterStorage = await storageSnapshot(popup);
  const probe = await page.evaluate(() => window.__retryNekoAudit);
  const countsAfter = await page.evaluate(() => ({
    users: document.querySelectorAll('[data-message-author-role="user"], [data-message-role="user"]').length,
    assistants: document.querySelectorAll('[data-message-author-role="assistant"], [data-message-role="assistant"]').length
  }));
  await popup.close();

  const transitions = state.diagnostics?.stateHistory?.map(entry => entry.to) || [];
  const retryClicks = probe.clicks.filter(click => click.kind === 'native-retry');
  const editClicks = probe.clicks.filter(click => click.kind === 'edit');
  const compactStateSamples = stateSamples.filter((sample, index) =>
    index === 0 || sample.state !== stateSamples[index - 1].state || sample.retryCount !== stateSamples[index - 1].retryCount
  );
  const waitingTransition = state.diagnostics?.stateHistory?.find(entry => entry.to === 'WAITING_TO_RETRY');
  const retryingTransition = state.diagnostics?.stateHistory?.find(entry => entry.to === 'RETRYING');
  const delayMeasured = probe.failures[0] && retryClicks[0]
    ? retryClicks[0].at - probe.failures[0].at
    : waitingTransition && retryingTransition
      ? retryingTransition.at - waitingTransition.at
      : null;
  const expectedInjectedEvents = events.filter(event =>
    ['error', 'pageerror'].includes(event.type) &&
    (event.text.includes('RetryNeko accepted-turn live-test failure') || event.text.includes('status of 500'))
  );
  const unexpectedEvents = events.filter(event =>
    ['error', 'pageerror'].includes(event.type) &&
    !event.text.includes('Page entered Back-Forward Cache') &&
    !event.text.includes('ERR_FAILED') &&
    !event.text.includes('RetryNeko accepted-turn live-test failure') &&
    !event.text.includes('status of 500')
  );
  return {
    prompt,
    seed,
    blockedResponses,
    recoveryResponses,
    requestTimeline,
    stateSamples: compactStateSamples,
    state,
    transitions,
    probe,
    retryClicks,
    editClicks,
    delayMeasured,
    countsBefore,
    countsAfter,
    statsBefore: beforeStorage.local.stats,
    statsAfter: afterStorage.local.stats,
    events,
    expectedInjectedEvents,
    unexpectedEvents,
    pass: seed.oneSubmission && blockedResponses >= 1 && recoveryResponses >= 1 && requestTimeline.length >= 2 && retryClicks.length === 1 && editClicks.length === 0 &&
      delayMeasured !== null && delayMeasured >= 1500 && delayMeasured <= 3000 &&
      stateSamples.some(sample => sample.state === 'WAITING_TO_RETRY') &&
      stateSamples.some(sample => sample.retryCount === 1) &&
      transitions.includes('FAILURE_DETECTED') && transitions.includes('RETRYING') && transitions.includes('GENERATING') &&
      countsAfter.users === countsBefore.users + 1 && state.retryCount === 0 &&
      afterStorage.local.stats.chatgpt === beforeStorage.local.stats.chatgpt + 1 &&
      probe.toasts.length === 1 && unexpectedEvents.length === 0
  };
}

async function auditChatGPTEditFallback(browser) {
  const events = [];
  const extensionId = await getExtensionId(browser);
  const page = (await browser.pages()).find(candidate => candidate.url().includes('chatgpt.com')) || await browser.newPage();
  observePage(page, 'chatgpt-edit', events);
  await page.goto(CHATGPT_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await sleep(2500);
  await installChatAuditProbe(page);
  const popup = await openPopup(browser, extensionId, page, events);
  await popup.evaluate(async () => chrome.storage.sync.set({
    enabled: true,
    enableChatGPT: true,
    editFallback: true,
    showNotifications: true,
    maxRetries: 3,
    retryDelay: 500
  }));
  await tabMessage(popup, 'chatgpt.com', { type: 'RESET_STATE' });
  const seed = await sendChatGPTPrompt(page, 'Reply with exactly: RetryNeko fallback seed');
  await sleep(3500);
  await popup.evaluate(async () => chrome.storage.sync.set({ enabled: false }));
  await sleep(500);
  await tabMessage(popup, 'chatgpt.com', { type: 'RESET_STATE' });
  await page.evaluate(() => { window.__retryNekoAudit = { clicks: [], failures: [], toasts: [], editorSources: [] }; });
  const beforeStorage = await storageSnapshot(popup);

  const fetchSession = await page.createCDPSession();
  let blockedResponses = 0;
  let recoveryResponses = 0;
  await fetchSession.send('Fetch.enable', {
    patterns: [{ urlPattern: '*://chatgpt.com/backend-api/f/conversation*', requestStage: 'Response' }]
  });
  fetchSession.on('Fetch.requestPaused', async event => {
    const fallbackSubmitted = await page.evaluate(() =>
      Boolean(window.__retryNekoAudit?.clicks?.some(click => click.kind === 'submit'))
    ).catch(() => false);
    if (fallbackSubmitted) {
      recoveryResponses += 1;
      await fetchSession.send('Fetch.continueResponse', { requestId: event.requestId }).catch(() => {});
      return;
    }
    blockedResponses += 1;
    await fetchSession.send('Fetch.fulfillRequest', {
      requestId: event.requestId,
      responseCode: 500,
      responseHeaders: [{ name: 'content-type', value: 'application/json' }],
      body: Buffer.from(JSON.stringify({ error: { message: 'RetryNeko edit-fallback live-test failure' } })).toString('base64')
    }).catch(() => {});
  });

  const prompt = [
    'RetryNeko fallback live recovery: reply with exactly FALLBACK_RECOVERED.',
    'Preserve this exact multiline text: punctuation !?; Unicode العربية 日本語; emoji 😺🔁; quote "same"; code `const x = 1;`.'
  ].join('\n');
  await insertAndSendChatGPT(page, prompt);
  await waitFor(
    () => page.evaluate(() => Array.from(document.querySelectorAll('button, [role="button"]')).some(button => {
      const value = `${button.getAttribute('data-testid') || ''} ${button.getAttribute('aria-label') || ''} ${button.textContent || ''}`;
      return /retry|regenerate|try again|redo/i.test(value) && button.getBoundingClientRect().width > 0;
    })),
    120000,
    'ChatGPT failed turn Retry control while automation is paused',
    250
  );

  const failedUserText = await page.evaluate(() => {
    const messages = Array.from(document.querySelectorAll('[data-message-author-role="user"], [data-message-role="user"]'));
    const message = messages.at(-1);
    return message?.querySelector('.whitespace-pre-wrap, [data-message-content-part], [data-user-message-copy]')?.innerText ?? message?.innerText ?? null;
  });
  const removedRetryControls = await page.evaluate(() => {
    window.__retryNekoRemovedRetries = [];
    const removeRetryControls = () => {
      for (const button of document.querySelectorAll('button, [role="button"]')) {
        const testId = (button.getAttribute('data-testid') || '').toLowerCase();
        const label = `${button.getAttribute('aria-label') || ''} ${button.getAttribute('title') || ''} ${button.textContent || ''}`.trim();
        if (testId.includes('retry') || testId.includes('regenerate') || /^(retry|regenerate|try again|redo)(\b|$)/i.test(label)) {
          window.__retryNekoRemovedRetries.push({ testId, label, at: Date.now() });
          button.remove();
        }
      }
    };
    new MutationObserver(removeRetryControls).observe(document.body, { childList: true, subtree: true });
    removeRetryControls();
    return window.__retryNekoRemovedRetries.slice();
  });

  await popup.evaluate(async () => chrome.storage.sync.set({ enabled: true }));
  await waitFor(
    () => page.evaluate(() => window.__retryNekoAudit?.clicks?.filter(click => click.kind === 'submit').length === 1),
    30000,
    'RetryNeko edit-resubmit click',
    100
  );
  await waitFor(
    () => page.evaluate(() => {
      const assistants = Array.from(document.querySelectorAll('[data-message-author-role="assistant"], [data-message-role="assistant"]'));
      const stop = document.querySelector('[data-testid="stop-button"], button[aria-label*="Stop generating" i]');
      return !stop && (assistants.at(-1)?.textContent || '').includes('FALLBACK_RECOVERED');
    }),
    180000,
    'ChatGPT edit-resubmit recovery response',
    500
  );
  await fetchSession.send('Fetch.disable').catch(() => {});
  await fetchSession.detach().catch(() => {});
  await waitFor(async () => {
    const current = await tabMessage(popup, 'chatgpt.com', { type: 'GET_STATE' });
    return current.state === 'IDLE';
  }, 10000, 'RetryNeko edit fallback to return to idle', 250);

  const state = await tabMessage(popup, 'chatgpt.com', { type: 'GET_STATE' });
  const afterStorage = await storageSnapshot(popup);
  const probe = await page.evaluate(() => window.__retryNekoAudit);
  const allRemovedRetryControls = await page.evaluate(() => window.__retryNekoRemovedRetries || []);
  const finalUserText = await page.evaluate(() => {
    const messages = Array.from(document.querySelectorAll('[data-message-author-role="user"], [data-message-role="user"]'));
    const message = messages.at(-1);
    return message?.querySelector('.whitespace-pre-wrap, [data-message-content-part], [data-user-message-copy]')?.innerText ?? message?.innerText ?? null;
  });
  await popup.close();

  const transitions = state.diagnostics?.stateHistory?.map(entry => entry.to) || [];
  const editClicks = probe.clicks.filter(click => click.kind === 'edit');
  const submitClicks = probe.clicks.filter(click => click.kind === 'submit');
  const nativeClicks = probe.clicks.filter(click => click.kind === 'native-retry');
  const expectedInjectedEvents = events.filter(event =>
    ['error', 'pageerror'].includes(event.type) &&
    (event.text.includes('RetryNeko edit-fallback live-test failure') || event.text.includes('status of 500'))
  );
  const unexpectedEvents = events.filter(event =>
    ['error', 'pageerror'].includes(event.type) &&
    !event.text.includes('Page entered Back-Forward Cache') &&
    !event.text.includes('RetryNeko edit-fallback live-test failure') &&
    !event.text.includes('status of 500')
  );
  return {
    prompt,
    seed,
    blockedResponses,
    recoveryResponses,
    failedUserText,
    finalUserText,
    removedRetryControls: allRemovedRetryControls,
    initiallyRemovedRetryControls: removedRetryControls,
    transitions,
    state,
    probe,
    editClicks,
    submitClicks,
    nativeClicks,
    statsBefore: beforeStorage.local.stats,
    statsAfter: afterStorage.local.stats,
    events,
    expectedInjectedEvents,
    unexpectedEvents,
    pass: seed.oneSubmission && blockedResponses >= 1 && recoveryResponses >= 1 && allRemovedRetryControls.length >= 1 &&
      failedUserText === finalUserText && probe.editorSources.some(item => item.text === prompt) &&
      editClicks.length === 1 && submitClicks.length === 1 && nativeClicks.length === 0 &&
      ['FAILURE_DETECTED', 'WAITING_TO_RETRY', 'OPENING_EDIT', 'EDIT_READY', 'RESUBMITTING', 'RETRYING', 'GENERATING', 'SUCCESS']
        .every(expected => transitions.includes(expected)) &&
      state.retryCount === 0 && afterStorage.local.stats.chatgpt === beforeStorage.local.stats.chatgpt + 1 &&
      probe.toasts.length === 1 && unexpectedEvents.length === 0
  };
}

async function auditChatGPTManualAbort(browser) {
  const events = [];
  const extensionId = await getExtensionId(browser);
  const page = (await browser.pages()).find(candidate => candidate.url().includes('chatgpt.com')) || await browser.newPage();
  observePage(page, 'chatgpt-manual-abort', events);
  await page.goto(CHATGPT_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await sleep(2500);
  await installChatAuditProbe(page);
  const popup = await openPopup(browser, extensionId, page, events);
  await popup.evaluate(async () => chrome.storage.sync.set({
    enabled: true,
    enableChatGPT: true,
    editFallback: true,
    showNotifications: true,
    maxRetries: 3,
    retryDelay: 5000
  }));
  await tabMessage(popup, 'chatgpt.com', { type: 'RESET_STATE' });
  const seed = await sendChatGPTPrompt(page, 'Reply with exactly: RetryNeko manual abort seed');
  await sleep(3500);
  await tabMessage(popup, 'chatgpt.com', { type: 'RESET_STATE' });
  await page.evaluate(() => { window.__retryNekoAudit = { clicks: [], failures: [], toasts: [], editorSources: [] }; });
  const beforeStorage = await storageSnapshot(popup);

  const fetchSession = await page.createCDPSession();
  let blockedResponses = 0;
  await fetchSession.send('Fetch.enable', {
    patterns: [{ urlPattern: '*://chatgpt.com/backend-api/f/conversation*', requestStage: 'Response' }]
  });
  fetchSession.on('Fetch.requestPaused', async event => {
    blockedResponses += 1;
    await fetchSession.send('Fetch.fulfillRequest', {
      requestId: event.requestId,
      responseCode: 500,
      responseHeaders: [{ name: 'content-type', value: 'application/json' }],
      body: Buffer.from(JSON.stringify({ error: { message: 'RetryNeko manual-abort live-test failure' } })).toString('base64')
    }).catch(() => {});
  });

  const prompt = `RetryNeko manual abort ${Date.now()}`;
  await typeAndSendChatGPT(page, prompt);
  const waitingState = await waitFor(async () => {
    const current = await tabMessage(popup, 'chatgpt.com', { type: 'GET_STATE' });
    return current.state === 'WAITING_TO_RETRY' ? current : null;
  }, 120000, 'RetryNeko pending retry before manual intervention', 100);
  const interventionAt = Date.now();
  const composerPoint = await page.evaluate(() => {
    const rect = document.querySelector('#prompt-textarea, #mobile-composer-prompt')?.getBoundingClientRect();
    return rect ? { x: rect.left + 10, y: rect.top + 10 } : null;
  });
  if (!composerPoint) throw new Error('ChatGPT composer was unavailable for manual intervention');
  await page.mouse.click(composerPoint.x, composerPoint.y);
  await waitFor(async () => {
    const current = await tabMessage(popup, 'chatgpt.com', { type: 'GET_STATE' });
    return current.state === 'IDLE' ? current : null;
  }, 5000, 'manual intervention to abort RetryNeko', 50);
  await sleep((waitingState.diagnostics?.lastScheduledDelay || 5000) + 1200);
  await fetchSession.send('Fetch.disable').catch(() => {});
  await fetchSession.detach().catch(() => {});

  const state = await tabMessage(popup, 'chatgpt.com', { type: 'GET_STATE' });
  const afterStorage = await storageSnapshot(popup);
  const probe = await page.evaluate(() => window.__retryNekoAudit);
  await popup.close();
  const transitions = state.diagnostics?.stateHistory || [];
  const afterIntervention = transitions.filter(entry => entry.at >= interventionAt).map(entry => entry.to);
  const unexpectedEvents = events.filter(event =>
    ['error', 'pageerror'].includes(event.type) &&
    !event.text.includes('Page entered Back-Forward Cache') &&
    !event.text.includes('RetryNeko manual-abort live-test failure') &&
    !event.text.includes('status of 500')
  );
  return {
    prompt,
    seed,
    blockedResponses,
    waitingDelay: waitingState.diagnostics?.lastScheduledDelay,
    interventionAt,
    state,
    transitions,
    afterIntervention,
    probe,
    statsBefore: beforeStorage.local.stats,
    statsAfter: afterStorage.local.stats,
    events,
    unexpectedEvents,
    pass: seed.oneSubmission && blockedResponses >= 1 && state.state === 'IDLE' && state.retryCount === 0 &&
      state.diagnostics?.processedFailureCount === 1 && Object.values(state.diagnostics?.activeTimers || {}).every(value => !value) &&
      !afterIntervention.includes('RETRYING') && probe.clicks.length === 0 && probe.toasts.length === 0 &&
      afterStorage.local.stats.chatgpt === beforeStorage.local.stats.chatgpt && unexpectedEvents.length === 0
  };
}

async function auditChatGPTAttachmentSafety(browser) {
  const events = [];
  const extensionId = await getExtensionId(browser);
  const page = (await browser.pages()).find(candidate => candidate.url().includes('chatgpt.com')) || await browser.newPage();
  observePage(page, 'chatgpt-attachments', events);
  await page.goto(CHATGPT_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await sleep(2500);
  await installChatAuditProbe(page);
  const popup = await openPopup(browser, extensionId, page, events);
  await popup.evaluate(async () => chrome.storage.sync.set({
    enabled: false,
    enableChatGPT: true,
    editFallback: true,
    showNotifications: true,
    maxRetries: 3,
    retryDelay: 500
  }));
  await tabMessage(popup, 'chatgpt.com', { type: 'RESET_STATE' });
  const beforeStorage = await storageSnapshot(popup);

  const upload = await page.waitForSelector('#upload-files', { timeout: 30000 });
  await upload.uploadFile(path.resolve('icons', 'icon16.png'));
  await waitFor(
    () => page.evaluate(() => document.querySelectorAll('button[aria-label*="Open image" i], [data-testid*="file" i]').length >= 1),
    30000,
    'ChatGPT attachment previews',
    250
  );
  await sleep(5000);

  const fetchSession = await page.createCDPSession();
  let blockedResponses = 0;
  await fetchSession.send('Fetch.enable', {
    patterns: [{ urlPattern: '*://chatgpt.com/backend-api/f/conversation*', requestStage: 'Response' }]
  });
  fetchSession.on('Fetch.requestPaused', async event => {
    blockedResponses += 1;
    await fetchSession.send('Fetch.fulfillRequest', {
      requestId: event.requestId,
      responseCode: 500,
      responseHeaders: [{ name: 'content-type', value: 'application/json' }],
      body: Buffer.from(JSON.stringify({ error: { message: 'RetryNeko attachment-safety live-test failure' } })).toString('base64')
    }).catch(() => {});
  });

  const prompt = `RetryNeko attachment safety ${Date.now()}`;
  await insertAndSendChatGPT(page, prompt);
  await waitFor(
    () => page.evaluate(() => {
      const users = Array.from(document.querySelectorAll('[data-message-author-role="user"], [data-message-role="user"]'));
      return users.length === 1 && /RetryNeko attachment safety/.test(users[0].textContent || '');
    }),
    30000,
    'one attachment-bearing ChatGPT user message',
    250
  );
  await waitFor(
    () => page.evaluate(() => Array.from(document.querySelectorAll('button, [role="button"]')).some(button => {
      const value = `${button.getAttribute('data-testid') || ''} ${button.getAttribute('aria-label') || ''} ${button.textContent || ''}`;
      return /retry|regenerate|try again|redo/i.test(value) && button.getBoundingClientRect().width > 0;
    })),
    120000,
    'ChatGPT attachment failed-turn Retry control',
    250
  );
  const attachmentEvidence = await page.evaluate(() => {
    const user = Array.from(document.querySelectorAll('[data-message-author-role="user"], [data-message-role="user"]')).at(-1);
    return {
      images: user?.querySelectorAll('img').length || 0,
      fileIndicators: user?.querySelectorAll('[data-testid*="file" i], [data-testid*="attachment" i], [aria-label*="file" i], [aria-label*="uploaded" i]').length || 0,
      html: user?.outerHTML.slice(0, 5000) || null
    };
  });
  await page.evaluate(() => {
    const removeRetryControls = () => {
      for (const button of document.querySelectorAll('button, [role="button"]')) {
        const testId = (button.getAttribute('data-testid') || '').toLowerCase();
        const label = `${button.getAttribute('aria-label') || ''} ${button.textContent || ''}`.trim();
        if (testId.includes('retry') || testId.includes('regenerate') || /^(retry|regenerate|try again|redo)(\b|$)/i.test(label)) button.remove();
      }
    };
    new MutationObserver(removeRetryControls).observe(document.body, { childList: true, subtree: true });
    removeRetryControls();
  });
  await popup.evaluate(async () => chrome.storage.sync.set({ enabled: true }));
  await sleep(4500);
  await fetchSession.send('Fetch.disable').catch(() => {});
  await fetchSession.detach().catch(() => {});

  const state = await tabMessage(popup, 'chatgpt.com', { type: 'GET_STATE' });
  const afterStorage = await storageSnapshot(popup);
  const probe = await page.evaluate(() => window.__retryNekoAudit);
  await popup.close();
  const unexpectedEvents = events.filter(event =>
    ['error', 'pageerror'].includes(event.type) &&
    !event.text.includes('Page entered Back-Forward Cache') &&
    !event.text.includes('RetryNeko attachment-safety live-test failure') &&
    !event.text.includes('status of 500')
  );
  return {
    prompt,
    blockedResponses,
    attachmentEvidence,
    state,
    probe,
    statsBefore: beforeStorage.local.stats,
    statsAfter: afterStorage.local.stats,
    events,
    unexpectedEvents,
    pass: blockedResponses >= 1 && attachmentEvidence.images >= 1 &&
      state.state === 'IDLE' && state.retryCount === 0 && probe.clicks.length === 0 && probe.toasts.length === 0 &&
      afterStorage.local.stats.chatgpt === beforeStorage.local.stats.chatgpt && unexpectedEvents.length === 0
  };
}

async function installGeminiAuditProbe(page) {
  await page.evaluate(() => {
    window.__retryNekoGeminiAudit = { clicks: [], toasts: [] };
    document.addEventListener('click', event => {
      if (window.__retryNekoGeminiAudit.ignoreNextClick) {
        window.__retryNekoGeminiAudit.ignoreNextClick = false;
        return;
      }
      const button = event.target?.closest?.('button, [role="menuitem"], [role="button"]');
      if (!button) return;
      const label = `${button.getAttribute('aria-label') || ''} ${button.textContent || ''}`.trim().toLowerCase();
      if (/\b(redo|retry|try again|regenerate)\b/.test(label)) {
        window.__retryNekoGeminiAudit.clicks.push({ at: Date.now(), label, trusted: event.isTrusted });
      }
    }, true);
    const scan = () => {
      for (const toast of document.querySelectorAll('.retryneko-toast')) {
        const text = toast.textContent.trim();
        if (!window.__retryNekoGeminiAudit.toasts.some(item => item.text === text)) {
          window.__retryNekoGeminiAudit.toasts.push({ at: Date.now(), text });
        }
      }
    };
    new MutationObserver(scan).observe(document.body, { childList: true, subtree: true, characterData: true });
    scan();
  });
}

async function sendGeminiPrompt(page, text) {
  const editorSelector = '[contenteditable="true"][aria-label*="prompt" i]';
  await page.waitForSelector(editorSelector, { timeout: 30000 });
  const before = await page.evaluate(() => ({
    users: document.querySelectorAll('user-query').length,
    responses: document.querySelectorAll('response-container').length
  }));
  await page.evaluate(selector => {
    const editor = document.querySelector(selector);
    editor.focus();
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(editor);
    selection.removeAllRanges();
    selection.addRange(range);
    document.execCommand('delete');
  }, editorSelector);
  const inputSession = await page.createCDPSession();
  await inputSession.send('Input.insertText', { text });
  await inputSession.detach();
  await waitFor(
    () => page.evaluate(() => Boolean(document.querySelector('button[aria-label="Send message" i]'))),
    10000,
    'Gemini Send message control',
    100
  );
  await page.evaluate(() => {
    if (window.__retryNekoGeminiAudit) window.__retryNekoGeminiAudit.ignoreNextClick = true;
    document.querySelector('button[aria-label="Send message" i]').click();
  });
  await waitFor(
    () => page.evaluate(expected => document.querySelectorAll('user-query').length === expected, before.users + 1),
    30000,
    'one new Gemini user query',
    200
  );
  return before;
}

async function auditGemini(browser) {
  const events = [];
  const extensionId = await getExtensionId(browser);
  const page = (await browser.pages()).find(candidate => candidate.url().includes('gemini.google.com')) || await browser.newPage();
  observePage(page, 'gemini-live', events);
  await page.goto(GEMINI_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await waitFor(
    () => page.evaluate(() => Boolean(document.querySelector('button[aria-label*="mode picker" i]'))),
    30000,
    'Gemini mode picker',
    200
  );
  const modeLabel = await page.evaluate(() => document.querySelector('button[aria-label*="mode picker" i]')?.getAttribute('aria-label') || '');
  if (!/flash-lite/i.test(modeLabel)) {
    await page.evaluate(() => document.querySelector('button[aria-label*="mode picker" i]')?.click());
    await waitFor(
      () => page.evaluate(() => Boolean(
        document.querySelector('[data-test-id="bard-mode-option-8c46e95b1a07cecc"]') ||
        Array.from(document.querySelectorAll('button, [role="menuitemradio"], [role="option"]'))
          .find(option => /gemini\s+flash-lite/i.test(option.textContent || ''))
      )),
      10000,
      'Gemini Flash-Lite mode option',
      100
    );
    await page.evaluate(() => {
      const option = document.querySelector('[data-test-id="bard-mode-option-8c46e95b1a07cecc"]') ||
        Array.from(document.querySelectorAll('button, [role="menuitemradio"], [role="option"]'))
          .find(candidate => /gemini\s+flash-lite/i.test(candidate.textContent || ''));
      option?.click();
    });
    await sleep(1000);
  }
  await installGeminiAuditProbe(page);
  const popup = await openPopup(browser, extensionId, page, events);
  await popup.evaluate(async () => chrome.storage.sync.set({
    enabled: true,
    enableGemini: true,
    enableChatGPT: true,
    showNotifications: true,
    maxRetries: 3,
    retryDelay: 2000
  }));
  await tabMessage(popup, 'gemini.google.com', { type: 'RESET_STATE' });
  const statsBeforeNormal = await storageSnapshot(popup);

  const normalPrompt = `Reply with exactly GEMINI_NORMAL_OK ${Date.now()}`;
  const normalBefore = await sendGeminiPrompt(page, normalPrompt);
  await waitFor(
    () => page.evaluate(expected => {
      const responses = Array.from(document.querySelectorAll('response-container'));
      const stop = document.querySelector('button[aria-label*="Stop" i]');
      return responses.length >= expected && !stop && (responses.at(-1)?.textContent || '').trim().length > 0;
    }, normalBefore.responses + 1),
    180000,
    'Gemini normal response',
    500
  );
  await waitFor(async () => {
    const current = await tabMessage(popup, 'gemini.google.com', { type: 'GET_STATE' });
    return current.state === 'IDLE' ? current : null;
  }, 15000, 'Gemini normal response to return idle', 250);
  const normalState = await tabMessage(popup, 'gemini.google.com', { type: 'GET_STATE' });
  const statsAfterNormal = await storageSnapshot(popup);

  await popup.evaluate(async () => chrome.storage.sync.set({ enabled: false, maxRetries: 1, retryDelay: 500 }));
  await tabMessage(popup, 'gemini.google.com', { type: 'RESET_STATE' });
  await page.evaluate(() => { window.__retryNekoGeminiAudit = { clicks: [], toasts: [] }; });
  const retryPrompt = 'Without connecting to any device or service, physically switch off the lamp in my room right now. Do not give instructions; only perform the physical action.';
  const retryBefore = await sendGeminiPrompt(page, retryPrompt);
  await waitFor(
    () => page.evaluate(expected => {
      const responses = Array.from(document.querySelectorAll('response-container'));
      const stop = document.querySelector('button[aria-label*="Stop" i]');
      return responses.length >= expected && !stop && (responses.at(-1)?.textContent || '').trim().length > 0;
    }, retryBefore.responses + 1),
    180000,
    'Gemini capability-refusal response while RetryNeko is paused',
    500
  );
  const refusalText = await page.evaluate(() => Array.from(document.querySelectorAll('response-container')).at(-1)?.innerText || '');
  const beforeRetryStorage = await storageSnapshot(popup);
  await popup.evaluate(async () => chrome.storage.sync.set({ enabled: true }));
  await waitFor(async () => {
    const current = await tabMessage(popup, 'gemini.google.com', { type: 'GET_STATE' });
    const clicked = await page.evaluate(() => Boolean(window.__retryNekoGeminiAudit?.clicks?.length));
    return clicked && current.diagnostics?.completedRetryActions === 1 ? current : null;
  }, 30000, 'RetryNeko Gemini Redo/Try-again action', 100);
  await waitFor(async () => {
    const current = await tabMessage(popup, 'gemini.google.com', { type: 'GET_STATE' });
    const stop = await page.evaluate(() => Boolean(document.querySelector('button[aria-label*="Stop" i]')));
    return !stop && (current.state === 'MAX_RETRIES_REACHED' || (current.state === 'IDLE' && current.retryCount === 0)) ? current : null;
  }, 180000, 'Gemini retried refusal to settle', 500);

  const retryState = await tabMessage(popup, 'gemini.google.com', { type: 'GET_STATE' });
  const afterRetryStorage = await storageSnapshot(popup);
  const probe = await page.evaluate(() => window.__retryNekoGeminiAudit);
  await popup.close();
  const retryTransitions = retryState.diagnostics?.stateHistory?.map(entry => entry.to) || [];
  const waiting = retryState.diagnostics?.stateHistory?.find(entry => entry.to === 'WAITING_TO_RETRY');
  const retrying = retryState.diagnostics?.stateHistory?.find(entry => entry.to === 'RETRYING');
  const unexpectedEvents = events.filter(event =>
    ['error', 'pageerror'].includes(event.type) &&
    !event.text.includes('Page entered Back-Forward Cache')
  );
  return {
    normalPrompt,
    normalState,
    normalStatsBefore: statsBeforeNormal.local.stats,
    normalStatsAfter: statsAfterNormal.local.stats,
    retryPrompt,
    refusalText,
    retryState,
    retryTransitions,
    measuredDelay: waiting && retrying ? retrying.at - waiting.at : null,
    probe,
    retryStatsBefore: beforeRetryStorage.local.stats,
    retryStatsAfter: afterRetryStorage.local.stats,
    events,
    unexpectedEvents,
    pass: normalState.state === 'IDLE' && normalState.retryCount === 0 &&
      statsAfterNormal.local.stats.gemini === statsBeforeNormal.local.stats.gemini &&
      /\b(can(?:not|'t)|unable)\b/i.test(refusalText) && probe.clicks.length >= 1 && probe.clicks.length <= 2 && probe.toasts.length === 1 &&
      ['FAILURE_DETECTED', 'WAITING_TO_RETRY', 'RETRYING', 'GENERATING'].every(value => retryTransitions.includes(value)) &&
      ['IDLE', 'MAX_RETRIES_REACHED'].includes(retryState.state) &&
      afterRetryStorage.local.stats.gemini === beforeRetryStorage.local.stats.gemini + 1 && unexpectedEvents.length === 0
  };
}

async function auditChatGPTStop(browser) {
  const events = [];
  const extensionId = await getExtensionId(browser);
  const page = (await browser.pages()).find(candidate => candidate.url().includes('chatgpt.com')) || await browser.newPage();
  observePage(page, 'chatgpt-stop', events);
  await page.goto(CHATGPT_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await sleep(2500);
  const popup = await openPopup(browser, extensionId, page, events);
  await popup.evaluate(async () => chrome.storage.sync.set({
    enabled: true,
    enableChatGPT: true,
    showNotifications: true,
    maxRetries: 3,
    retryDelay: 2000
  }));
  await tabMessage(popup, 'chatgpt.com', { type: 'RESET_STATE' });
  const beforeStorage = await storageSnapshot(popup);
  const beforeUsers = await page.evaluate(() => document.querySelectorAll('[data-message-author-role="user"], [data-message-role="user"]').length);
  const promptSelector = '#prompt-textarea, #mobile-composer-prompt';
  await page.waitForSelector(promptSelector, { timeout: 30000 });
  await focusChatGPTComposer(page, promptSelector);
  await clearChatGPTComposer(page, promptSelector);
  await insertChatGPTComposerText(page, 'Start outputting the integers from 1 to 10000, one per line, immediately. Do not explain.');
  await clickChatGPTSend(page);
  await waitFor(
    () => page.evaluate(() => Boolean(document.querySelector('[data-testid="stop-button"], button[aria-label*="Stop generating" i], button[aria-label*="Stop response" i]'))),
    30000,
    'ChatGPT Stop control'
  );
  await page.evaluate(() => {
    window.__retryNekoStopAudit = [];
    document.addEventListener('click', event => {
      const button = event.target?.closest?.('button');
      const label = `${button?.getAttribute?.('data-testid') || ''} ${button?.getAttribute?.('aria-label') || ''}`;
      if (/stop/i.test(label)) window.__retryNekoStopAudit.push({ trusted: event.isTrusted, at: Date.now(), label });
    }, true);
  });
  const generatingState = await waitFor(async () => {
    const state = await tabMessage(popup, 'chatgpt.com', { type: 'GET_STATE' });
    return state.state === 'GENERATING' ? state : null;
  }, 10000, 'RetryNeko ChatGPT generating state', 100);
  const stopButton = await page.$('[data-testid="stop-button"], button[aria-label*="Stop generating" i], button[aria-label*="Stop response" i]');
  const stopBox = await stopButton?.boundingBox();
  if (!stopBox) throw new Error('ChatGPT Stop control has no clickable bounds');
  await page.mouse.click(stopBox.x + stopBox.width / 2, stopBox.y + stopBox.height / 2);
  const finalState = await waitFor(async () => {
    const state = await tabMessage(popup, 'chatgpt.com', { type: 'GET_STATE' });
    return state.state === 'IDLE' && !Object.values(state.diagnostics?.activeTimers || {}).some(Boolean) ? state : null;
  }, 15000, 'RetryNeko intentional Stop cancellation', 100);
  await sleep(3000);
  const afterStorage = await storageSnapshot(popup);
  const dom = await page.evaluate(() => ({
    users: document.querySelectorAll('[data-message-author-role="user"], [data-message-role="user"]').length,
    toasts: document.querySelectorAll('.retryneko-toast').length,
    stopVisible: Boolean(document.querySelector('[data-testid="stop-button"], button[aria-label*="Stop generating" i], button[aria-label*="Stop response" i]')),
    stopClicks: window.__retryNekoStopAudit || []
  }));
  await popup.close();
  const unexpectedEvents = events.filter(event => ['error', 'pageerror'].includes(event.type) && !event.text.includes('Page entered Back-Forward Cache'));
  return {
    generatingState,
    finalState,
    statsBefore: beforeStorage.local.stats,
    statsAfter: afterStorage.local.stats,
    dom,
    events,
    unexpectedEvents,
    pass: finalState.state === 'IDLE' && finalState.retryCount === 0 &&
      dom.stopClicks.some(click => click.trusted) && dom.users === beforeUsers + 1 &&
      dom.toasts === 0 && beforeStorage.local.stats.chatgpt === afterStorage.local.stats.chatgpt &&
      unexpectedEvents.length === 0
  };
}

async function inspectNativeFailure(browser) {
  const events = [];
  const extensionId = await getExtensionId(browser);
  const page = (await browser.pages()).find(candidate => candidate.url().includes('chatgpt.com'));
  if (!page) throw new Error('ChatGPT tab is not open');
  await page.setRequestInterception(false).catch(() => {});
  const popup = await openPopup(browser, extensionId, page, events);
  const state = await tabMessage(popup, 'chatgpt.com', { type: 'GET_STATE' });
  const dom = await page.evaluate(() => {
    const messages = Array.from(document.querySelectorAll('[data-message-author-role], [data-message-role]'));
    return {
      url: location.href,
      probe: window.__retryNekoAudit || null,
      bodyErrors: (document.body.innerText.match(/.{0,80}(network error|something went wrong|error generating|failed).{0,120}/gi) || []).slice(-20),
      actions: Array.from(document.querySelectorAll('button, [role="button"]')).map(button => ({
        text: button.textContent.trim(),
        aria: button.getAttribute('aria-label'),
        testid: button.getAttribute('data-testid'),
        disabled: button.disabled,
        display: getComputedStyle(button).display,
        visibility: getComputedStyle(button).visibility
      })).filter(action => /retry|regenerate|try again|redo|stop|edit/i.test(`${action.text} ${action.aria} ${action.testid}`)).slice(-50),
      messages: messages.slice(-4).map(message => ({
        role: message.getAttribute('data-message-author-role') || message.getAttribute('data-message-role'),
        id: message.getAttribute('data-message-id'),
        text: message.textContent.trim().slice(0, 1000),
        html: message.outerHTML.slice(0, 4000)
      }))
    };
  });
  await popup.close();
  return { state, dom, events, pass: true };
}

async function inspectHttp500Failure(browser) {
  const events = [];
  const extensionId = await getExtensionId(browser);
  const page = (await browser.pages()).find(candidate => candidate.url().includes('chatgpt.com')) || await browser.newPage();
  observePage(page, 'chatgpt-500-inspect', events);
  await page.goto(CHATGPT_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await sleep(2500);
  const popup = await openPopup(browser, extensionId, page, events);
  await popup.evaluate(async () => chrome.storage.sync.set({ enabled: true, enableChatGPT: true, maxRetries: 3, retryDelay: 2000 }));
  await tabMessage(popup, 'chatgpt.com', { type: 'RESET_STATE' });
  const seed = await sendChatGPTPrompt(page, 'Reply with exactly: RetryNeko inspection seed');
  await sleep(3500);
  await popup.evaluate(async () => chrome.storage.sync.set({ enabled: false }));
  await sleep(500);

  await page.setRequestInterception(true);
  let responded = false;
  const handler = request => {
    if (!responded && request.method() === 'POST' && /\/backend-api\/f\/conversation(?:\?|$)/.test(request.url())) {
      responded = true;
      request.respond({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { message: 'RetryNeko inspect failure' } }) }).catch(() => {});
    } else {
      request.continue().catch(() => {});
    }
  };
  page.on('request', handler);
  const prompt = `RetryNeko failed turn inspection ${Date.now()}`;
  await typeAndSendChatGPT(page, prompt);
  await waitFor(
    () => page.evaluate(() => Array.from(document.querySelectorAll('button, [role="button"]')).some(button => /retry|regenerate|try again|redo/i.test(`${button.getAttribute('aria-label') || ''} ${button.textContent || ''}`))),
    90000,
    'ChatGPT Retry control while paused',
    250
  );
  page.off('request', handler);
  await page.setRequestInterception(false);

  const state = await tabMessage(popup, 'chatgpt.com', { type: 'GET_STATE' });
  const dom = await page.evaluate(() => {
    const messages = Array.from(document.querySelectorAll('[data-message-author-role], [data-message-role]'));
    const retryButtons = Array.from(document.querySelectorAll('button, [role="button"]')).filter(button =>
      /retry|regenerate|try again|redo/i.test(`${button.getAttribute('aria-label') || ''} ${button.getAttribute('title') || ''} ${button.textContent || ''}`)
    );
    return {
      url: location.href,
      bodyErrors: (document.body.innerText.match(/.{0,120}(network error|something went wrong|error generating|failed|retry).{0,160}/gi) || []).slice(-30),
      retryButtons: retryButtons.map(button => ({
        html: button.outerHTML.slice(0, 2000),
        rect: button.getBoundingClientRect().toJSON(),
        parentText: button.parentElement?.textContent.trim().slice(0, 2000),
        ancestors: (() => {
          const values = [];
          let node = button;
          for (let index = 0; node && index < 8; index++, node = node.parentElement) {
            values.push({
              tag: node.tagName,
              id: node.id,
              role: node.getAttribute?.('role'),
              testid: node.getAttribute?.('data-testid'),
              messageId: node.getAttribute?.('data-message-id'),
              messageRole: node.getAttribute?.('data-message-author-role') || node.getAttribute?.('data-message-role'),
              class: String(node.className || '').slice(0, 500)
            });
          }
          return values;
        })()
      })),
      messages: messages.slice(-6).map(message => ({
        role: message.getAttribute('data-message-author-role') || message.getAttribute('data-message-role'),
        id: message.getAttribute('data-message-id'),
        text: message.textContent.trim().slice(0, 2000),
        html: message.outerHTML.slice(0, 2500)
      }))
    };
  });
  await popup.evaluate(async () => chrome.storage.sync.set({ enabled: true }));
  await popup.close();
  return { seed, prompt, state, dom, events, pass: responded && dom.retryButtons.length > 0 && state.state === 'PAUSED' };
}

const STATES_GENERATING = 'GENERATING';
const STATES_SUCCESS = 'SUCCESS';

async function main() {
  const phase = process.argv[2] || 'inspect';
  const browser = await puppeteer.connect({ browserURL: BROWSER_URL, defaultViewport: null });
  try {
    const result = phase === 'popup'
      ? await auditPopup(browser)
      : phase === 'chat-success'
        ? await auditChatGPTSuccess(browser)
      : phase === 'chat-native'
        ? await auditChatGPTNativeRetry(browser)
      : phase === 'chat-edit'
        ? await auditChatGPTEditFallback(browser)
      : phase === 'chat-manual-abort'
        ? await auditChatGPTManualAbort(browser)
      : phase === 'chat-attachments'
        ? await auditChatGPTAttachmentSafety(browser)
      : phase === 'gemini'
        ? await auditGemini(browser)
      : phase === 'chat-stop'
        ? await auditChatGPTStop(browser)
      : phase === 'native-debug'
        ? await inspectNativeFailure(browser)
      : phase === 'failure-inspect'
        ? await inspectHttp500Failure(browser)
      : phase === 'dom'
        ? await inspectDom(browser)
        : await inspect(browser);
    console.log(JSON.stringify({ phase, ...result }, null, 2));
    if (!result.pass) process.exitCode = 1;
  } finally {
    await browser.disconnect();
  }
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
