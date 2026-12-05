// ══════════════════════════════════════════════════════════════
//  DESKTOP AUTO-UPDATER (GitHub Releases & Differential Updates)
// ══════════════════════════════════════════════════════════════

import { autoUpdater } from 'electron-updater';
import { logger } from '../utils/logger';

export function setupAutoUpdater(): void {
    // Configure silent auto-update behavior
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;

    // Disallow pre-releases unless configured
    autoUpdater.allowPrerelease = false;

    autoUpdater.on('checking-for-update', () => {
        logger.info('UPDATER', '🔍 Checking GitHub for application updates…');
    });

    autoUpdater.on('update-available', (info) => {
        logger.step('UPDATER', `🚀 New release found: v${info.version}! Downloading update in background…`);
    });

    autoUpdater.on('update-not-available', (info) => {
        logger.info('UPDATER', `✅ Application is up to date (v${info.version}).`);
    });

    autoUpdater.on('download-progress', (progressObj) => {
        const percent = Math.round(progressObj.percent);
        if (percent % 25 === 0) {
            logger.info('UPDATER', `📥 Downloading update: ${percent}% (${Math.round(progressObj.bytesPerSecond / 1024)} KB/s)`);
        }
    });

    autoUpdater.on('update-downloaded', (info) => {
        logger.step('UPDATER', `🎉 Update v${info.version} downloaded! It will be installed automatically on restart.`);
    });

    autoUpdater.on('error', (err) => {
        // Silently log updater error without interrupting user or crashing the app
        logger.warn('UPDATER', `⚠️ Auto-updater check note: ${err.message}`);
    });

    // Check for updates shortly after launch (2 seconds delay to allow window to render)
    setTimeout(() => {
        autoUpdater.checkForUpdatesAndNotify()
            .then((res) => {
                if (res?.downloadPromise) {
                    res.downloadPromise.catch((err) => {
                        logger.warn('UPDATER', `Auto-updater download note: ${err.message}`);
                    });
                }
            })
            .catch((err) => {
                logger.warn('UPDATER', `Auto-updater start check note: ${err.message}`);
            });
    }, 2000);
}
