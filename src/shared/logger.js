export class Logger {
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
}
