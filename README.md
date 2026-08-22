# RetryNeko

> Because Clicking Try Again Gets Old.

**RetryNeko** is a polished, lightweight Chrome and Edge extension that automatically retries failed AI generations on ChatGPT and Google Gemini. When the AI fails to generate an image or text and provides a "Try again" or "Regenerate" button, RetryNeko automatically clicks it for you up to a configurable number of times.

## Supported Websites

- **ChatGPT** (`https://chatgpt.com/*`, `https://chat.openai.com/*`)
- **Google Gemini** (`https://gemini.google.com/*`)

RetryNeko detects transient errors, content policy refusals, and generic generation failures where an actual retry control is exposed by the website.

## Features

- **Hands-Free Retries**: Automatically clicks the retry button when a generation fails.
- **Configurable Limits**: Set a maximum number of retries (1-20, default 5) and delay (with random jitter to appear human-like).
- **Duplicate-Click Protection**: Advanced DOM fingerprinting ensures the extension never clicks the same button twice for the same failure.
- **Safe ChatGPT Edit Fallback**: When no native Retry exists, RetryNeko can reopen the exact user turn and resubmit its canonical editor source. Attachment-bearing turns are never recreated.
- **Smart Navigation**: Automatically resets state across SPA navigation or when you manually interact with the page.
- **Tab Isolation**: Each tab maintains its own retry state independently.
- **Subtle Notifications**: Optional non-intrusive toasts show when an automatic retry occurs.

## Privacy & Safety

RetryNeko operates entirely locally in your browser:
- Does NOT send data to any remote servers.
- Does NOT include analytics or telemetry.
- Does NOT rewrite your prompts to bypass moderation.
- Does NOT call undocumented backend APIs.
- Operates purely via Manifest V3 using minimal required permissions.

## Installation

### Chrome / Chromium

1. Download or clone this repository to your local machine.
2. Open Chrome and navigate to `chrome://extensions/`.
3. Enable **Developer mode** (toggle in the top right).
4. Click **Load unpacked** and select the `RetryNeko` folder.

### Microsoft Edge

1. Open Edge and navigate to `edge://extensions/`.
2. Enable **Developer mode** (toggle in the bottom left).
3. Click **Load unpacked** and select the `RetryNeko` folder.

## Settings Documentation

Click the RetryNeko icon in your extension toolbar to open the popup:
- **Master Toggle**: Enable or disable the extension globally.
- **Maximum Retries**: The maximum number of automatic retries per prompt (default 5).
- **Retry Delay**: Time in milliseconds to wait before retrying (500-30000ms, default 2000ms). A small random jitter is applied, with a hard 500ms minimum.
- **Show Notifications**: Enable/disable the subtle in-page retry notifications.
- **ChatGPT / Gemini Toggles**: Enable or disable retry logic on specific platforms.

## Development

The extension is written in standard vanilla JavaScript using ES modules.

**Architecture**:
- `src/background/`: Manages the extension icon badge per-tab.
- `src/content/`: Contains the core `RetryEngine` state machine and site-specific DOM adapters (`ChatGPTAdapter`, `GeminiAdapter`).
- `src/popup/`: Contains the HTML/CSS/JS for the user interface.

**Running Tests**:
1. Run `npm install`
2. Run `npm run build` after changing extension source.
3. Run `npm test` or `npx vitest run`.

**Live production audit**:
1. Use only the dedicated `%LOCALAPPDATA%\RetryNeko-E2E-Profile-Live` Edge profile.
2. Run `npm run audit:live`.

The live runner uses remote debugging port 9223, loads the unpacked extension from this repository, and never terminates or opens the normal Edge profile. Deliberate test failures appear as expected HTTP 500 console entries in the corresponding fault-injection phases.

## License

MIT License. See `LICENSE` for details.
