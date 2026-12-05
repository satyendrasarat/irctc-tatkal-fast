#!/usr/bin/env node
// Launch the installed Chrome or Brave with a debugging port so the pipeline can
// attach to it (browser.cdpUrl). This is a real browser with a real profile, so
// IRCTC treats it like a normal user — log in manually once, then run the steps.
//
// Usage: npm run chrome

const { spawn, execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.CDP_PORT || 9222);

function isProcessRunning(name) {
    if (process.platform !== 'win32') return false;
    try {
        const out = execSync(`tasklist /FI "IMAGENAME eq ${name}"`, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
        return out.toLowerCase().includes(name.toLowerCase());
    } catch {
        return false;
    }
}

const braveCandidates = [
    process.env.BRAVE_PATH,
    'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
    'C:\\Program Files (x86)\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
    path.join(process.env.LOCALAPPDATA || '', 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe')
].filter(Boolean);

const chromeCandidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe')
].filter(Boolean);

const braveExe = braveCandidates.find(p => fs.existsSync(p));
const chromeExe = chromeCandidates.find(p => fs.existsSync(p));

const braveActive = isProcessRunning('brave.exe');
const chromeActive = isProcessRunning('chrome.exe');

let selectedExe = null;
let browserName = '';
let profileFolder = '';

if (braveActive && !chromeActive && braveExe) {
    selectedExe = braveExe;
    browserName = 'Brave Browser';
    profileFolder = '.brave-profile';
} else if (chromeActive && !braveActive && chromeExe) {
    selectedExe = chromeExe;
    browserName = 'Google Chrome';
    profileFolder = '.chrome-profile';
} else if (chromeExe) {
    selectedExe = chromeExe;
    browserName = 'Google Chrome';
    profileFolder = '.chrome-profile';
} else if (braveExe) {
    selectedExe = braveExe;
    browserName = 'Brave Browser';
    profileFolder = '.brave-profile';
}

if (!selectedExe) {
    console.error('Neither Google Chrome nor Brave Browser was found.');
    console.error('Set CHROME_PATH or BRAVE_PATH and retry.');
    process.exit(1);
}

const PROFILE = path.join(__dirname, '..', profileFolder);
fs.mkdirSync(PROFILE, { recursive: true });

// Clean stale singleton locks if browser was force-killed
try {
    ['SingletonLock', 'SingletonCookie', 'SingletonSocket'].forEach(f => {
        const p = path.join(PROFILE, f);
        if (fs.existsSync(p)) fs.unlinkSync(p);
    });
} catch {}

const args = [
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${PROFILE}`,
    '--no-first-run',
    '--no-default-browser-check',
    'https://www.irctc.co.in/nget/train-search',
];

const child = spawn(selectedExe, args, { detached: true, stdio: 'ignore' });
child.unref();

console.log(`${browserName} started (pid ${child.pid}) with remote debugging on port ${PORT}.`);
console.log(`Profile: ${PROFILE}`);
if (browserName.includes('Brave')) {
    console.log('🛡️  IMPORTANT: Ensure Brave Shields are DOWN (Turned OFF) on irctc.co.in!');
}
console.log('');
console.log('Next:');
console.log('  1. Log in to IRCTC manually in that window.');
console.log('  2. Keep  "cdpUrl": "http://127.0.0.1:' + PORT + '"  in config.json (already set).');
console.log('  3. Start the dashboard and run the steps — it attaches to this window.');
console.log('');
console.log(`Close the ${browserName} window to end the session.`);
