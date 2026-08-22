const { spawn, spawnSync } = require('child_process');
const path = require('path');

const PORT = Number(process.env.RETRYNEKO_E2E_PORT || 9223);
const BROWSER_URL = `http://127.0.0.1:${PORT}`;
const ROOT = path.resolve(__dirname, '..');
const PROFILE = path.join(process.env.LOCALAPPDATA, 'RetryNeko-E2E-Profile-Live');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const AUDIT = path.join(__dirname, 'production-live-audit.cjs');
const PHASES = ['inspect', 'popup', 'chat-success', 'chat-native', 'chat-edit', 'chat-manual-abort', 'chat-attachments', 'gemini'];

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function browserReady() {
  try {
    const response = await fetch(`${BROWSER_URL}/json/version`);
    return response.ok;
  } catch (_) {
    return false;
  }
}

async function ensureDedicatedBrowser() {
  if (await browserReady()) return;

  const child = spawn(EDGE, [
    `--user-data-dir=${PROFILE}`,
    `--remote-debugging-port=${PORT}`,
    `--disable-extensions-except=${ROOT}`,
    `--load-extension=${ROOT}`,
    '--no-first-run',
    '--no-default-browser-check',
    'about:blank'
  ], { detached: true, stdio: 'ignore', windowsHide: false });
  child.unref();

  for (let attempt = 0; attempt < 40; attempt++) {
    await sleep(500);
    if (await browserReady()) return;
  }
  throw new Error(`Dedicated RetryNeko Edge did not expose remote debugging on port ${PORT}`);
}

async function run() {
  await ensureDedicatedBrowser();
  for (const phase of PHASES) {
    console.log(`\n=== RetryNeko live phase: ${phase} ===`);
    const result = spawnSync(process.execPath, [AUDIT, phase], {
      cwd: ROOT,
      env: { ...process.env, RETRYNEKO_E2E_PORT: String(PORT) },
      stdio: 'inherit'
    });
    if (result.status !== 0) process.exit(result.status || 1);
  }
}

run().catch(error => {
  console.error(error);
  process.exit(1);
});
