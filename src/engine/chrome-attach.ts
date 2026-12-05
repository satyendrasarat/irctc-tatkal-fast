// ══════════════════════════════════════════════════════════════
//  BROWSER ATTACH — connect to (or start) debugging Chrome / Brave
//  The pipeline uses a real Chromium browser (Chrome or Brave)
//  that the user signs in to, because IRCTC rejects Playwright-launched
//  sign-ins (HTTP 510).
// ══════════════════════════════════════════════════════════════

import { Browser, chromium } from 'playwright';
import { spawn, execSync } from 'child_process';
import * as net from 'net';
import * as path from 'path';
import * as fs from 'fs';
import { logger } from '../utils/logger';

/** Port used by `npm run chrome` when CDP_PORT is not set. */
const DEFAULT_CDP_PORT = 9222;

export interface BrowserCandidate {
    name: 'Chrome' | 'Brave' | 'Edge' | 'Chromium';
    executablePath: string;
    profileDir: string;
    isBrave: boolean;
}

/**
 * Force kill any existing process listening on the given CDP port (default 9222).
 * On Windows, this cleanly terminates Chrome/Brave and child renderer processes.
 */
export async function killChromeOnPort(port: number = DEFAULT_CDP_PORT): Promise<void> {
    logger.info('PIPELINE', `Checking for active browser process on port ${port}…`);
    try {
        if (process.platform === 'win32') {
            let out = '';
            try {
                out = execSync(`netstat -ano | findstr :${port}`, { encoding: 'utf8' });
            } catch {
                out = '';
            }
            const pids = new Set<string>();
            out.split('\n').forEach(line => {
                const parts = line.trim().split(/\s+/);
                if (parts.length >= 5 && parts[1].includes(`:${port}`) && parts[parts.length - 1] !== '0') {
                    pids.add(parts[parts.length - 1]);
                }
            });
            for (const pid of pids) {
                try {
                    logger.info('PIPELINE', `Terminating browser process (PID ${pid})…`);
                    execSync(`taskkill /F /T /PID ${pid}`, { stdio: 'ignore' });
                } catch {}
            }
        } else {
            try {
                execSync(`fuser -k ${port}/tcp`, { stdio: 'ignore' });
            } catch {}
        }
    } catch (e) {
        logger.warn('PIPELINE', `killChromeOnPort note: ${e}`);
    }

    // Wait until port is verified closed
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
        if (!(await portOpen(port, 300))) break;
        await new Promise(r => setTimeout(r, 200));
    }
}

/** How long to wait for a freshly started browser to open its debug port. */
const LAUNCH_WAIT_MS = 25000;

/** True when the URL points at this machine (safe to start browser for it). */
function isLocalCdp(cdpUrl: string): boolean {
    try {
        const host = new URL(cdpUrl).hostname;
        return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
    } catch {
        return false;
    }
}

/** Port from a CDP URL such as http://127.0.0.1:9222. */
function cdpPort(cdpUrl: string): number {
    try {
        const parsed = new URL(cdpUrl);
        return Number(parsed.port) || DEFAULT_CDP_PORT;
    } catch {
        return DEFAULT_CDP_PORT;
    }
}

/** Cheap TCP probe — faster and quieter than a failed connectOverCDP. */
function portOpen(port: number, timeoutMs = 1200): Promise<boolean> {
    return new Promise(resolve => {
        const socket = net.connect({ host: '127.0.0.1', port });
        const finish = (ok: boolean) => {
            socket.destroy();
            resolve(ok);
        };
        socket.setTimeout(timeoutMs);
        socket.once('connect', () => finish(true));
        socket.once('timeout', () => finish(false));
        socket.once('error', () => finish(false));
    });
}

/** Check whether a process name (e.g. brave.exe, chrome.exe) is currently active in tasklist. */
function isProcessRunning(processName: string): boolean {
    if (process.platform !== 'win32') return false;
    try {
        const out = execSync(`tasklist /FI "IMAGENAME eq ${processName}"`, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
        return out.toLowerCase().includes(processName.toLowerCase());
    } catch {
        return false;
    }
}

/** Find installed Brave executable across standard paths. */
export function findBraveBinary(): string | null {
    const candidates = [
        process.env.BRAVE_PATH,
        'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
        'C:\\Program Files (x86)\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
        path.join(process.env.LOCALAPPDATA || '', 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
        '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
        '/usr/bin/brave-browser'
    ].filter(Boolean) as string[];

    return candidates.find(p => fs.existsSync(p)) || null;
}

/** Find installed Chrome binary across standard paths. */
export function findChromeBinary(): string | null {
    const candidates = [
        process.env.CHROME_PATH,
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
        path.join(process.env.PROGRAMFILES || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        '/usr/bin/google-chrome',
        '/usr/bin/chromium-browser',
        '/usr/bin/chromium'
    ].filter(Boolean) as string[];

    return candidates.find(p => fs.existsSync(p)) || null;
}

/** Find installed Edge binary across standard paths. */
export function findEdgeBinary(): string | null {
    const candidates = [
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
        path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'Edge', 'Application', 'msedge.exe')
    ].filter(Boolean) as string[];

    return candidates.find(p => fs.existsSync(p)) || null;
}

/**
 * Intelligently select the best browser candidate:
 * 1. Honors explicit env overrides (BROWSER_PATH, CHROME_PATH, BRAVE_PATH)
 * 2. Checks active desktop processes (if brave.exe is running, prefer Brave; if chrome.exe is running, prefer Chrome)
 * 3. Falls back to installed browsers (Chrome -> Brave -> Edge)
 */
export function resolveBrowser(): BrowserCandidate | null {
    const baseDir = process.env.LOCALAPPDATA || process.cwd();

    const chromePath = findChromeBinary();
    const bravePath = findBraveBinary();
    const edgePath = findEdgeBinary();

    // Check currently running processes on the machine
    const braveRunning = isProcessRunning('brave.exe');
    const chromeRunning = isProcessRunning('chrome.exe');

    if (braveRunning && !chromeRunning && bravePath) {
        logger.info('PIPELINE', '🔍 Detected running Brave process — selecting Brave Browser');
        return {
            name: 'Brave',
            executablePath: bravePath,
            profileDir: path.join(baseDir, 'IRCTC_Tatkal_Brave_Profile'),
            isBrave: true
        };
    }

    if (chromeRunning && !braveRunning && chromePath) {
        logger.info('PIPELINE', '🔍 Detected running Chrome process — selecting Google Chrome');
        return {
            name: 'Chrome',
            executablePath: chromePath,
            profileDir: path.join(baseDir, 'IRCTC_Tatkal_Chrome_Profile'),
            isBrave: false
        };
    }

    // Process preference not definitive — pick first available installed binary
    if (chromePath) {
        return {
            name: 'Chrome',
            executablePath: chromePath,
            profileDir: path.join(baseDir, 'IRCTC_Tatkal_Chrome_Profile'),
            isBrave: false
        };
    }

    if (bravePath) {
        return {
            name: 'Brave',
            executablePath: bravePath,
            profileDir: path.join(baseDir, 'IRCTC_Tatkal_Brave_Profile'),
            isBrave: true
        };
    }

    if (edgePath) {
        return {
            name: 'Edge',
            executablePath: edgePath,
            profileDir: path.join(baseDir, 'IRCTC_Tatkal_Edge_Profile'),
            isBrave: false
        };
    }

    return null;
}

/**
 * Launch authentic Google Chrome or Brave Browser directly with remote debugging port.
 */
function startBrowser(port: number): BrowserCandidate | null {
    const candidate = resolveBrowser();
    if (!candidate) {
        logger.error('PIPELINE', '❌ Neither Google Chrome nor Brave Browser was found on this system. Please install Chrome or Brave.');
        return null;
    }

    try {
        fs.mkdirSync(candidate.profileDir, { recursive: true });
        // Clean stale singleton locks if browser was previously force-killed
        ['SingletonLock', 'SingletonCookie', 'SingletonSocket'].forEach(f => {
            const p = path.join(candidate.profileDir, f);
            if (fs.existsSync(p)) {
                try { fs.unlinkSync(p); } catch {}
            }
        });
    } catch {}

    const args = [
        `--remote-debugging-port=${port}`,
        `--user-data-dir=${candidate.profileDir}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--start-maximized',
        'https://www.irctc.co.in/nget/train-search'
    ];

    logger.info('PIPELINE', `🌐 Launching authentic ${candidate.name} on port ${port}...`);
    if (candidate.isBrave) {
        logger.warn('PIPELINE', '🛡️ [Brave Notice] For irctc.co.in, ensure Brave Shields are turned OFF (Lion icon -> Shields DOWN) so IRCTC/Akamai scripts load cleanly.');
    }

    const child = spawn(candidate.executablePath, args, {
        detached: true,
        stdio: 'ignore'
    });
    child.unref();

    return candidate;
}

/**
 * Attach to the user's browser (Chrome or Brave), starting it when the debug port is not open.
 *
 * If port 9222 is already open (whether running Brave or Chrome), it connects immediately.
 * If port 9222 is closed, it auto-detects running browser processes or installed binaries.
 */
export async function connectToChrome(cdpUrl: string): Promise<Browser> {
    const port = cdpPort(cdpUrl);

    if (!(await portOpen(port))) {
        if (!isLocalCdp(cdpUrl)) throw new Error(attachHint(cdpUrl));

        logger.warn(
            'PIPELINE',
            `Browser is not listening on port ${port} — auto-detecting and starting it now ` +
            '(sign in to IRCTC in the window that opens).'
        );
        const started = startBrowser(port);
        if (!started) {
            throw new Error(attachHint(cdpUrl));
        }

        const deadline = Date.now() + LAUNCH_WAIT_MS;
        while (Date.now() < deadline) {
            if (await portOpen(port, 500)) break;
            await new Promise(r => setTimeout(r, 400));
        }

        if (!(await portOpen(port))) throw new Error(attachHint(cdpUrl));
    }

    try {
        const browser = await chromium.connectOverCDP(cdpUrl);
        const version = browser.version();
        const isBrave = version.toLowerCase().includes('brave');
        const browserLabel = isBrave ? 'Brave Browser' : 'Chromium / Chrome';

        logger.info('PIPELINE', `🔌 Attached to ${browserLabel} (${version}) — reusing its profile and session on port ${port}`);

        if (isBrave) {
            logger.warn('PIPELINE', '🛡️ [Brave Notice] Ensure Brave Shields are set to "DOWN" (Off) for irctc.co.in to prevent Akamai/IRCTC blocking!');
        }

        return browser;
    } catch (err) {
        throw new Error(
            `Could not attach to browser at ${cdpUrl} (${String(err).split('\n')[0]}). ` +
            'Close the browser started with debugging, launch it again, log in, then retry.'
        );
    }
}

function attachHint(cdpUrl: string): string {
    return (
        `Browser is not reachable at ${cdpUrl}. Start Chrome or Brave with remote debugging on port 9222, ` +
        'sign in to IRCTC in that window, then retry.'
    );
}
