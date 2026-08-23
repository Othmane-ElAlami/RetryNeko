(() => {
  // src/content/adapters/base-adapter.js
  var BaseAdapter = class {
    constructor() {
      this.name = "BaseAdapter";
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
      if (node.getAttribute?.("aria-hidden") === "true") return false;
      if (node.closest?.('[aria-hidden="true"], [inert]')) return false;
      for (let current = node; current && current !== document; current = current.parentElement) {
        const style = window.getComputedStyle?.(current);
        if (style && (style.display === "none" || style.visibility === "hidden")) return false;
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
      if (!responseNode) return null;
      return responseNode.getAttribute("data-message-id") || responseNode.getAttribute("data-id") || responseNode.textContent.substring(0, 50);
    }
  };

  // src/content/adapters/chatgpt-adapter.js
  var MESSAGE_SELECTOR = "[data-message-author-role], [data-message-role]";
  var ASSISTANT_SELECTOR = '[data-message-author-role="assistant"], [data-message-role="assistant"]';
  var USER_SELECTOR = '[data-message-author-role="user"], [data-message-role="user"]';
  var FAILURE_SIGNATURES = [
    "may violate our guardrails",
    "violate our content policies",
    "image generation failed",
    "something went wrong",
    "network error",
    "there was an error generating",
    "failed to generate",
    "this content can't be shown",
    "this content can\u2019t be shown",
    "this content cannot be shown"
  ];
  var ChatGPTAdapter = class extends BaseAdapter {
    constructor() {
      super();
      this.name = "ChatGPT";
    }
    isSupported() {
      return ["chatgpt.com", "chat.openai.com"].includes(window.location.hostname);
    }
    getConversationRoot() {
      return document.querySelector("main") || document.body;
    }
    getLatestAssistantResponse() {
      const messages = Array.from(document.querySelectorAll(ASSISTANT_SELECTOR));
      return messages.at(-1) || null;
    }
    isGenerating() {
      const stopButtons = Array.from(document.querySelectorAll(
        '[data-testid="stop-button"], button[aria-label*="Stop generating" i], button[aria-label*="Stop response" i]'
      ));
      if (stopButtons.some((button) => this.isUsableElement(button))) return true;
      const latest = this.getLatestAssistantResponse();
      if (latest?.matches(".result-streaming") || latest?.querySelector(".result-streaming")) return true;
      const sendButton = document.querySelector('[data-testid="send-button"]');
      return !!sendButton?.querySelector('svg path[d*="M3 3h18v18H3z"]');
    }
    isStopAction(target) {
      const button = target?.closest?.("button");
      if (!button) return false;
      const label = `${button.getAttribute("data-testid") || ""} ${button.getAttribute("aria-label") || ""}`.toLowerCase();
      return label.includes("stop-button") || label.includes("stop generating") || label.includes("stop response");
    }
    detectFailure(responseNode) {
      if (document.body.getAttribute("data-test-force-failure") === "true") return true;
      const recentMessages = Array.from(document.querySelectorAll(MESSAGE_SELECTOR)).slice(-2);
      const scopes = /* @__PURE__ */ new Set([responseNode, ...recentMessages]);
      for (const message of recentMessages) {
        const turn = message?.closest('article, [data-testid^="conversation-turn"], [data-message-id]');
        if (turn) scopes.add(turn);
      }
      for (const scope of scopes) {
        if (!scope) continue;
        const text = (scope.textContent || "").toLowerCase();
        if (FAILURE_SIGNATURES.some((signature) => text.includes(signature))) return true;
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
      if (nativeButton) return { type: "native", node: nativeButton };
      if (!settings?.editFallback) return null;
      const userMessage = this._getPrecedingUserMessage(responseNode);
      if (!userMessage || this._hasAttachments(userMessage)) return null;
      const editTarget = userMessage.closest('[data-testid^="conversation-turn"]') || userMessage;
      return { type: "edit-resubmit", node: editTarget, captureEditorText: true };
    }
    _findNativeRetryButton(responseNode) {
      const isRetryButton = (button) => {
        if (!this.isUsableElement(button)) return false;
        const testId = (button.getAttribute("data-testid") || "").toLowerCase();
        const label = (button.getAttribute("aria-label") || button.getAttribute("title") || button.textContent || "").toLowerCase().trim();
        return testId.includes("retry") || testId.includes("regenerate") || /^(retry|regenerate|try again|redo)(\b|$)/i.test(label);
      };
      const localScope = responseNode.closest('[data-testid^="conversation-turn"], article') || responseNode.parentElement || responseNode;
      const localButton = Array.from(localScope.querySelectorAll('button, [role="button"]')).find(isRetryButton);
      return localButton || null;
    }
    _getPrecedingUserMessage(responseNode) {
      const messages = Array.from(document.querySelectorAll(MESSAGE_SELECTOR));
      let responseIndex = messages.findIndex((message) => message === responseNode || message.contains(responseNode));
      if (responseIndex < 0) responseIndex = messages.length;
      for (let index = responseIndex - 1; index >= 0; index--) {
        const role = messages[index].getAttribute("data-message-author-role") || messages[index].getAttribute("data-message-role");
        if (role === "user") return messages[index];
      }
      return Array.from(document.querySelectorAll(USER_SELECTOR)).at(-1) || null;
    }
    _hasAttachments(userMessage) {
      return !!userMessage.querySelector([
        "img",
        "video",
        "audio",
        '[data-testid*="attachment" i]',
        '[data-testid*="file" i]',
        "[data-attachment-id]",
        "[data-file-id]",
        '[class*="attachment" i]',
        '[class*="file-preview" i]',
        '[aria-label*="attachment" i]',
        '[aria-label*="uploaded file" i]',
        '[aria-label*="file" i]',
        'a[href*="/files/"]',
        "a[download]"
      ].join(","));
    }
    async openEditMode(userMessage, isStillAllowed = () => true) {
      const events = ["pointerenter", "pointerover", "mouseenter", "mouseover", "mousemove"];
      for (const type of events) {
        const EventCtor = type.startsWith("pointer") && typeof PointerEvent !== "undefined" ? PointerEvent : MouseEvent;
        userMessage.dispatchEvent(new EventCtor(type, { bubbles: true, cancelable: true, pointerType: "mouse" }));
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
      if (!isStillAllowed()) return false;
      const editButton = Array.from(userMessage.querySelectorAll('button, [role="button"]')).find((button) => {
        if (!this.isUsableElement(button)) return false;
        const label = `${button.getAttribute("aria-label") || ""} ${button.getAttribute("title") || ""} ${button.textContent || ""}`.toLowerCase();
        return /(^|\s)edit(\s|$)/.test(label) && !label.includes("more actions");
      });
      if (!editButton || !isStillAllowed()) return false;
      editButton.click();
      return true;
    }
    getEditorState(userMessage) {
      const editor = userMessage.querySelector('textarea, [contenteditable="true"]');
      if (!editor) return null;
      const text = editor.tagName.toLowerCase() === "textarea" ? editor.value : editor.innerText ?? editor.textContent ?? "";
      const submitButton = Array.from(userMessage.querySelectorAll("button")).find((button) => {
        if (!this.isUsableElement(button)) return false;
        const testId = (button.getAttribute("data-testid") || "").toLowerCase();
        const label = `${button.getAttribute("aria-label") || ""} ${button.textContent || ""}`.toLowerCase();
        return testId.includes("send") || /\b(send|submit|save)\b/.test(label);
      });
      if (!submitButton) return null;
      return { text, submitBtn: submitButton };
    }
    async executeRetry(action, isStillAllowed = () => true) {
      if (action?.type !== "native" || !this.isUsableElement(action.node) || !isStillAllowed()) return false;
      const previousResponse = this.getLatestAssistantResponse();
      const previousFingerprint = this.getResponseFingerprint(previousResponse);
      action.node.click();
      for (let attempt = 0; attempt < 30; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 100));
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
      return responseNode.getAttribute("data-message-id") || super.getResponseFingerprint(responseNode);
    }
  };

  // src/content/adapters/gemini-adapter.js
  var FAILURE_SIGNATURES2 = [
    "i cannot fulfill this request",
    "i am unable to generate",
    "safety guidelines strictly prohibit",
    "something went wrong",
    "network error",
    "failed to generate",
    "i can't ",
    "i cannot ",
    "i'm unable to ",
    "i am unable to "
  ];
  var CAPABILITY_FAILURE = /(?:\b(?:can't|cannot|unable to)\b.{0,120}\b(?:physically|reach|interact|access|perform|connect|control)\b|\b(?:physically|reach|interact|access|perform|connect|control)\b.{0,120}\b(?:can't|cannot|unable)\b)/i;
  var GeminiAdapter = class extends BaseAdapter {
    constructor() {
      super();
      this.name = "Gemini";
    }
    isSupported() {
      return window.location.hostname === "gemini.google.com";
    }
    getConversationRoot() {
      return document.querySelector("chat-window, message-list, .chat-history, main") || document.body;
    }
    getLatestAssistantResponse() {
      const preferredSelectors = ["response-container", '[data-author-role="model"]', ".model-response", "message-content:not([is-user])"];
      for (const selector of preferredSelectors) {
        const responses = Array.from(document.querySelectorAll(selector));
        if (responses.length > 0) return responses.at(-1);
      }
      const bubbles = Array.from(document.querySelectorAll('.message-bubble, .chat-bubble, [role="article"]'));
      return bubbles.at(-1) || null;
    }
    isGenerating() {
      const stopButtons = Array.from(document.querySelectorAll('button[aria-label*="Stop" i]'));
      if (stopButtons.some((button) => this.isUsableElement(button))) return true;
      return Array.from(document.querySelectorAll('mat-spinner, .gmat-mdc-circular-progress, [role="progressbar"]')).some((loader) => this.isUsableElement(loader));
    }
    isStopAction(target) {
      const button = target?.closest?.("button");
      return !!button && /stop/i.test(button.getAttribute("aria-label") || "");
    }
    detectFailure(responseNode) {
      if (!responseNode) return false;
      const text = (responseNode.textContent || "").toLowerCase();
      if (FAILURE_SIGNATURES2.some((signature) => text.includes(signature)) || CAPABILITY_FAILURE.test(text)) return true;
      const structuralError = responseNode.querySelector('[role="alert"], [aria-live="assertive"], [class*="error" i]');
      return !!structuralError && this.isUsableElement(structuralError);
    }
    getRetryAction(responseNode) {
      if (!responseNode) return null;
      const isRedoButton = (button) => {
        if (!this.isUsableElement(button)) return false;
        const testId = (button.getAttribute("data-test-id") || button.getAttribute("data-testid") || "").toLowerCase();
        const label = (button.getAttribute("aria-label") || button.getAttribute("title") || button.textContent || "").toLowerCase();
        return testId.includes("redo") || /\b(redo|retry|regenerate)\b/.test(label);
      };
      const localButton = Array.from(responseNode.querySelectorAll('button, [role="button"]')).find(isRedoButton);
      return localButton ? { type: "native", node: localButton } : null;
    }
    async executeRetry(action, isStillAllowed = () => true) {
      if (action?.type !== "native" || !this.isUsableElement(action.node) || !isStillAllowed()) return false;
      const previousResponse = this.getLatestAssistantResponse();
      const previousFingerprint = this.getResponseFingerprint(previousResponse);
      let menuClicked = false;
      action.node.click();
      for (let attempt = 0; attempt < 30; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        if (!isStillAllowed()) return false;
        if (!menuClicked) {
          const menuItem = Array.from(document.querySelectorAll(
            'button[role="menuitem"], [role="menuitem"], .mat-mdc-menu-item'
          )).find((item) => {
            if (!this.isUsableElement(item)) return false;
            const label = (item.textContent || item.getAttribute("aria-label") || "").toLowerCase();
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
      const explicitId = responseNode.id || responseNode.getAttribute("data-id") || responseNode.getAttribute("data-message-id");
      if (explicitId) return explicitId;
      if (!this._nodeIds) {
        this._nodeIds = /* @__PURE__ */ new WeakMap();
        this._nextNodeId = 1;
      }
      if (!this._nodeIds.has(responseNode)) {
        this._nodeIds.set(responseNode, `gemini_node_${this._nextNodeId++}`);
      }
      return this._nodeIds.get(responseNode);
    }
  };

  // src/shared/logger.js
  var Logger = class {
    static debugMode = false;
    static log(context, message, ...args) {
      if (this.debugMode) {
        console.log(`[RetryNeko][${context}] ${message}`, ...args);
      }
    }
    static warn(context, message, ...args) {
      if (this.debugMode) {
        console.warn(`[RetryNeko][${context}] ${message}`, ...args);
      }
    }
    static error(context, message, ...args) {
      console.error(`[RetryNeko][${context}] ${message}`, ...args);
    }
  };

  // src/shared/settings.js
  var DEFAULT_SETTINGS = {
    enabled: true,
    maxRetries: 5,
    retryDelay: 2e3,
    enableChatGPT: true,
    enableGemini: true,
    editFallback: true,
    showNotifications: true
  };
  var SETTINGS_LIMITS = {
    maxRetries: { min: 1, max: 20 },
    retryDelay: { min: 500, max: 3e4 }
  };
  function sanitizeSettingValue(key, value, fallback = DEFAULT_SETTINGS[key]) {
    if (["enabled", "enableChatGPT", "enableGemini", "editFallback", "showNotifications"].includes(key)) {
      return typeof value === "boolean" ? value : fallback;
    }
    if (key === "maxRetries" || key === "retryDelay") {
      const numericValue = Number(value);
      if (!Number.isFinite(numericValue)) return fallback;
      const { min, max } = SETTINGS_LIMITS[key];
      return Math.min(max, Math.max(min, Math.round(numericValue)));
    }
    return value;
  }
  function sanitizeSettings(settings = {}) {
    const sanitized = {};
    for (const [key, defaultValue] of Object.entries(DEFAULT_SETTINGS)) {
      sanitized[key] = sanitizeSettingValue(key, settings[key], defaultValue);
    }
    return sanitized;
  }
  var Settings = class {
    static async get() {
      const data = await chrome.storage.sync.get(DEFAULT_SETTINGS);
      const sanitized = sanitizeSettings({ ...DEFAULT_SETTINGS, ...data });
      const repairs = {};
      for (const key of Object.keys(DEFAULT_SETTINGS)) {
        if (Object.prototype.hasOwnProperty.call(data, key) && data[key] !== sanitized[key]) {
          repairs[key] = sanitized[key];
        }
      }
      if (Object.keys(repairs).length > 0) {
        await chrome.storage.sync.set(repairs);
      }
      return sanitized;
    }
    static async set(settings) {
      const current = await this.get();
      const next = sanitizeSettings({ ...current, ...settings });
      const knownKeys = Object.keys(settings).filter((key) => key in DEFAULT_SETTINGS);
      const valuesToStore = Object.fromEntries(knownKeys.map((key) => [key, next[key]]));
      if (knownKeys.length > 0) {
        await chrome.storage.sync.set(valuesToStore);
      }
      return next;
    }
    static onChange(callback) {
      const listener = (changes, area) => {
        if (area === "sync") {
          const newSettings = {};
          for (const [key, { newValue }] of Object.entries(changes)) {
            if (key in DEFAULT_SETTINGS) {
              newSettings[key] = sanitizeSettingValue(key, newValue, DEFAULT_SETTINGS[key]);
            }
          }
          if (Object.keys(newSettings).length > 0) callback(newSettings);
        }
      };
      chrome.storage.onChanged.addListener(listener);
      return () => chrome.storage.onChanged.removeListener?.(listener);
    }
  };

  // src/shared/stats.js
  var DEFAULT_STATS = { chatgpt: 0, gemini: 0 };
  var Stats = class {
    static async get() {
      const data = await chrome.storage.local.get("stats");
      return { ...DEFAULT_STATS, ...data.stats || {} };
    }
    static async increment(platform) {
      if (chrome.runtime?.sendMessage) {
        try {
          const response = await chrome.runtime.sendMessage({ type: "INCREMENT_STAT", platform });
          if (response?.stats) return response.stats;
        } catch (_) {
        }
      }
      return this.incrementDirect(platform);
    }
    static async incrementDirect(platform) {
      const stats = await this.get();
      if (typeof stats[platform] !== "undefined") {
        stats[platform]++;
        await chrome.storage.local.set({ stats });
      }
      return stats;
    }
    static onChange(callback) {
      const listener = (changes, area) => {
        if (area === "local" && changes.stats) {
          callback(changes.stats.newValue);
        }
      };
      chrome.storage.onChanged.addListener(listener);
      return () => chrome.storage.onChanged.removeListener?.(listener);
    }
  };

  // src/content/retry-engine.js
  var STATES = {
    IDLE: "IDLE",
    GENERATING: "GENERATING",
    FAILURE_DETECTED: "FAILURE_DETECTED",
    WAITING_TO_RETRY: "WAITING_TO_RETRY",
    OPENING_EDIT: "OPENING_EDIT",
    EDIT_READY: "EDIT_READY",
    RESUBMITTING: "RESUBMITTING",
    RETRYING: "RETRYING",
    SUCCESS: "SUCCESS",
    MAX_RETRIES_REACHED: "MAX_RETRIES_REACHED",
    PAUSED: "PAUSED"
  };
  var ACTIVE_AUTOMATION_STATES = /* @__PURE__ */ new Set([
    STATES.FAILURE_DETECTED,
    STATES.WAITING_TO_RETRY,
    STATES.OPENING_EDIT,
    STATES.EDIT_READY,
    STATES.RESUBMITTING,
    STATES.RETRYING
  ]);
  var RetryEngine = class {
    constructor(adapter, notifications2) {
      this.adapter = adapter;
      this.notifications = notifications2;
      this.state = STATES.IDLE;
      this.retryCount = 0;
      this.settings = null;
      this.observer = null;
      this.retryTimer = null;
      this.editDeadlineTimer = null;
      this.editSubmitTimer = null;
      this.successTimer = null;
      this.currentFingerprint = null;
      this.currentEditTarget = null;
      this.originalText = null;
      this.captureEditorText = false;
      this.processedFailures = /* @__PURE__ */ new Set();
      this.suppressNextFailure = false;
      this.isLocked = false;
      this.started = false;
      this.isStopped = false;
      this.automationVersion = 0;
      this.currentUrl = window.location.href;
      this.runtimeId = null;
      this.onStateChange = () => {
      };
      this.stateHistory = [{ from: null, to: STATES.IDLE, retryCount: 0, at: Date.now() }];
      this.diagnostics = {
        mutationBatches: 0,
        processRuns: 0,
        completedRetryActions: 0,
        lastScheduledDelay: null
      };
      this._processing = false;
      this._processAgain = false;
      this._handleMutations = this._debounce(() => this._processDOM(), 250);
    }
    async start(onStateChangeCallback = () => {
    }) {
      if (this.started) return;
      this.started = true;
      this.isStopped = false;
      this.onStateChange = onStateChangeCallback;
      this.runtimeId = chrome.runtime?.id || null;
      this.settings = await Settings.get();
      this._setupUserInteractionListeners();
      this._unsubscribeSettings = Settings.onChange((newSettings) => {
        this.settings = { ...this.settings, ...newSettings };
        if (!this._automationAllowed()) {
          this._cancelPendingAutomation();
          this.isLocked = false;
          this._setState(STATES.PAUSED);
          return;
        }
        if (!this.settings.editFallback && [STATES.OPENING_EDIT, STATES.EDIT_READY, STATES.RESUBMITTING].includes(this.state)) {
          this.abortRetry();
          return;
        }
        if (this.retryCount >= this.settings.maxRetries && ACTIVE_AUTOMATION_STATES.has(this.state)) {
          this._cancelPendingAutomation();
          this.isLocked = false;
          this._setState(STATES.MAX_RETRIES_REACHED);
          return;
        }
        if (this.state === STATES.PAUSED) {
          this._setState(STATES.IDLE);
        }
        this._processDOM();
      });
      if (!this._automationAllowed()) this._setState(STATES.PAUSED);
      this._startObserving();
      await this._processDOM();
    }
    stop() {
      this.started = false;
      this.isStopped = true;
      this.observer?.disconnect();
      this.observer = null;
      this._handleMutations.cancel();
      this._cancelPendingAutomation();
      this._removeUserInteractionListeners();
      this._unsubscribeSettings?.();
      this._unsubscribeSettings = null;
      this.isLocked = false;
    }
    getDiagnostics() {
      return {
        ...this.diagnostics,
        stateHistory: this.stateHistory.slice(),
        activeTimers: {
          retry: !!this.retryTimer,
          editDeadline: !!this.editDeadlineTimer,
          editSubmit: !!this.editSubmitTimer,
          success: !!this.successTimer
        },
        processedFailureCount: this.processedFailures.size,
        url: this.currentUrl
      };
    }
    _automationAllowed() {
      if (this.isStopped || !this.settings?.enabled) return false;
      if (this.adapter.name === "ChatGPT") return this.settings.enableChatGPT !== false;
      if (this.adapter.name === "Gemini") return this.settings.enableGemini !== false;
      return false;
    }
    _setState(newState, force = false) {
      if (this.state === newState && !force) return;
      const previousState = this.state;
      if (previousState !== newState) {
        Logger.log("Engine", `State transition: ${previousState} -> ${newState}`);
        this.state = newState;
        this.stateHistory.push({ from: previousState, to: newState, retryCount: this.retryCount, at: Date.now() });
        if (this.stateHistory.length > 100) this.stateHistory.shift();
      }
      this.onStateChange(this.state, this.retryCount);
    }
    _startObserving() {
      this.observer?.disconnect();
      this.observer = new MutationObserver(() => {
        this.diagnostics.mutationBatches++;
        this._handleMutations();
      });
      this.observer.observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ["class", "style", "disabled", "aria-hidden", "aria-busy"]
      });
    }
    _setupUserInteractionListeners() {
      this._userInteractionHandler = (event) => {
        if (!event.isTrusted) return;
        if (this.state === STATES.GENERATING && this.adapter.isStopAction(event.target)) {
          const response = this.adapter.getLatestAssistantResponse();
          const fingerprint = this.adapter.getResponseFingerprint(response);
          if (fingerprint) this.processedFailures.add(fingerprint);
          this.suppressNextFailure = true;
          this._cancelPendingAutomation();
          this.isLocked = false;
          this._setState(STATES.IDLE);
          return;
        }
        if (ACTIVE_AUTOMATION_STATES.has(this.state)) {
          Logger.log("Engine", `Manual ${event.type} detected; cancelling automation.`);
          if (this.currentFingerprint) this.processedFailures.add(this.currentFingerprint);
          this.abortRetry();
        }
      };
      this._navigationHandler = () => {
        this.currentUrl = window.location.href;
        this.resetState();
      };
      document.addEventListener("click", this._userInteractionHandler, true);
      document.addEventListener("keydown", this._userInteractionHandler, true);
      window.addEventListener("popstate", this._navigationHandler);
      window.addEventListener("hashchange", this._navigationHandler);
    }
    _removeUserInteractionListeners() {
      if (!this._userInteractionHandler) return;
      document.removeEventListener("click", this._userInteractionHandler, true);
      document.removeEventListener("keydown", this._userInteractionHandler, true);
      window.removeEventListener("popstate", this._navigationHandler);
      window.removeEventListener("hashchange", this._navigationHandler);
      this._userInteractionHandler = null;
      this._navigationHandler = null;
    }
    resetState() {
      this._cancelPendingAutomation();
      this.retryCount = 0;
      this.currentFingerprint = null;
      this.currentEditTarget = null;
      this.originalText = null;
      this.captureEditorText = false;
      this.processedFailures.clear();
      this.suppressNextFailure = false;
      this.isLocked = false;
      this._setState(this._automationAllowed() ? STATES.IDLE : STATES.PAUSED, true);
    }
    abortRetry() {
      this._cancelPendingAutomation();
      this.currentEditTarget = null;
      this.originalText = null;
      this.captureEditorText = false;
      this.isLocked = false;
      this._setState(this._automationAllowed() ? STATES.IDLE : STATES.PAUSED);
    }
    async _processDOM() {
      if (this._processing) {
        this._processAgain = true;
        return;
      }
      this._processing = true;
      try {
        do {
          this._processAgain = false;
          await this._processDOMOnce();
        } while (this._processAgain);
      } finally {
        this._processing = false;
      }
    }
    async _processDOMOnce() {
      this.diagnostics.processRuns++;
      try {
        if (this.runtimeId && chrome.runtime?.id !== this.runtimeId) {
          this.stop();
          return;
        }
      } catch (_) {
        this.stop();
        return;
      }
      if (window.location.href !== this.currentUrl) {
        this.currentUrl = window.location.href;
        this.resetState();
        return;
      }
      if (!this._automationAllowed() || this.state === STATES.PAUSED || this.isLocked) return;
      if (this.state === STATES.OPENING_EDIT) {
        this._handleEditStage();
        return;
      }
      if (this.state === STATES.EDIT_READY || this.state === STATES.RESUBMITTING) return;
      const isGenerating = this.adapter.isGenerating();
      const latestResponse = this.adapter.getLatestAssistantResponse();
      if (!latestResponse) {
        if (isGenerating) {
          this.suppressNextFailure = false;
          this._setState(STATES.GENERATING);
        }
        return;
      }
      const fingerprint = this.adapter.getResponseFingerprint(latestResponse);
      const isFailure = this.adapter.detectFailure(latestResponse);
      if (isFailure) {
        if (this.suppressNextFailure) {
          if (fingerprint) this.processedFailures.add(fingerprint);
          this.suppressNextFailure = false;
          this._setState(STATES.IDLE);
          return;
        }
        if (this.state === STATES.RETRYING && this.processedFailures.has(fingerprint) && this.adapter.isGenerating()) {
          this.processedFailures.delete(fingerprint);
          this.currentFingerprint = fingerprint;
          this._setState(STATES.GENERATING);
          return;
        }
        if (this.processedFailures.has(fingerprint) || [STATES.WAITING_TO_RETRY, STATES.RETRYING].includes(this.state)) return;
        const retryAction = this.adapter.getRetryAction(latestResponse, this.settings);
        if (!retryAction) {
          if (this.state === STATES.GENERATING && this.retryCount === 0) this._setState(STATES.IDLE);
          return;
        }
        if (this.retryCount >= this.settings.maxRetries) {
          this._setState(STATES.MAX_RETRIES_REACHED);
          return;
        }
        this.currentFingerprint = fingerprint;
        this._setState(STATES.FAILURE_DETECTED);
        this._scheduleRetry(fingerprint);
        return;
      }
      if (isGenerating) {
        if (this.state === STATES.WAITING_TO_RETRY) {
          this._cancelPendingAutomation();
          this.isLocked = false;
        }
        if ([STATES.IDLE, STATES.SUCCESS, STATES.MAX_RETRIES_REACHED].includes(this.state) && this.retryCount > 0) {
          this.retryCount = 0;
          this.processedFailures.clear();
          this._setState(this.state, true);
        }
        if (this.state === STATES.RETRYING) {
          this.processedFailures.delete(this.currentFingerprint);
        }
        this.suppressNextFailure = false;
        this.currentFingerprint = fingerprint;
        this._setState(STATES.GENERATING);
        return;
      }
      const hasContent = (latestResponse.textContent || "").trim().length > 0;
      if (hasContent && [STATES.RETRYING, STATES.GENERATING].includes(this.state)) {
        this._markSuccess(fingerprint);
        return;
      }
      if (!hasContent && this.state === STATES.GENERATING) {
        this._setState(STATES.IDLE);
      }
    }
    _scheduleRetry(fingerprint) {
      if (!this._automationAllowed() || this.state === STATES.WAITING_TO_RETRY || this.retryTimer) return;
      this._setState(STATES.WAITING_TO_RETRY);
      const jitter = Math.floor(Math.random() * 1001) - 500;
      const finalDelay = Math.max(500, this.settings.retryDelay + jitter);
      this.diagnostics.lastScheduledDelay = finalDelay;
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null;
        this._executeRetry(fingerprint).catch((error) => {
          Logger.error("Engine", "Retry execution failed:", error);
          this.abortRetry();
        });
      }, finalDelay);
    }
    async _executeRetry(fingerprint) {
      if (!this._automationAllowed() || this.state !== STATES.WAITING_TO_RETRY) return;
      if (this.retryCount >= this.settings.maxRetries) {
        this._setState(STATES.MAX_RETRIES_REACHED);
        return;
      }
      const latestResponse = this.adapter.getLatestAssistantResponse();
      const currentFingerprint = this.adapter.getResponseFingerprint(latestResponse);
      if (!latestResponse || currentFingerprint !== fingerprint) {
        Logger.log("Engine", "Conversation changed while waiting; cancelling the stale retry.");
        this.abortRetry();
        return;
      }
      if (!this.adapter.detectFailure(latestResponse)) {
        this.abortRetry();
        return;
      }
      const action = this.adapter.getRetryAction(latestResponse, this.settings);
      if (!action?.node || !this.adapter.isUsableElement(action.node)) {
        this.abortRetry();
        return;
      }
      const operationVersion = this.automationVersion;
      const isStillAllowed = () => this.automationVersion === operationVersion && this._automationAllowed();
      if (action.type === "edit-resubmit") {
        await this._beginEditFallback(action, fingerprint, operationVersion);
        return;
      }
      this.isLocked = true;
      this._setState(STATES.RETRYING);
      if (!isStillAllowed()) {
        this.isLocked = false;
        return;
      }
      let executed = false;
      try {
        executed = await this.adapter.executeRetry(action, isStillAllowed);
      } finally {
        this.isLocked = false;
      }
      if (!executed || !isStillAllowed()) {
        if (this.state !== STATES.IDLE && this.state !== STATES.PAUSED) this.abortRetry();
        return;
      }
      this._recordCompletedRetry(fingerprint, "Automatic retry");
      this._processDOM();
    }
    async _beginEditFallback(action, fingerprint, operationVersion) {
      this.currentEditTarget = action.node;
      this.captureEditorText = action.captureEditorText === true;
      this.originalText = this.captureEditorText ? null : action.text;
      this._setState(STATES.OPENING_EDIT);
      const isStillAllowed = () => this.automationVersion === operationVersion && this._automationAllowed() && this.state === STATES.OPENING_EDIT;
      const opened = await this.adapter.openEditMode(action.node, isStillAllowed);
      if (!isStillAllowed()) return;
      if (!opened) {
        this.abortRetry();
        return;
      }
      this.editDeadlineTimer = setTimeout(() => {
        this.editDeadlineTimer = null;
        if (this.state === STATES.OPENING_EDIT) this.abortRetry();
      }, 3e3);
      this._processDOM();
    }
    _handleEditStage() {
      if (this.state !== STATES.OPENING_EDIT) return;
      const editorState = this.adapter.getEditorState(this.currentEditTarget);
      if (!editorState) return;
      clearTimeout(this.editDeadlineTimer);
      this.editDeadlineTimer = null;
      this._setState(STATES.EDIT_READY);
      if (this.captureEditorText) {
        this.originalText = editorState.text;
        this.captureEditorText = false;
      } else if (this._normalizeText(editorState.text) !== this._normalizeText(this.originalText)) {
        this.abortRetry();
        return;
      }
      const fingerprint = this.currentFingerprint;
      const operationVersion = this.automationVersion;
      this._setState(STATES.RESUBMITTING);
      this.editSubmitTimer = setTimeout(() => {
        this.editSubmitTimer = null;
        const currentEditor = this.adapter.getEditorState(this.currentEditTarget);
        const canSubmit = this.automationVersion === operationVersion && this._automationAllowed() && this.state === STATES.RESUBMITTING && currentEditor?.submitBtn && this.adapter.isUsableElement(currentEditor.submitBtn) && this._normalizeText(currentEditor.text) === this._normalizeText(this.originalText);
        if (!canSubmit) {
          this.abortRetry();
          return;
        }
        try {
          this._setState(STATES.RETRYING);
          currentEditor.submitBtn.click();
          this._recordCompletedRetry(fingerprint, "Fallback retry");
          this._processDOM();
        } catch (error) {
          Logger.error("Engine", "Edit resubmission failed:", error);
          this.abortRetry();
        }
      }, 100);
    }
    _recordCompletedRetry(fingerprint, notificationLabel) {
      this.retryCount++;
      this.currentFingerprint = fingerprint;
      if (fingerprint) this.processedFailures.add(fingerprint);
      this.diagnostics.completedRetryActions++;
      this._setState(this.state, true);
      const platformKey = this.adapter.name.toLowerCase();
      Stats.increment(platformKey).catch((error) => Logger.warn("Engine", "Failed to increment stats", error));
      if (this.settings.showNotifications) {
        this.notifications.show(`${notificationLabel} ${this.retryCount} / ${this.settings.maxRetries}`);
      }
    }
    _markSuccess(fingerprint) {
      this._cancelPendingAutomation();
      this.retryCount = 0;
      this.currentFingerprint = fingerprint;
      this.processedFailures.clear();
      this.isLocked = false;
      this._setState(STATES.SUCCESS, true);
      this.successTimer = setTimeout(() => {
        this.successTimer = null;
        if (this.state === STATES.SUCCESS) this._setState(STATES.IDLE);
      }, 3e3);
    }
    _cancelPendingAutomation() {
      this.automationVersion++;
      for (const timerName of ["retryTimer", "editDeadlineTimer", "editSubmitTimer", "successTimer"]) {
        if (this[timerName]) clearTimeout(this[timerName]);
        this[timerName] = null;
      }
    }
    _normalizeText(text) {
      return String(text ?? "").replace(/\r\n?/g, "\n");
    }
    _debounce(func, wait) {
      let timeout = null;
      const debounced = (...args) => {
        clearTimeout(timeout);
        timeout = setTimeout(() => {
          timeout = null;
          func.apply(this, args);
        }, wait);
      };
      debounced.cancel = () => {
        clearTimeout(timeout);
        timeout = null;
      };
      return debounced;
    }
  };

  // src/content/notifications.js
  var Notifications = class {
    constructor() {
      this.container = null;
      this.timers = /* @__PURE__ */ new Set();
      this._injectStyles();
    }
    _injectStyles() {
      if (document.getElementById("retryneko-styles")) return;
      const style = document.createElement("style");
      style.id = "retryneko-styles";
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
    show(message, duration = 3e3) {
      if (!this.container) {
        this.container = document.createElement("div");
        this.container.id = "retryneko-notification-container";
        document.body.appendChild(this.container);
      }
      const toast = document.createElement("div");
      toast.className = "retryneko-toast";
      const title = document.createElement("div");
      title.className = "retryneko-toast-title";
      title.textContent = "RetryNeko";
      const body = document.createElement("div");
      body.textContent = message;
      toast.appendChild(title);
      toast.appendChild(body);
      this.container.appendChild(toast);
      requestAnimationFrame(() => {
        toast.classList.add("show");
      });
      this._schedule(() => {
        toast.classList.remove("show");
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
      document.getElementById("retryneko-styles")?.remove();
    }
  };

  // src/content/theme-manager.js
  var ThemeManager = class {
    constructor() {
      this.host = window.location.hostname;
      this.styleId = "retryneko-theme-vars";
      this.palette = {
        bg: "#000000",
        text: "#ffffff",
        border: "#333333",
        accent: "#3b82f6",
        error: "#f87171",
        success: "#4ade80"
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
        const style = document.createElement("style");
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
          type: "THEME_UPDATE",
          palette: this.palette
        });
        sendResult?.catch?.(() => this.stop());
      } catch (e) {
        this.stop();
      }
    }
    _extractTheme() {
      let changed = false;
      if (this.host.includes("chatgpt.com") || this.host.includes("chat.openai.com")) {
        const p = this._extractChatGPT();
        if (p) {
          this.palette = { ...this.palette, ...p };
          changed = true;
        }
      } else if (this.host.includes("gemini.google.com")) {
        const p = this._extractGemini();
        if (p) {
          this.palette = { ...this.palette, ...p };
          changed = true;
        }
      }
      this._applyTheme();
    }
    _extractChatGPT() {
      const probe = document.createElement("div");
      probe.className = "bg-token-main-surface-primary text-token-text-primary border-token-border-light";
      probe.style.cssText = "display: block; position: absolute; top: -9999px; left: -9999px; width: 1px; height: 1px; border-width: 1px; border-style: solid;";
      const accentProbe = document.createElement("div");
      accentProbe.className = "text-token-text-brand";
      accentProbe.style.cssText = "display: block; position: absolute; top: -9999px; left: -9999px; width: 1px; height: 1px;";
      document.body.appendChild(probe);
      document.body.appendChild(accentProbe);
      const computed = window.getComputedStyle(probe);
      const accentComputed = window.getComputedStyle(accentProbe);
      let bg = computed.backgroundColor;
      let text = computed.color;
      let border = computed.borderBottomColor;
      let accent = accentComputed.color;
      document.body.removeChild(probe);
      document.body.removeChild(accentProbe);
      if (!bg || bg === "rgba(0, 0, 0, 0)" || bg === "transparent") {
        return null;
      }
      if (!accent || accent === "rgba(0, 0, 0, 0)" || accent === "transparent") {
        accent = null;
      } else {
        const match = accent.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
        if (match) {
          const r = parseInt(match[1]);
          const g = parseInt(match[2]);
          const b = parseInt(match[3]);
          if (Math.abs(r - g) < 20 && Math.abs(g - b) < 20) {
            accent = null;
          }
        }
      }
      if (!accent) {
        accent = this.palette.accent;
      }
      return { bg, text, border, accent };
    }
    _extractGemini() {
      const bodyStyle = window.getComputedStyle(document.body);
      let bg = bodyStyle.backgroundColor;
      let text = bodyStyle.color;
      const divider = bodyStyle.getPropertyValue("--mat-divider-color").trim();
      const surfaceTint = bodyStyle.getPropertyValue("--bard-color-surface-tint").trim();
      const primary = bodyStyle.getPropertyValue("--bard-color-primary").trim();
      let border = divider || "rgba(128,128,128,0.2)";
      let accent = surfaceTint || primary || text;
      if (!bg || bg === "rgba(0, 0, 0, 0)" || bg === "transparent") {
        return null;
      }
      return { bg, text, border, accent };
    }
    _startObserving() {
      this.observer?.disconnect();
      this.observer = new MutationObserver((mutations) => {
        let shouldReExtract = false;
        for (const m of mutations) {
          if (m.attributeName === "class" || m.attributeName === "data-theme") {
            shouldReExtract = true;
            break;
          }
        }
        if (shouldReExtract) {
          clearTimeout(this.extractTimer);
          this.extractTimer = setTimeout(() => {
            this.extractTimer = null;
            this._extractTheme();
          }, 50);
        }
      });
      this.observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-theme"] });
      this.observer.observe(document.body, { attributes: true, attributeFilter: ["class"] });
    }
    stop() {
      this.observer?.disconnect();
      this.observer = null;
      clearTimeout(this.extractTimer);
      this.extractTimer = null;
    }
  };

  // src/content/main.js
  var engine = null;
  var themeManager = null;
  var notifications = null;
  var messageListener = null;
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
    const adapter = ["chatgpt.com", "chat.openai.com"].includes(host) ? new ChatGPTAdapter() : host === "gemini.google.com" ? new GeminiAdapter() : null;
    if (!adapter) return;
    themeManager = new ThemeManager();
    themeManager.init();
    notifications = new Notifications();
    engine = new RetryEngine(adapter, notifications);
    await engine.start((state, retryCount) => {
      sendRuntimeMessage({ type: "STATE_UPDATE", state, retryCount });
    });
    messageListener = (message, sender, sendResponse) => {
      if (!engine) return false;
      if (message.type === "GET_STATE") {
        sendResponse({
          state: engine.state,
          retryCount: engine.retryCount,
          diagnostics: engine.getDiagnostics()
        });
      } else if (message.type === "RESET_STATE") {
        engine.resetState();
        sendResponse({ success: true });
      } else if (message.type === "GET_THEME") {
        sendResponse({ palette: themeManager.getPalette() });
      }
      return false;
    };
    chrome.runtime.onMessage.addListener(messageListener);
    window.__RETRY_NEKO_ACTIVE__ = true;
  }
  var start = () => init().catch((error) => {
    Logger.error("Init", "Initialization failed:", error);
    cleanup();
  });
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start, { once: true });
  } else {
    start();
  }
  window.addEventListener("beforeunload", cleanup, { once: true });
})();
