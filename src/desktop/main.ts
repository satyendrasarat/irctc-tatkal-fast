// ══════════════════════════════════════════════════════════════
//  ELECTRON MAIN PROCESS (V3 Standalone Desktop App)
// ══════════════════════════════════════════════════════════════

import { app, BrowserWindow, dialog, shell, ipcMain, screen } from 'electron';
import * as path from 'path';
import * as http from 'http';
import { BookingPipeline } from '../engine/pipeline';
import { startDashboard } from '../main/dashboard';
import { loadConfigFromDisk, saveConfigToDisk } from '../config/config-loader';
import { LicenseClient } from '../licensing/license-client';
import { flowManifest } from '../engine/flow-manifest';
import { clockSync } from '../engine/clock-sync';
import { setupAutoUpdater } from './updater';
import { logger, LogLevel } from '../utils/logger';

let mainWindow: BrowserWindow | null = null;
let dashboardServer: http.Server | null = null;
let pipeline: BookingPipeline | null = null;
const DASHBOARD_PORT = 3000;

// Prevent unhandled errors from showing raw crash popups
process.on('uncaughtException', (err) => {
    logger.error('DESKTOP', `Uncaught exception in main process: ${err.message}`);
});
process.on('unhandledRejection', (reason) => {
    logger.error('DESKTOP', `Unhandled rejection: ${reason}`);
});

// Enforce single application instance
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
    app.quit();
} else {
    app.on('second-instance', () => {
        if (mainWindow) {
            if (mainWindow.isMinimized()) mainWindow.restore();
            mainWindow.focus();
        }
    });

    app.whenReady().then(initApplication);
}

async function initApplication() {
    logger.setLevel(LogLevel.INFO);
    logger.info('DESKTOP', '🚀 Initializing IRCTC Tatkal Fast V3 Desktop Shell...');

    // 1. Load User Configuration
    const config = loadConfigFromDisk();
    pipeline = new BookingPipeline(config);

    // 2. Perform License & Machine Hardware (HWID) Verification
    const licConfig = config.license;
    if (licConfig?.endpointUrl && licConfig?.licenseKey) {
        try {
            const licenseClient = new LicenseClient(licConfig.endpointUrl, licConfig.licenseKey);
            const licRes = await licenseClient.verify();

            if (licRes.valid) {
                logger.info('DESKTOP', `✅ License active (${licRes.planType || 'PRO'} Plan). Machine HWID verified.`);
                // 3. Hot-patch DOM selectors silently from Google Cloud manifest
                await flowManifest.fetchRemoteManifest(licConfig.endpointUrl).catch(() => {});
            } else {
                logger.warn('DESKTOP', `⚠️ License not active: ${licRes.reason || licRes.code}. Control Center will open in Activation mode.`);
            }
        } catch (err: any) {
            logger.warn('DESKTOP', `⚠️ License verification encountered error: ${err.message}. Opening Control Center in Activation mode.`);
        }
    } else {
        logger.warn('DESKTOP', '⚠️ No license key configured. Opening Control Center in Activation mode.');
    }

    // 3b. Calibrate server time on app launch so UI & scheduler start synced
    await clockSync.syncOnce().catch(() => {});

    // 4. Start local Web Dashboard server with automatic port-conflict fallback
    let activePort = DASHBOARD_PORT;
    try {
        const started = await startDashboard(DASHBOARD_PORT, pipeline);
        dashboardServer = started.server;
        activePort = started.port;
        logger.info('DESKTOP', `Local control server listening on http://127.0.0.1:${activePort}`);
    } catch (err: any) {
        logger.error('DESKTOP', `Failed to start dashboard server: ${err.message}`);
    }

    // 5. Create native Electron BrowserWindow
    createMainWindow(activePort);

    // 6. Initialize Automatic Updates (GitHub Releases)
    setupAutoUpdater();

    app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) {
            createMainWindow(activePort);
        }
    });
}

function createMainWindow(port: number = DASHBOARD_PORT) {
    const primaryDisplay = screen.getPrimaryDisplay();
    const { width: screenWidth, height: screenHeight } = primaryDisplay.workAreaSize;

    const winWidth = Math.min(1360, Math.max(960, Math.floor(screenWidth * 0.96)));
    const winHeight = Math.min(860, Math.max(600, Math.floor(screenHeight * 0.94)));

    mainWindow = new BrowserWindow({
        width: winWidth,
        height: winHeight,
        minWidth: 960,
        minHeight: 580,
        title: '⚡ IRCTC Tatkal Fast V3 — Commercial Control Center',
        backgroundColor: '#0f172a', // Dark theme background
        autoHideMenuBar: true,
        webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            devTools: false, // Security: Disable DevTools in production
            preload: path.join(__dirname, 'preload.js'),
        },
    });

    // Security Hardening: Block DevTools and Keyboard Inspection
    mainWindow.removeMenu();
    mainWindow.webContents.on('devtools-opened', () => {
        mainWindow?.webContents.closeDevTools();
    });
    mainWindow.webContents.on('before-input-event', (event, input) => {
        // Block F12 and Ctrl+Shift+I / Command+Alt+I
        if (input.key === 'F12' || (input.control && input.shift && input.key.toLowerCase() === 'i')) {
            event.preventDefault();
        }
    });

    mainWindow.loadURL(`http://127.0.0.1:${port}`);

    mainWindow.webContents.setWindowOpenHandler(({ url }) => {
        shell.openExternal(url);
        return { action: 'deny' };
    });

    mainWindow.on('closed', () => {
        mainWindow = null;
    });
}

// Window control IPC handlers
ipcMain.on('window-minimize', () => mainWindow?.minimize());
ipcMain.on('window-maximize', () => {
    if (mainWindow?.isMaximized()) mainWindow.unmaximize();
    else mainWindow?.maximize();
});
ipcMain.on('window-close', () => mainWindow?.close());
ipcMain.on('open-external', (_event, url: string) => shell.openExternal(url));

// Graceful application shutdown
app.on('before-quit', async (event) => {
    logger.info('DESKTOP', '🛑 Shutting down application cleanly...');
    if (pipeline) {
        try {
            await pipeline.destroy();
        } catch {}
    }
    if (dashboardServer) {
        dashboardServer.close();
    }
});

app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
        app.quit();
    }
});
