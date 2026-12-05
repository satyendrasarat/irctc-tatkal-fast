// ══════════════════════════════════════════════════════════════
//  MAIN ENTRY POINT — Application startup
// ══════════════════════════════════════════════════════════════

import { BookingPipeline } from '../engine/pipeline';
import { logger, LogLevel } from '../utils/logger';
import { startDashboard } from './dashboard';
import { CONFIG_PATH, loadConfigFromDisk, saveConfigToDisk } from '../config/config-loader';
import { quotaSummary } from '../config/quota';
import { LicenseClient } from '../licensing/license-client';
import { flowManifest } from '../engine/flow-manifest';
import { clockSync } from '../engine/clock-sync';

function printHelp(): void {
    console.log('Usage:');
    console.log('  npm run start -- ui         Start the visual Web Dashboard control center at http://localhost:3000');
    console.log('  npm run start -- schedule   Wait for the configured quota window (GENERAL 08:00 / AC Tatkal 10:00 / Non-AC 11:00) and auto-book');
    console.log('  npm run start -- run        Run all steps immediately (testing mode)');
    console.log('  npm run start -- step <N>   Run a single step (0 to 8)');
    console.log('  npm run start -- help       Show this help screen');
    console.log();
    console.log('Steps:');
    console.log('  0: Login      (fills username, password & solves login captcha)');
    console.log('  1: Fill Form  (origin, destination, date, class & quota)');
    console.log('  2: Search     (triggers search trains)');
    console.log('  3: Book Now   (finds target train & clicks book)');
    console.log('  4: Passengers (fills passenger roster, berth choice & mobile)');
    console.log('  5: Next       (proceeds to booking review)');
    console.log('  6: Review     (clicks Continue on review page → payment)');
    console.log('  7: Captcha    (TATKAL only — fills review captcha before Step 6)');
    console.log('  8: Payment    (selects UPI and initiates transaction)');
    console.log();
    console.log('Remembered flows (config.json → "flows"):');
    console.log('  GENERAL: 0 → 1 → 2 → 3 → 4 → 5 → 6 → 8  (no review captcha)');
    console.log('  TATKAL:  0 → 1 → 2 → 3 → 4 → 5 → 7 → 6 → 8  (captcha first)');
}

async function main() {
    logger.setLevel(LogLevel.INFO);

    console.log();
    console.log('  ╔══════════════════════════════════════════════════╗');
    console.log('  ║                                                  ║');
    console.log('  ║   ⚡ IRCTC TATKAL FAST                           ║');
    console.log('  ║   Blazing Fast Tatkal Reservation System         ║');
    console.log('  ║                                                  ║');
    console.log('  ╚══════════════════════════════════════════════════╝');
    console.log();

    const mode = process.argv[2] || 'schedule';

    if (mode === 'help' || mode === '--help' || mode === '-h') {
        printHelp();
        return;
    }

    // Load config (defaults merged with config.json)
    const userConfig = loadConfigFromDisk();
    const pipeline = new BookingPipeline(userConfig);

    logger.info('MAIN', `Config: ${CONFIG_PATH}`);
    logger.info('MAIN', `🎟️  Quota: ${quotaSummary(pipeline.getConfig())}`);

    // Save merged config for future reference
    saveConfigToDisk(pipeline.getConfig());

    // The logger appends every entry (with payloads/stacks) to booking.log
    // itself; announce where it is so a failed run can be found later.
    logger.info('MAIN', `📝 Log file: ${logger.getLogFilePath()}`);

    // V3 Serverless Licensing & Remote Flow Hot-Patching
    const licenseConf = pipeline.getConfig().license;
    if (licenseConf?.endpointUrl && licenseConf?.licenseKey) {
        const client = new LicenseClient(licenseConf.endpointUrl, licenseConf.licenseKey);
        const licRes = await client.verify();
        if (!licRes.valid) {
            logger.error('MAIN', `🔒 License verification failed: ${licRes.reason || licRes.code}`);
            logger.error('MAIN', 'Execution halted. Please update your license key or contact support.');
            process.exit(1);
        }
        await flowManifest.fetchRemoteManifest(licenseConf.endpointUrl);
    }

    // Calibrate server time on launch so UI & scheduler are synced immediately
    await clockSync.syncOnce().catch(() => {});

    try {
        switch (mode) {
            case 'ui': {
                const { port } = await startDashboard(3000, pipeline);
                logger.info('MAIN', `📊 Open http://localhost:${port} in your browser for the Web Control Center`);
                process.on('SIGINT', async () => {
                    console.log('\n\n🛑 Shutting down dashboard...');
                    await pipeline.destroy();
                    process.exit(0);
                });
                break;
            }

            case 'schedule': {
                const { port } = await startDashboard(3000, pipeline);
                await pipeline.init();
                logger.info('MAIN', `⏰ SCHEDULED MODE — waiting for the ${pipeline.getConfig().journey.quota} window`);
                logger.info('MAIN', `📊 Control Center live at http://localhost:${port}`);
                const countdown = pipeline.startCountdown();
                await pipeline.scheduleAll();
                process.on('SIGINT', async () => {
                    clearInterval(countdown);
                    console.log('\n\n🛑 Shutting down...');
                    await pipeline.destroy();
                    process.exit(0);
                });
                break;
            }

            case 'run':
                await pipeline.init();
                logger.info('MAIN', '🚀 IMMEDIATE MODE — running all steps now');
                await pipeline.runAll();
                await pipeline.destroy();
                break;

            case 'step': {
                await pipeline.init();
                const stepNum = parseInt(process.argv[3] || '0', 10);
                logger.info('MAIN', `🔧 MANUAL MODE — running step ${stepNum}`);
                await pipeline.runStep(stepNum);
                console.log('\n✅ Step complete. Browser stays open. Press Ctrl+C to exit.');
                process.on('SIGINT', async () => {
                    await pipeline.destroy();
                    process.exit(0);
                });
                break;
            }

            default:
                printHelp();
                break;
        }

    } catch (err) {
        logger.error('MAIN', 'Fatal error', err);
        await pipeline.destroy();
        process.exit(1);
    }
}

main();
