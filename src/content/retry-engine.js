import { Logger } from '../shared/logger.js';
import { Settings } from '../shared/settings.js';
import { Stats } from '../shared/stats.js';

export const STATES = {
  IDLE: 'IDLE',
  GENERATING: 'GENERATING',
  FAILURE_DETECTED: 'FAILURE_DETECTED',
  WAITING_TO_RETRY: 'WAITING_TO_RETRY',
  OPENING_EDIT: 'OPENING_EDIT',
  EDIT_READY: 'EDIT_READY',
  RESUBMITTING: 'RESUBMITTING',
  RETRYING: 'RETRYING',
  SUCCESS: 'SUCCESS',
  MAX_RETRIES_REACHED: 'MAX_RETRIES_REACHED',
  PAUSED: 'PAUSED'
};

const ACTIVE_AUTOMATION_STATES = new Set([
  STATES.FAILURE_DETECTED,
  STATES.WAITING_TO_RETRY,
  STATES.OPENING_EDIT,
  STATES.EDIT_READY,
  STATES.RESUBMITTING,
  STATES.RETRYING
]);

export class RetryEngine {
  constructor(adapter, notifications) {
    this.adapter = adapter;
    this.notifications = notifications;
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
    this.processedFailures = new Set();
    this.suppressNextFailure = false;
    this.isLocked = false;
    this.started = false;
    this.isStopped = false;
    this.automationVersion = 0;
    this.currentUrl = window.location.href;
    this.runtimeId = null;

    this.onStateChange = () => {};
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

  async start(onStateChangeCallback = () => {}) {
    if (this.started) return;
    this.started = true;
    this.isStopped = false;
    this.onStateChange = onStateChangeCallback;
    this.runtimeId = chrome.runtime?.id || null;
    this.settings = await Settings.get();
    this._setupUserInteractionListeners();

    this._unsubscribeSettings = Settings.onChange(newSettings => {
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
    if (this.adapter.name === 'ChatGPT') return this.settings.enableChatGPT !== false;
    if (this.adapter.name === 'Gemini') return this.settings.enableGemini !== false;
    return false;
  }

  _setState(newState, force = false) {
    if (this.state === newState && !force) return;
    const previousState = this.state;
    if (previousState !== newState) {
      Logger.log('Engine', `State transition: ${previousState} -> ${newState}`);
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
      attributeFilter: ['class', 'style', 'disabled', 'aria-hidden', 'aria-busy']
    });
  }

  _setupUserInteractionListeners() {
    this._userInteractionHandler = event => {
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
        Logger.log('Engine', `Manual ${event.type} detected; cancelling automation.`);
        if (this.currentFingerprint) this.processedFailures.add(this.currentFingerprint);
        this.abortRetry();
      }
    };

    this._navigationHandler = () => {
      this.currentUrl = window.location.href;
      this.resetState();
    };

    document.addEventListener('click', this._userInteractionHandler, true);
    document.addEventListener('keydown', this._userInteractionHandler, true);
    window.addEventListener('popstate', this._navigationHandler);
    window.addEventListener('hashchange', this._navigationHandler);
  }

  _removeUserInteractionListeners() {
    if (!this._userInteractionHandler) return;
    document.removeEventListener('click', this._userInteractionHandler, true);
    document.removeEventListener('keydown', this._userInteractionHandler, true);
    window.removeEventListener('popstate', this._navigationHandler);
    window.removeEventListener('hashchange', this._navigationHandler);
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

    const hasContent = (latestResponse.textContent || '').trim().length > 0;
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
      this._executeRetry(fingerprint).catch(error => {
        Logger.error('Engine', 'Retry execution failed:', error);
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
      Logger.log('Engine', 'Conversation changed while waiting; cancelling the stale retry.');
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

    if (action.type === 'edit-resubmit') {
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

    this._recordCompletedRetry(fingerprint, 'Automatic retry');
    this._processDOM();
  }

  async _beginEditFallback(action, fingerprint, operationVersion) {
    this.currentEditTarget = action.node;
    this.captureEditorText = action.captureEditorText === true;
    this.originalText = this.captureEditorText ? null : action.text;
    this._setState(STATES.OPENING_EDIT);

    const isStillAllowed = () => this.automationVersion === operationVersion &&
      this._automationAllowed() && this.state === STATES.OPENING_EDIT;
    const opened = await this.adapter.openEditMode(action.node, isStillAllowed);
    if (!isStillAllowed()) return;
    if (!opened) {
      this.abortRetry();
      return;
    }

    this.editDeadlineTimer = setTimeout(() => {
      this.editDeadlineTimer = null;
      if (this.state === STATES.OPENING_EDIT) this.abortRetry();
    }, 3000);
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
      const canSubmit = this.automationVersion === operationVersion &&
        this._automationAllowed() && this.state === STATES.RESUBMITTING &&
        currentEditor?.submitBtn && this.adapter.isUsableElement(currentEditor.submitBtn) &&
        this._normalizeText(currentEditor.text) === this._normalizeText(this.originalText);

      if (!canSubmit) {
        this.abortRetry();
        return;
      }

      try {
        this._setState(STATES.RETRYING);
        currentEditor.submitBtn.click();
        this._recordCompletedRetry(fingerprint, 'Fallback retry');
        this._processDOM();
      } catch (error) {
        Logger.error('Engine', 'Edit resubmission failed:', error);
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
    Stats.increment(platformKey).catch(error => Logger.warn('Engine', 'Failed to increment stats', error));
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
    }, 3000);
  }

  _cancelPendingAutomation() {
    this.automationVersion++;
    for (const timerName of ['retryTimer', 'editDeadlineTimer', 'editSubmitTimer', 'successTimer']) {
      if (this[timerName]) clearTimeout(this[timerName]);
      this[timerName] = null;
    }
  }

  _normalizeText(text) {
    return String(text ?? '').replace(/\r\n?/g, '\n');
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
}
