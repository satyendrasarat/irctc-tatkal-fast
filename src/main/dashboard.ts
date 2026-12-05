// ══════════════════════════════════════════════════════════════
//  WEB DASHBOARD — Visual control interface for IRCTC Tatkal Fast
// ══════════════════════════════════════════════════════════════

import * as http from 'http';
import * as fs from 'fs';
import * as path from 'path';
import { BookingPipeline } from '../engine/pipeline';
import { logger } from '../utils/logger';
import { CONFIG_PATH, saveConfigToDisk } from '../config/config-loader';
import { quotaSummary } from '../config/quota';
import { availabilityStore } from '../engine/availability-store';
import { networkRecorder } from '../engine/network-recorder';
import { clockSync } from '../engine/clock-sync';
import { getMachineHWID } from '../licensing/hwid';
import { LicenseClient } from '../licensing/license-client';
import { flowManifest } from '../engine/flow-manifest';

export function startDashboard(preferredPort: number = 3000, pipeline: BookingPipeline): Promise<{ server: http.Server; port: number }> {
    return new Promise((resolve, reject) => {
        let cachedShotBuf: Buffer | null = null;
        let lastShotTime = 0;

        const requestHandler: http.RequestListener = async (req, res) => {
        const url = new URL(req.url || '/', `http://${req.headers.host}`);

        // CORS headers for local access
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

        if (req.method === 'OPTIONS') {
            res.writeHead(204);
            res.end();
            return;
        }

        // API endpoints
        if (url.pathname === '/api/config') {
            if (req.method === 'GET') {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify(pipeline.getConfig()));
                return;
            } else if (req.method === 'POST') {
                let body = '';
                req.on('data', chunk => { body += chunk; });
                req.on('end', () => {
                    try {
                        const updated = JSON.parse(body);
                        pipeline.updateConfig(updated);
                        availabilityStore.reset();
                        saveConfigToDisk(pipeline.getConfig());
                        logger.info('DASHBOARD', `💾 Config saved — ${quotaSummary(pipeline.getConfig())}`);
                        res.writeHead(200, { 'Content-Type': 'application/json' });
                        res.end(JSON.stringify({ success: true, config: pipeline.getConfig() }));
                    } catch (err: any) {
                        res.writeHead(400, { 'Content-Type': 'application/json' });
                        res.end(JSON.stringify({ error: err.message }));
                    }
                });
                return;
            }
        }

        if (url.pathname === '/api/license') {
            if (req.method === 'GET') {
                const conf = pipeline.getConfig().license;
                const hwid = getMachineHWID();
                const endpointUrl = conf?.endpointUrl || 'https://script.google.com/macros/s/AKfycbwTvxUfgP53jwJ_7ioonNzGLbFddvMovxcVhFrAs4vUzSkkcK2JPRKaM7tmcR_iyKepDw/exec';
                const licenseKey = conf?.licenseKey || '';

                if (endpointUrl && licenseKey) {
                    try {
                        const client = new LicenseClient(endpointUrl, licenseKey);
                        const resLic = await client.verify();
                        res.writeHead(200, { 'Content-Type': 'application/json' });
                        res.end(JSON.stringify({
                            isLicensed: resLic.valid,
                            hwid,
                            licenseKey,
                            status: resLic.status || (resLic.valid ? 'ACTIVE' : 'INACTIVE'),
                            planType: resLic.planType || 'PRO',
                            expiry: resLic.expiryDate || '',
                            reason: resLic.reason || resLic.code || ''
                        }));
                        return;
                    } catch (e: any) {
                        res.writeHead(200, { 'Content-Type': 'application/json' });
                        res.end(JSON.stringify({
                            isLicensed: false,
                            hwid,
                            licenseKey,
                            status: 'ERROR',
                            reason: e.message
                        }));
                        return;
                    }
                }

                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({
                    isLicensed: false,
                    hwid,
                    licenseKey: '',
                    status: 'NOT_ACTIVATED',
                    reason: 'No license key configured'
                }));
                return;
            } else if (req.method === 'POST') {
                let body = '';
                req.on('data', chunk => { body += chunk; });
                req.on('end', async () => {
                    try {
                        const { licenseKey } = JSON.parse(body || '{}');
                        const conf = pipeline.getConfig();
                        const endpointUrl = conf.license?.endpointUrl || 'https://script.google.com/macros/s/AKfycbwTvxUfgP53jwJ_7ioonNzGLbFddvMovxcVhFrAs4vUzSkkcK2JPRKaM7tmcR_iyKepDw/exec';
                        const keyToTest = (licenseKey || '').trim().toUpperCase();

                        if (!keyToTest) {
                            res.writeHead(400, { 'Content-Type': 'application/json' });
                            res.end(JSON.stringify({ success: false, reason: 'License key is required' }));
                            return;
                        }

                        const client = new LicenseClient(endpointUrl, keyToTest);
                        const licRes = await client.verify();

                        if (licRes.valid) {
                            if (!conf.license) {
                                conf.license = { endpointUrl, licenseKey: keyToTest };
                            } else {
                                conf.license.licenseKey = keyToTest;
                                conf.license.endpointUrl = endpointUrl;
                            }
                            pipeline.updateConfig(conf);
                            saveConfigToDisk(pipeline.getConfig());
                            await flowManifest.fetchRemoteManifest(endpointUrl).catch(() => {});
                            logger.info('LICENSE', `🎉 License successfully activated: ${keyToTest}`);
                            res.writeHead(200, { 'Content-Type': 'application/json' });
                            res.end(JSON.stringify({
                                success: true,
                                valid: true,
                                status: licRes.status || 'ACTIVE',
                                planType: licRes.planType || 'PRO',
                                expiry: licRes.expiryDate || ''
                            }));
                        } else {
                            logger.warn('LICENSE', `❌ License activation failed: ${licRes.reason || licRes.code}`);
                            res.writeHead(200, { 'Content-Type': 'application/json' });
                            res.end(JSON.stringify({
                                success: false,
                                valid: false,
                                reason: licRes.reason || 'Invalid license key'
                            }));
                        }
                    } catch (e: any) {
                        res.writeHead(500, { 'Content-Type': 'application/json' });
                        res.end(JSON.stringify({ success: false, reason: e.message }));
                    }
                });
                return;
            }
        }

        if (url.pathname === '/api/network-recorder') {
            if (req.method === 'GET') {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({
                    enabled: networkRecorder.isEnabled(),
                    logFile: networkRecorder.getLogFilePath(),
                    recent: networkRecorder.getRecent(50),
                }));
                return;
            } else if (req.method === 'POST') {
                let body = '';
                req.on('data', chunk => { body += chunk; });
                req.on('end', () => {
                    try {
                        const { enabled, action } = JSON.parse(body || '{}');
                        if (typeof enabled === 'boolean') {
                            networkRecorder.setEnabled(enabled);
                            logger.info('NETWORK', `📡 Network Flight Recorder ${enabled ? 'ENABLED' : 'DISABLED'}`);
                        }
                        if (action === 'clear') {
                            networkRecorder.clear();
                            logger.info('NETWORK', '🧹 Network Flight Recorder log cleared');
                        }
                        res.writeHead(200, { 'Content-Type': 'application/json' });
                        res.end(JSON.stringify({
                            success: true,
                            enabled: networkRecorder.isEnabled(),
                            recent: networkRecorder.getRecent(50),
                        }));
                    } catch (e: any) {
                        res.writeHead(500, { 'Content-Type': 'application/json' });
                        res.end(JSON.stringify({ error: e.message }));
                    }
                });
                return;
            }
        }

        if (url.pathname === '/api/network-recorder') {
            const filePath = networkRecorder.getLogFilePath();
            if (fs.existsSync(filePath)) {
                const stat = fs.statSync(filePath);
                res.writeHead(200, {
                    'Content-Type': 'application/octet-stream',
                    'Content-Disposition': 'attachment; filename="network_flight_recorder.jsonl"',
                    'Content-Length': stat.size,
                });
                res.end(fs.readFileSync(filePath));
            } else {
                res.writeHead(404, { 'Content-Type': 'text/plain' });
                res.end('No recorded network log file found yet. Enable recording first.');
            }
            return;
        }

        if (url.pathname === '/api/logs') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(logger.getEntries().slice(-50)));
            return;
        }

        if (url.pathname === '/api/clock-sync') {
            if (req.method === 'POST') {
                await clockSync.syncOnce().catch(() => {});
            }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(clockSync.getStats()));
            return;
        }

        if (url.pathname === '/api/presets/apply' && req.method === 'POST') {
            let body = '';
            req.on('data', chunk => { body += chunk; });
            req.on('end', () => {
                try {
                    const { presetName } = JSON.parse(body || '{}');
                    const cfg = pipeline.getConfig();
                    if (cfg.presets && cfg.presets[presetName]) {
                        cfg.passengers = JSON.parse(JSON.stringify(cfg.presets[presetName]));
                        pipeline.updateConfig(cfg);
                        saveConfigToDisk(pipeline.getConfig());
                        logger.info('DASHBOARD', `👥 Roster preset applied: "${presetName}" (${cfg.passengers.length} pax)`);
                        res.writeHead(200, { 'Content-Type': 'application/json' });
                        res.end(JSON.stringify({ success: true, passengers: cfg.passengers }));
                    } else {
                        res.writeHead(404, { 'Content-Type': 'application/json' });
                        res.end(JSON.stringify({ error: `Preset "${presetName}" not found` }));
                    }
                } catch (e: any) {
                    res.writeHead(500, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ error: e.message }));
                }
            });
            return;
        }

        if (url.pathname === '/api/status') {
            const stepStates = pipeline.getStepStates();
            const isExecuting = !!pipeline.getBusyLabel() || Object.values(stepStates).some(s => s?.status === 'running');
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
                isRunning: isExecuting,
                busyLabel: pipeline.getBusyLabel(),
                isScheduled: pipeline.isScheduled(),
                mode: pipeline.getMode(),
                guardrail: pipeline.getGuardrail(),
                networkRecording: networkRecorder.isEnabled(),
                steps: stepStates,
                availability: availabilityStore.get(),
                qrAvailable: fs.existsSync(path.join(process.cwd(), 'qr_payment.png')),
                clockSync: clockSync.getStats(),
            }));
            return;
        }

        if (url.pathname === '/api/qr') {
            const qrFile = path.join(process.cwd(), 'qr_payment.png');
            if (fs.existsSync(qrFile)) {
                res.writeHead(200, { 'Content-Type': 'image/png' });
                res.end(fs.readFileSync(qrFile));
                return;
            }
            res.writeHead(404);
            res.end();
            return;
        }

        if (url.pathname === '/api/screenshot') {
            const qrShot = path.join(process.cwd(), 'qr_payment.png');
            let latestShot: string | null = null;
            if (fs.existsSync(qrShot)) {
                latestShot = qrShot;
            } else {
                for (let s = 8; s >= 0; s--) {
                    const shot = path.join(process.cwd(), `screenshot_step${s}.png`);
                    if (fs.existsSync(shot)) {
                        latestShot = shot;
                        break;
                    }
                }
            }

            if (latestShot && fs.existsSync(latestShot)) {
                res.writeHead(200, { 'Content-Type': 'image/png' });
                res.end(fs.readFileSync(latestShot));
            } else {
                res.writeHead(404);
                res.end();
            }
            return;
        }

        if (url.pathname === '/api/action') {
            let body = '';
            req.on('data', chunk => { body += chunk; });
            req.on('end', async () => {
                try {
                    const { action, step } = JSON.parse(body || '{}');

                    // Guard booking execution against unactivated license
                    if (action === 'schedule' || action === 'run_all' || action === 'run_step') {
                        const lic = pipeline.getConfig().license;
                        let isLicValid = false;
                        let licReason = 'No license key configured';

                        if (lic?.endpointUrl && lic?.licenseKey) {
                            try {
                                const licClient = new LicenseClient(lic.endpointUrl, lic.licenseKey);
                                const check = await licClient.verify();
                                isLicValid = check.valid;
                                licReason = check.reason || check.code || 'License verification failed';
                            } catch (e: any) {
                                licReason = e.message;
                            }
                        }

                        if (!isLicValid) {
                            res.writeHead(403, { 'Content-Type': 'application/json' });
                            res.end(JSON.stringify({
                                success: false,
                                error: `License activation required: ${licReason}`
                            }));
                            return;
                        }
                    }

                    if (action === 'schedule') {
                        await pipeline.scheduleAll();
                        res.writeHead(200, { 'Content-Type': 'application/json' });
                        res.end(JSON.stringify({ success: true, message: 'Pipeline scheduled' }));
                    } else if (action === 'cancel') {
                        pipeline.cancelAll();
                        res.writeHead(200, { 'Content-Type': 'application/json' });
                        res.end(JSON.stringify({ success: true, message: 'Schedule cancelled' }));
                    } else if (action === 'run_step') {
                        pipeline.runStep(Number(step)).catch(e => logger.error('DASHBOARD', `Step ${step} failed: ${e}`));
                        res.writeHead(200, { 'Content-Type': 'application/json' });
                        res.end(JSON.stringify({ success: true, message: `Step ${step} triggered` }));
                    } else if (action === 'set_mode') {
                        const { mode } = JSON.parse(body || '{}');
                        pipeline.setMode(mode === 'manual' ? 'manual' : 'auto');
                        res.writeHead(200, { 'Content-Type': 'application/json' });
                        res.end(JSON.stringify({ success: true, mode: pipeline.getMode() }));
                    } else if (action === 'set_guardrail') {
                        const { enabled } = JSON.parse(body || '{}');
                        pipeline.setGuardrail(Boolean(enabled));
                        res.writeHead(200, { 'Content-Type': 'application/json' });
                        res.end(JSON.stringify({ success: true, guardrail: pipeline.getGuardrail() }));
                    } else if (action === 'run_all') {
                        pipeline.runAll().catch(e => logger.error('DASHBOARD', `Run all failed: ${e}`));
                        res.writeHead(200, { 'Content-Type': 'application/json' });
                        res.end(JSON.stringify({ success: true, message: 'All steps triggered' }));
                    } else if (action === 'reset_steps') {
                        pipeline.resetStepStates();
                        res.writeHead(200, { 'Content-Type': 'application/json' });
                        res.end(JSON.stringify({ success: true, message: 'Step automation refreshed' }));
                    } else if (action === 'reset_browser') {
                        pipeline.resetAndRestartBrowser().catch(e => logger.error('DASHBOARD', `Reset browser failed: ${e}`));
                        res.writeHead(200, { 'Content-Type': 'application/json' });
                        res.end(JSON.stringify({ success: true, message: 'Closing old browser and launching fresh new session...' }));
                    } else {
                        res.writeHead(400, { 'Content-Type': 'application/json' });
                        res.end(JSON.stringify({ error: 'Unknown action' }));
                    }
                } catch (e: any) {
                    res.writeHead(500, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ error: e.message }));
                }
            });
            return;
        }

        // Serve Dashboard HTML
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(getDashboardHTML());
    };

    let currentPort = preferredPort;
    const maxAttempts = 30;
    let attempts = 0;

    function tryListen() {
        const server = http.createServer(requestHandler);

        server.once('error', (err: any) => {
            if (err.code === 'EADDRINUSE' && attempts < maxAttempts) {
                attempts++;
                const nextPort = currentPort + 1;
                logger.warn('DASHBOARD', `⚠️ Port ${currentPort} is busy. Retrying on port ${nextPort}...`);
                currentPort = nextPort;
                tryListen();
            } else {
                logger.error('DASHBOARD', `❌ Failed to bind dashboard server: ${err.message}`);
                reject(err);
            }
        });

        server.once('listening', () => {
            logger.info('DASHBOARD', `🚀 Visual Dashboard active at http://127.0.0.1:${currentPort}`);
            resolve({ server, port: currentPort });
        });

        server.listen(currentPort);
    }

    tryListen();
    });
}

function getDashboardHTML(): string {
    const initialHwid = getMachineHWID();
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>⚡ IRCTC Tatkal Fast — Control Center</title>
<style>
  :root {
    --bg: #0d1117;
    --card: #161b22;
    --border: #30363d;
    --accent: #e94560;
    --accent-glow: rgba(233, 69, 96, 0.35);
    --green: #238636;
    --green-bright: #2ea043;
    --green-text: #7ee787;
    --amber: #d29922;
    --red: #da3633;
    --text: #c9d1d9;
    --text-bright: #f0f6fc;
    --code: #58a6ff;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, monospace; }
  html, body { height: 100%; }
  body { background: var(--bg); color: var(--text); padding: 10px 14px; display: flex; flex-direction: column; overflow: hidden; }
  .header { flex: 0 0 auto; display: flex; justify-content: space-between; align-items: center; gap: 10px; border-bottom: 1px solid var(--border); padding-bottom: 8px; margin-bottom: 10px; }
  .title { font-size: 18px; font-weight: 700; color: var(--accent); display: flex; align-items: center; gap: 8px; white-space: nowrap; }
  .header-actions { display: flex; gap: 8px; }
  .app { flex: 1 1 auto; min-height: 0; display: grid; grid-template-columns: 340px 360px minmax(0, 1fr); gap: 10px; }
  .col { min-height: 0; display: flex; flex-direction: column; gap: 10px; overflow-y: auto; padding-right: 2px; }
  .card { background: var(--card); border: 1px solid var(--border); border-radius: 8px; padding: 10px 12px; }
  .card.grow { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; }
  .card-title { font-size: 12px; font-weight: 600; color: var(--text-bright); text-transform: uppercase; letter-spacing: 0.7px; margin-bottom: 7px; border-bottom: 1px solid var(--border); padding-bottom: 4px; display: flex; justify-content: space-between; align-items: center; }
  .field-row { display: grid; grid-template-columns: 94px 1fr; gap: 6px; align-items: center; margin-bottom: 5px; font-size: 12px; }
  input, select { background: #0a0d14; border: 1px solid var(--border); color: var(--text-bright); padding: 4px 8px; border-radius: 4px; font-size: 12px; width: 100%; outline: none; }
  input:focus, select:focus { border-color: var(--accent); }
  .btn-row { display: flex; gap: 8px; align-items: center; margin-top: 8px; flex-wrap: wrap; }
  button { background: #21262d; border: 1px solid var(--border); color: var(--text-bright); padding: 5px 10px; border-radius: 6px; cursor: pointer; font-size: 12px; font-weight: 600; transition: all 0.2s; }
  button:hover { border-color: var(--text); }
  button.primary { background: var(--accent); border-color: var(--accent); color: white; box-shadow: 0 0 10px var(--accent-glow); }
  button.green { background: var(--green); border-color: var(--green); color: white; }
  button.danger { background: var(--red); border-color: var(--red); color: white; }
  .timer-band { display: flex; flex-direction: column; align-items: center; gap: 4px; }
  .countdown { font-size: 26px; font-weight: 800; color: #7ee787; font-variant-numeric: tabular-nums; line-height: 1; white-space: nowrap; }
  .target-label { font-size: 11px; color: #8b949e; line-height: 1.35; text-align: center; }

  /* ── Step Automation styling ── */
  .steps-list { display: flex; flex-direction: column; gap: 5px; }
  .step-item {
    display: flex;
    justify-content: space-between;
    align-items: center;
    background: #0a0d14;
    padding: 4px 10px;
    border-radius: 5px;
    border: 1px solid var(--border);
    border-left: 4px solid var(--border);
    font-size: 12px;
    transition: all 0.25s ease;
  }
  .step-label { display: flex; align-items: center; gap: 8px; }
  .step-num { font-weight: 700; font-size: 11px; background: #21262d; padding: 1px 6px; border-radius: 4px; color: var(--code); }
  .step-name { font-weight: 500; color: var(--text-bright); }
  .step-meta { display: flex; align-items: center; gap: 8px; }
  .step-badge {
    font-size: 10px;
    font-weight: 700;
    padding: 2px 7px;
    border-radius: 4px;
    letter-spacing: 0.5px;
    text-transform: uppercase;
  }
  .step-item button { padding: 2px 9px; font-size: 11px; }

  /* State: Idle / Ready */
  .step-item.is-idle {
    border-left-color: var(--border);
    background: #0a0d14;
  }
  .step-item.is-idle .step-badge {
    background: #21262d;
    color: #8b949e;
  }

  /* State: Running — Amber glow & animated pulse */
  .step-item.is-running {
    border-color: #d29922 !important;
    border-left: 4px solid #d29922 !important;
    background: rgba(210, 153, 34, 0.16) !important;
    box-shadow: 0 0 10px rgba(210, 153, 34, 0.3);
    animation: stepGlow 1.2s ease-in-out infinite;
  }
  .step-item.is-running .step-badge {
    background: #d29922;
    color: #0d1117;
    font-weight: 800;
  }
  .step-item.is-running .step-name {
    color: #ffd369;
    font-weight: 600;
  }
  @keyframes stepGlow {
    0%, 100% { opacity: 1; transform: scale(1); }
    50% { opacity: 0.88; transform: scale(1.008); }
  }

  /* State: Completed — Vibrant GREEN */
  .step-item.is-completed {
    border-color: rgba(46, 160, 67, 0.45) !important;
    border-left: 4px solid var(--green-bright) !important;
    background: rgba(46, 160, 67, 0.18) !important;
  }
  .step-item.is-completed .step-badge {
    background: var(--green);
    color: #ffffff;
    box-shadow: 0 0 6px rgba(35, 134, 54, 0.5);
  }
  .step-item.is-completed .step-name {
    color: var(--green-text);
    font-weight: 600;
  }

  /* State: Failed — Red */
  .step-item.is-failed {
    border-color: rgba(218, 54, 51, 0.5) !important;
    border-left: 4px solid var(--red) !important;
    background: rgba(218, 54, 51, 0.16) !important;
  }
  .step-item.is-failed .step-badge {
    background: var(--red);
    color: white;
  }
  .step-item.is-failed .step-name {
    color: #f85149;
  }

  .flow-note { font-size: 10px; color: #8b949e; line-height: 1.3; margin-top: 5px; }

  /* ── Live Monitor & QR ── */
  .monitor-wrap { flex: 0 1 auto; display: flex; align-items: center; justify-content: center; background: #010409; border: 1px solid var(--border); border-radius: 6px; padding: 4px; min-height: 110px; max-height: 28vh; overflow: hidden; cursor: pointer; }
  #live-shot { max-width: 100%; max-height: 26vh; object-fit: contain; border-radius: 4px; display: block; }

  /* Dedicated QR code banner / card */
  .qr-box {
    background: linear-gradient(135deg, #07190d 0%, #0d2818 100%);
    border: 2px solid #2ea043;
    border-radius: 10px;
    padding: 12px 16px;
    display: flex;
    align-items: center;
    gap: 16px;
    box-shadow: 0 0 24px rgba(46, 160, 67, 0.35);
  }
  .qr-thumb-wrap {
    width: 230px;
    height: 230px;
    min-width: 230px;
    background: #ffffff;
    border-radius: 8px;
    padding: 6px;
    border: 2px solid #7ee787;
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
    cursor: pointer;
    box-shadow: 0 4px 14px rgba(0, 0, 0, 0.4);
  }
  .qr-thumb-wrap img {
    max-width: 100%;
    max-height: 100%;
    width: 100%;
    height: 100%;
    object-fit: contain;
    display: block;
    transition: transform 0.2s ease;
  }
  .qr-thumb-wrap:hover img {
    transform: scale(1.03);
  }
  .qr-info { flex: 1; display: flex; flex-direction: column; gap: 6px; }
  .qr-title { font-size: 15px; font-weight: 800; color: #7ee787; display: flex; align-items: center; gap: 8px; letter-spacing: 0.5px; }
  .qr-sub { font-size: 12px; color: #e6edf3; line-height: 1.45; }
  .qr-actions { display: flex; gap: 8px; margin-top: 4px; flex-wrap: wrap; }
  .qr-actions button { padding: 5px 12px; font-size: 11px; }

  .log-console { flex: 1 1 auto; min-height: 90px; overflow-y: auto; background: #010409; border: 1px solid var(--border); border-radius: 6px; padding: 8px; font-family: monospace; font-size: 11.5px; line-height: 1.4; color: #8b949e; }
  .log-line { margin-bottom: 3px; }
  .log-time { color: #58a6ff; }
  .badge { display: inline-block; padding: 1px 6px; border-radius: 4px; font-size: 11px; font-weight: 700; }
  .badge-quota { background: #8957e5; color: white; }
  .muted { font-size: 11px; color: #8b949e; }

  /* Mode Switch Slider */
  .mode-switch-wrap {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    background: #161b22;
    border: 1px solid var(--border);
    border-radius: 20px;
    padding: 2px 8px;
  }
  .mode-label {
    font-size: 10.5px;
    font-weight: 700;
    color: #58a6ff;
    letter-spacing: 0.5px;
  }
  .switch {
    position: relative;
    display: inline-block;
    width: 36px;
    height: 18px;
  }
  .switch input {
    opacity: 0;
    width: 0;
    height: 0;
  }
  .slider {
    position: absolute;
    cursor: pointer;
    top: 0; left: 0; right: 0; bottom: 0;
    background-color: #238636;
    transition: .25s;
    border-radius: 18px;
  }
  .slider:before {
    position: absolute;
    content: "";
    height: 12px;
    width: 12px;
    left: 3px;
    bottom: 3px;
    background-color: white;
    transition: .25s;
    border-radius: 50%;
  }
  input:checked + .slider {
    background-color: #1f6feb;
  }
  input:checked + .slider:before {
    transform: translateX(18px);
  }

  /* QR Modal Overlay */
  #qr-modal {
    display: none;
    position: fixed;
    top: 0; left: 0; right: 0; bottom: 0;
    background: rgba(0, 0, 0, 0.88);
    z-index: 9999;
    align-items: center;
    justify-content: center;
    flex-direction: column;
    gap: 16px;
    backdrop-filter: blur(4px);
  }
  #qr-modal img {
    width: 480px;
    height: 480px;
    max-width: 85vw;
    max-height: 80vh;
    border-radius: 12px;
    border: 3px solid #7ee787;
    background: white;
    padding: 12px;
    box-shadow: 0 0 40px rgba(46, 160, 67, 0.6);
    object-fit: contain;
  }

  @media (max-width: 1080px) {
    body { overflow: auto; }
    .app { grid-template-columns: 1fr 1fr; }
    .col:last-child { grid-column: 1 / -1; }
    #live-shot { max-height: 35vh; }
    .log-console { min-height: 180px; }
  }

  @keyframes pulse-armed {
    0% { box-shadow: 0 0 0 0 rgba(210, 153, 34, 0.7); }
    70% { box-shadow: 0 0 0 8px rgba(210, 153, 34, 0); }
    100% { box-shadow: 0 0 0 0 rgba(210, 153, 34, 0); }
  }

  @keyframes pulse-working {
    0% { box-shadow: 0 0 0 0 rgba(46, 160, 67, 0.8); }
    50% { box-shadow: 0 0 0 10px rgba(46, 160, 67, 0); }
    100% { box-shadow: 0 0 0 0 rgba(46, 160, 67, 0); }
  }

  .btn-armed {
    background: linear-gradient(135deg, #d29922, #b08800) !important;
    color: #ffffff !important;
    border: 1px solid #ffd369 !important;
    font-weight: 800 !important;
    letter-spacing: 0.3px;
    animation: pulse-armed 1.5s infinite ease-in-out !important;
  }

  .btn-working {
    background: linear-gradient(135deg, #2ea043, #238636) !important;
    color: #ffffff !important;
    border: 1px solid #3fb950 !important;
    font-weight: 800 !important;
    letter-spacing: 0.3px;
    animation: pulse-working 0.8s infinite ease-in-out !important;
  }
</style>
</head>
<body>
<div class="header">
  <div class="title">
    ⚡ IRCTC TATKAL FAST <span class="badge badge-quota" id="quota-badge">GENERAL</span>
    <span id="clock-badge" onclick="refreshClockSync()" style="margin-left: 10px; font-size: 11px; padding: 2px 8px; border-radius: 4px; background: #21262d; border: 1px solid #30363d; color: #7ee787; font-weight: 600; display: inline-flex; align-items: center; gap: 6px; cursor: pointer; font-variant-numeric: tabular-nums;" title="Live IRCTC Server Time (IST) — Click to re-sync">
      🕒 IRCTC: <strong id="irctc-header-clock" style="color: #79c0ff;">--:--:-- IST</strong>
      <span style="opacity: 0.45;">|</span>
      <span id="clock-offset-badge">Syncing…</span>
    </span>
  </div>
  <div class="header-actions">
    <button id="header-reset-btn" class="green btn-reset-browser" onclick="resetBrowser()" title="Close current Chrome window and launch a fresh new browser session">🌐 NEW BROWSER SESSION</button>
    <button id="header-schedule-btn" class="primary" onclick="triggerAction('schedule')">▶ ACTIVATE SCHEDULE</button>
    <button class="danger" onclick="triggerAction('cancel')">■ CANCEL</button>
  </div>
</div>

<div id="lic-banner-unactivated" style="display: none; background: rgba(248, 81, 73, 0.15); border-bottom: 2px solid #f85149; padding: 10px 20px; font-size: 12.5px; color: #ff7b72; justify-content: space-between; align-items: center;">
  <span style="display: flex; align-items: center; gap: 8px;">
    <span style="font-size: 16px;">🔐</span>
    <span><strong>License Activation Required:</strong> Enter and activate your license key below to unlock Tatkal booking sprints.</span>
  </span>
  <button onclick="document.getElementById('license-card').scrollIntoView({behavior:'smooth'})" style="background:#da3633; color:white; border:none; padding:4px 12px; border-radius:5px; font-weight:700; cursor:pointer; font-size: 11px;">Activate License ➔</button>
</div>

<div class="app">
  <!-- ── Column 1: journey + passenger ── -->
  <div class="col">
    <div class="card">
      <div class="card-title"><span>🚂 Journey Details</span></div>
      <div class="field-row"><span>Origin (From)</span><input id="j-from" value="NDLS" onchange="onJourneyChange()"></div>
      <div class="field-row"><span>Destination (To)</span><input id="j-to" value="AGC" onchange="onJourneyChange()"></div>
      <div class="field-row"><span>Journey Date</span><input id="j-date" value="02/06/2026" onchange="onJourneyChange()"></div>
      <div class="field-row"><span>Train Number</span><input id="t-num" value="12716" oninput="onJourneyChange()" onchange="onJourneyChange()"></div>
      <div class="field-row"><span>Class</span>
        <select id="j-class" onchange="onJourneyChange()">
          <option value="3A" selected>3A (Third AC)</option>
          <option value="2A">2A (Second AC)</option>
          <option value="1A">1A (First AC)</option>
          <option value="SL">SL (Sleeper)</option>
          <option value="CC">CC (Chair Car)</option>
          <option value="2S">2S (Second Sitting)</option>
        </select>
      </div>
      <div class="field-row"><span>Quota</span>
        <select id="j-quota" onchange="onJourneyChange()">
          <option value="GENERAL" selected>GENERAL (normal search)</option>
          <option value="TATKAL">TATKAL</option>
          <option value="PREMIUM TATKAL">PREMIUM TATKAL</option>
        </select>
      </div>
      <div class="field-row"><span>Seat Choice</span>
        <select id="j-booking-choice" onchange="onJourneyChange()" title="Choose whether to proceed if waitlisted or only book if confirmed available">
          <option value="WAITLIST_OK" selected>Waitlist OK (Proceed if WL)</option>
          <option value="AVAILABLE_ONLY">Only Available (Stop if WL)</option>
        </select>
      </div>
      <div class="field-row" title="Non-blocking: If rendered on passenger page, auto-ticks 'Book only if confirm berths are allotted'">
        <span>Confirm Berth Only</span>
        <label style="display: flex; align-items: center; gap: 8px; cursor: pointer; color: var(--text);">
          <input type="checkbox" id="j-confirm-only" onchange="onJourneyChange()" style="width: 16px; height: 16px; cursor: pointer; accent-color: var(--accent);">
          <span style="font-size: 11px; color: var(--muted);">Book only if confirmed berths allotted</span>
        </label>
      </div>
      <div class="btn-row">
        <button class="green" onclick="saveConfig()">💾 Save Changes</button>
        <span id="save-state" class="muted" style="color: #7ee787;">changes save automatically</span>
      </div>
    </div>

    <div class="card">
      <div class="card-title" style="display: flex; justify-content: space-between; align-items: center;">
        <span>👤 Passenger Roster</span>
        <span id="pax-count-badge" class="badge" style="background: #238636; color: white; font-size: 10px;">1 PAX</span>
      </div>
      <div class="field-row"><span>Roster Preset</span>
        <select id="preset-selector" onchange="applyPreset(this.value)">
          <option value="">-- Apply Preset Roster --</option>
        </select>
      </div>

      <!-- Dynamic Multi-Passenger Cards -->
      <div id="passengers-container" style="display: flex; flex-direction: column; gap: 8px; margin: 8px 0 6px 0;"></div>

      <button type="button" onclick="addPassengerUi()" style="width: 100%; border: 1px dashed #58a6ff; background: rgba(88, 166, 255, 0.08); color: #58a6ff; font-weight: 700; padding: 6px; border-radius: 6px; cursor: pointer; font-size: 11px; margin-bottom: 8px; transition: all 0.2s;" title="Add another passenger (IRCTC allows up to 4 in Tatkal)">
        ➕ Add Passenger to Roster (Max 4)
      </button>

      <div style="font-size: 10.5px; font-weight: 700; color: #8b949e; text-transform: uppercase; letter-spacing: 0.5px; margin: 6px 0 4px 0; border-top: 1px solid var(--border); padding-top: 6px;">
        Contact & Payment Route
      </div>
      <div class="field-row"><span>Mobile No.</span><input id="p-mob" value="7011847629"></div>
      <div class="field-row"><span>UPI ID</span><input id="p-upi" placeholder="yourname@upi"></div>
      <div class="field-row"><span>Payment Path</span>
        <select id="p-payment-provider" onchange="onPaymentProviderChange()">
          <option value="PAYTM_UPI" selected>UPI — Paytm (Multiple Payment Service)</option>
          <option value="IPAY_UPI">UPI — IRCTC iPay (Direct QR)</option>
          <option value="IRCTC_EWALLET">IRCTC e-Wallet (Instant Payment)</option>
        </select>
      </div>
      <div class="field-row"><span>Timing Profile</span>
        <select id="p-timing-profile" onchange="onTimingProfileChange()" style="font-weight: 600; color: #58a6ff;">
          <option value="OPTION_1_DEFAULT" selected>Option 1: Safe Default (Standard Verification)</option>
          <option value="OPTION_2_TURBO_10S">Option 2: Turbo 10s Sprint (Fast-Path Step 5)</option>
        </select>
      </div>
      <div class="btn-row">
        <button class="green" onclick="saveConfig()" style="width: 100%;">💾 Save Passenger Roster</button>
      </div>
    </div>

    <!-- IRCTC Credentials Card -->
    <div class="card" id="credentials-card">
      <div class="card-title" style="display: flex; justify-content: space-between; align-items: center;">
        <span>🔐 IRCTC Login (config.json)</span>
        <span class="badge" style="background: #21262d; border: 1px solid var(--border); color: #58a6ff; font-size: 10px;">CREDENTIALS</span>
      </div>
      <div class="field-row">
        <span>User ID</span>
        <input id="l-user" placeholder="Enter IRCTC User ID" autocomplete="off" onchange="onCredentialsChange()">
      </div>
      <div class="field-row">
        <span>Password</span>
        <div style="display: flex; gap: 4px; align-items: center;">
          <input id="l-pass" type="password" placeholder="Enter IRCTC Password" autocomplete="off" style="flex: 1;" onchange="onCredentialsChange()">
          <button type="button" onclick="togglePassVisibility()" style="font-size: 11px; padding: 3px 7px; background: transparent; border: 1px solid var(--border); color: #8b949e; cursor: pointer;" title="Show/Hide Password">👁️</button>
        </div>
      </div>
      <div class="btn-row" style="margin-top: 6px;">
        <button class="green" onclick="saveCredentials()" style="width: 100%;">💾 Save User ID & Password</button>
      </div>
    </div>

    <!-- License & Machine HWID Card -->
    <div class="card" id="license-card" style="border: 1.5px solid var(--border); transition: border-color 0.3s ease;">
      <div class="card-title" style="display: flex; justify-content: space-between; align-items: center;">
        <span>🔐 License & Machine HWID</span>
        <span id="lic-status-badge" class="badge" style="background: #21262d; color: #8b949e; font-size: 10px;">CHECKING…</span>
      </div>
      <div class="field-row">
        <span>Machine HWID</span>
        <div style="display: flex; gap: 4px; align-items: center; flex: 1;">
          <input id="lic-hwid" readonly style="font-family: monospace; font-size: 10.5px; background: rgba(0,0,0,0.3); color: #8b949e; flex: 1;" value="${initialHwid}">
          <button type="button" onclick="copyHWID()" style="font-size: 11px; padding: 4px 8px; background: #21262d; border: 1px solid var(--border); color: #58a6ff; cursor: pointer; border-radius: 4px;" title="Copy Machine HWID">📋 Copy</button>
        </div>
      </div>
      <div class="field-row">
        <span>License Key</span>
        <input id="lic-key" placeholder="Enter License Key (e.g. TATKAL-PRO-XXXX)" style="font-family: monospace; font-weight: 600;" autocomplete="off">
      </div>
      <div id="lic-msg" style="font-size: 11px; margin: 4px 0 6px 0; display: none;"></div>
      <div class="btn-row" style="margin-top: 6px;">
        <button id="btn-activate-lic" class="green" onclick="activateLicense()" style="width: 100%;">⚡ Activate License</button>
      </div>
    </div>
  </div>

  <!-- ── Column 2: timer + step controls ── -->
  <div class="col">
    <div class="card">
      <div class="card-title">
        <span>⏰ Booking Window</span>
        <span id="clock-source-pill" style="font-size: 10px; padding: 1px 6px; border-radius: 4px; background: #21262d; color: #8b949e; font-weight: 600; text-transform: none;">SYNCING…</span>
      </div>
      <div class="timer-band">
        <div class="countdown" id="cd">--:--:--</div>
        <div class="target-label" id="target-label">GENERAL · all classes · opens 08:00 AM</div>
        <div style="font-size: 11px; color: #8b949e; font-variant-numeric: tabular-nums; margin-top: 3px; display: flex; gap: 8px; align-items: center; flex-wrap: wrap; justify-content: center;">
          <span>IRCTC Server: <strong id="irctc-card-clock" style="color: #79c0ff;">--:--:--.--- IST</strong></span>
          <span style="opacity: 0.45;">·</span>
          <span>Offset: <strong id="irctc-card-offset" style="color: #7ee787;">0ms</strong></span>
        </div>
      </div>
    </div>

    <!-- Live Seat Availability Card -->
    <div class="card" id="avail-card" style="border: 1.5px solid var(--border); transition: all 0.3s ease;">
      <div class="card-title" style="margin-bottom: 4px; display: flex; justify-content: space-between; align-items: center;">
        <span>🎫 Seat Availability</span>
        <span id="avail-badge" class="badge" style="background: #21262d; color: #8b949e; font-size: 10px;">NOT CHECKED</span>
      </div>
      <div style="display: flex; justify-content: space-between; align-items: center; font-size: 12px; margin-top: 3px;">
        <span id="avail-train" style="color: #8b949e;">Train: --</span>
        <span id="avail-text" style="font-weight: 800; font-size: 13.5px; color: #8b949e;">--</span>
      </div>
      <div id="avail-sub" style="font-size: 11px; color: #8b949e; margin-top: 4px; display: none;"></div>
    </div>

    <div class="card">
      <div class="card-title" style="display: flex; justify-content: space-between; align-items: center;">
        <span>⚡ Step Automation</span>
        <div style="display: flex; align-items: center; gap: 8px;">
          <div class="mode-switch-wrap" title="Step Guardrail: Every step must complete before the next step can run (Step 7 Captcha exempt)">
            <span class="mode-label" id="guardrail-text" style="color: #7ee787;">GUARD ON</span>
            <label class="switch">
              <input type="checkbox" id="guardrail-toggle" checked onchange="toggleGuardrail(this.checked)">
              <span class="slider"></span>
            </label>
          </div>
          <div class="mode-switch-wrap" title="Slide between AUTO (bot executes) and MANUAL ASSIST (you click on IRCTC; UI tracks progress live)">
            <span class="mode-label" id="mode-text">AUTO</span>
            <label class="switch">
              <input type="checkbox" id="mode-toggle" onchange="toggleMode(this.checked)">
              <span class="slider"></span>
            </label>
            <span style="font-size: 10px; color: #8b949e; font-weight: 600;">MANUAL</span>
          </div>
          <button id="card-reset-btn" class="btn-reset-browser" onclick="resetBrowser()" style="font-size: 10.5px; padding: 2px 8px; background: #238636; border-color: #2ea043; color: white;" title="Close existing Chrome window and launch fresh browser">🔄 Reset & New Browser</button>
        </div>
      </div>

      <div id="manual-banner" style="display: none; background: rgba(31, 111, 235, 0.15); border: 1px solid #1f6feb; border-radius: 6px; padding: 6px 10px; margin-bottom: 8px; font-size: 11px; color: #79c0ff; line-height: 1.35;">
        👤 <b>MANUAL ASSIST ACTIVE</b>: Auto-clicks are skipped. Click freely on the IRCTC website in Chrome — your steps will automatically turn <b>GREEN</b> below as you advance!
      </div>

      <div class="steps-list" id="steps-container">
        <div class="step-item is-idle" id="step-0">
          <div class="step-label"><span class="step-num">0</span><span class="step-name">Login Session</span></div>
          <div class="step-meta"><span class="step-badge" id="badge-0">READY</span><button onclick="triggerStep(0)">Run 0</button></div>
        </div>
        <div class="step-item is-idle" id="step-1">
          <div class="step-label"><span class="step-num">1</span><span class="step-name">Search Form Auto-fill</span></div>
          <div class="step-meta"><span class="step-badge" id="badge-1">READY</span><button onclick="triggerStep(1)">Run 1</button></div>
        </div>
        <div class="step-item is-idle" id="step-2">
          <div class="step-label"><span class="step-num">2</span><span class="step-name">Trigger Train Search</span></div>
          <div class="step-meta"><span class="step-badge" id="badge-2">READY</span><button onclick="triggerStep(2)">Run 2</button></div>
        </div>
        <div class="step-item is-idle" id="step-3">
          <div class="step-label"><span class="step-num">3</span><span class="step-name">Book Target Train</span></div>
          <div class="step-meta"><span class="step-badge" id="badge-3">READY</span><button onclick="triggerStep(3)">Run 3</button></div>
        </div>
        <div class="step-item is-idle" id="step-4">
          <div class="step-label"><span class="step-num">4</span><span class="step-name">Inject Passenger Info</span></div>
          <div class="step-meta"><span class="step-badge" id="badge-4">READY</span><button onclick="triggerStep(4)">Run 4</button></div>
        </div>
        <div class="step-item is-idle" id="step-5">
          <div class="step-label"><span class="step-num">5</span><span class="step-name">Proceed to Review</span></div>
          <div class="step-meta"><span class="step-badge" id="badge-5">READY</span><button onclick="triggerStep(5)">Run 5</button></div>
        </div>
        <div class="step-item is-idle" id="step-6">
          <div class="step-label"><span class="step-num">6</span><span class="step-name">Review → Payment</span></div>
          <div class="step-meta"><span class="step-badge" id="badge-6">READY</span><button onclick="triggerStep(6)">Run 6</button></div>
        </div>
        <div class="step-item is-idle" id="step-7">
          <div class="step-label"><span class="step-num">7</span><span class="step-name">Review Captcha (TATKAL)</span></div>
          <div class="step-meta"><span class="step-badge" id="badge-7">READY</span><button onclick="triggerStep(7)">Run 7</button></div>
        </div>
        <div class="step-item is-idle" id="step-8">
          <div class="step-label"><span class="step-num">8</span><span class="step-name" id="step-8-name">Multiple Payment Service (QR)</span></div>
          <div class="step-meta"><span class="step-badge" id="badge-8">READY</span><button onclick="triggerStep(8)">Run 8</button></div>
        </div>
      </div>
      <div class="flow-note">🧠 GENERAL: … → 5 → 6 → 8 &nbsp;·&nbsp; TATKAL: … → 5 → 7 → 6 → 8 (captcha before Continue)</div>
      <div class="btn-row">
        <button id="run-all-btn" class="primary" style="width: 100%;" onclick="triggerAction('run_all')">⚡ EXECUTE ALL STEPS</button>
      </div>
    </div>

    <!-- Execution Latency Waterfall Card -->
    <div class="card" id="waterfall-card" style="border: 1px solid var(--border);">
      <div class="card-title" style="display: flex; justify-content: space-between; align-items: center;">
        <span>⚡ Execution Waterfall</span>
        <span id="waterfall-total" style="color: var(--green-text); font-weight: 700; font-size: 11px;">0ms</span>
      </div>
      <div id="waterfall-bars" style="display: flex; flex-direction: column; gap: 4px; margin-top: 4px;">
        <div style="font-size: 10.5px; color: #8b949e; text-align: center; padding: 4px 0;">Run steps to view millisecond waterfall latencies</div>
      </div>
    </div>
  </div>

  <!-- ── Column 3: screen mirror + QR + logs ── -->
  <div class="col">
    <!-- Dedicated QR Card (Appears automatically when QR is generated) -->
    <div class="qr-box" id="qr-card" style="display: none;">
      <div class="qr-thumb-wrap" onclick="openQrModal()" title="Click to view full-screen">
        <img id="qr-thumb" src="/api/qr" alt="QR Code">
      </div>
      <div class="qr-info">
        <div class="qr-title">📲 SCAN QR TO PAY NOW</div>
        <div class="qr-sub">Scan with <b>GPay, PhonePe, Paytm, BHIM</b> or any UPI app to complete booking on your phone.</div>
        <div class="qr-actions">
          <button class="green" onclick="openQrModal()">🔍 Fullscreen Zoom</button>
          <button onclick="refreshShot()">🔄 Refresh</button>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-title">
        <span>🖥️ Live IRCTC Screen</span>
        <button onclick="openLiveModal()" style="font-size: 10px; padding: 2px 7px;">🔍 Zoom</button>
      </div>
      <div class="monitor-wrap" onclick="openLiveModal()">
        <img id="live-shot" src="/api/screenshot" onerror="this.style.display='none'; document.getElementById('no-shot').style.display='block';" onload="this.style.display='block'; document.getElementById('no-shot').style.display='none';">
        <span id="no-shot" class="muted" style="display: none;">Browser idle. Trigger a step or launch to see live screen mirror.</span>
      </div>
      <div style="display: flex; justify-content: space-between; align-items: center; margin-top: 6px;">
        <span class="muted" id="monitor-status">Auto-updates every 1.5s</span>
        <button onclick="refreshShot()" style="font-size: 11px; padding: 3px 8px;">🔄 Refresh</button>
      </div>
    </div>

    <div class="card grow">
      <div class="card-title" style="display: flex; justify-content: space-between; align-items: center;">
        <span>📜 Execution & Network Logs</span>
        <div style="display: flex; align-items: center; gap: 8px;">
          <label style="display: flex; align-items: center; gap: 5px; font-size: 11px; cursor: pointer; text-transform: none;" title="Record all live browser network calls & API latency to a development log file">
            <input type="checkbox" id="rec-network-toggle" onchange="toggleNetworkRecord(this.checked)" style="width: auto; cursor: pointer;">
            <span id="rec-badge" style="color: #8b949e; font-weight: 700;">Record Network</span>
          </label>
          <button type="button" onclick="exportNetworkLog()" style="font-size: 10px; padding: 2px 7px;" title="Download network traffic log (JSONL)">📥 Export</button>
          <button type="button" onclick="clearNetworkLog()" style="font-size: 10px; padding: 2px 7px;" title="Clear recorded network log">🧹 Clear</button>
        </div>
      </div>
      <div class="log-console" id="logs"></div>
    </div>
  </div>
</div>

<!-- Enlarge Modal (QR or Screen) -->
<div id="qr-modal" onclick="closeQrModal()">
  <img id="qr-large" src="" alt="Zoom Preview">
  <div id="qr-modal-caption" style="color: white; font-size: 14px; font-weight: 700; text-align: center;">
    📲 Scan QR Code with any UPI App (GPay / PhonePe / Paytm / BHIM)<br>
    <span style="font-size: 11px; color: #8b949e; font-weight: normal;">Click anywhere to dismiss</span>
  </div>
</div>

<script>
  let quotaState = { quota: 'GENERAL', classCode: '3A' };
  let clockOffsetMs = 0;
  let clockSynced = false;
  let clockIrctcSynced = false;
  let clockSource = 'Syncing…';
  let audioCtx = null;
  let lastQrState = false;

  function playChime() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      if (!audioCtx) audioCtx = new AudioCtx();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      const now = audioCtx.currentTime;
      [523.25, 659.25, 783.99].forEach((freq, idx) => {
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + idx * 0.12);
        gain.gain.setValueAtTime(0.18, now + idx * 0.12);
        gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.12 + 0.35);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start(now + idx * 0.12);
        osc.stop(now + idx * 0.12 + 0.38);
      });
    } catch (e) {
      console.warn('Audio chime note:', e);
    }
  }

  const STEP_SHORT_NAMES = {
    0: '0 Login',
    1: '1 Form',
    2: '2 Search',
    3: '3 Book',
    4: '4 Pax (Fast)',
    5: '5 Next',
    6: '6 Review',
    7: '7 Captcha',
    8: '8 Pay (QR)',
  };

  function renderWaterfall(steps) {
    const container = document.getElementById('waterfall-bars');
    const totalEl = document.getElementById('waterfall-total');
    if (!container || !steps) return;

    let totalMs = 0;
    const completedList = [];
    for (let i = 0; i <= 8; i++) {
      const s = steps[i];
      if (s && s.status === 'completed' && s.durationMs !== undefined) {
        completedList.push({ step: i, name: STEP_SHORT_NAMES[i] || 'Step ' + i, ms: s.durationMs });
        totalMs += s.durationMs;
      }
    }

    if (totalEl) totalEl.textContent = 'Total: ' + (totalMs > 1000 ? (totalMs / 1000).toFixed(2) + 's' : totalMs + 'ms');

    if (!completedList.length) {
      container.innerHTML = '<div style="font-size: 10.5px; color: #8b949e; text-align: center; padding: 4px 0;">Run steps to view millisecond waterfall latencies</div>';
      return;
    }

    const maxMs = Math.max(...completedList.map(c => c.ms), 50);
    let html = '';
    completedList.forEach(c => {
      const pct = Math.max(8, Math.min(100, Math.round((c.ms / maxMs) * 100)));
      const color = c.ms < 500 ? '#2ea043' : c.ms < 2000 ? '#d29922' : '#e94560';
      html += '<div style="display: flex; align-items: center; gap: 6px; font-size: 10.5px;">';
      html += '<span style="width: 76px; color: #c9d1d9; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">' + c.name + '</span>';
      html += '<div style="flex: 1; background: #21262d; border-radius: 3px; height: 11px; overflow: hidden;">';
      html += '<div style="width: ' + pct + '%; background: ' + color + '; height: 100%; border-radius: 3px; transition: width 0.3s ease;"></div>';
      html += '</div>';
      html += '<span style="width: 52px; text-align: right; color: #7ee787; font-weight: 600;">' + c.ms + 'ms</span>';
      html += '</div>';
    });
    container.innerHTML = html;
  }

  let currentPassengers = [
    { name: 'SATYENDRA SARAT', age: 51, gender: 'M', berthPref: 'LB', idType: '4', idNumber: '' }
  ];

  function renderPassengersUi() {
    const container = document.getElementById('passengers-container');
    const badge = document.getElementById('pax-count-badge');
    if (!container) return;

    if (badge) badge.textContent = currentPassengers.length + ' PAX';

    let html = '';
    currentPassengers.forEach((p, idx) => {
      html += '<div style="background: #0a0d14; border: 1px solid var(--border); border-left: 3px solid #58a6ff; border-radius: 6px; padding: 6px 8px;">';
      html += '  <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 5px;">';
      html += '    <span style="font-weight: 700; color: #58a6ff; font-size: 11px;">👤 PASSENGER ' + (idx + 1) + '</span>';
      if (currentPassengers.length > 1) {
        html += '    <button type="button" onclick="removePassengerUi(' + idx + ')" style="background: transparent; border: none; color: #f85149; font-size: 11px; cursor: pointer; padding: 0 4px; font-weight: bold;" title="Remove this passenger">✕ Remove</button>';
      }
      html += '  </div>';
      html += '  <div class="field-row"><span>Full Name</span><input id="p-name-' + idx + '" value="' + (p.name || '') + '" placeholder="Full Name as per Govt. ID" oninput="syncPassengerFromUi(' + idx + ')"></div>';
      html += '  <div class="field-row"><span>Age</span><input id="p-age-' + idx + '" type="number" min="1" max="125" value="' + (p.age || 30) + '" oninput="syncPassengerFromUi(' + idx + ')"></div>';
      html += '  <div class="field-row"><span>Gender</span>';
      html += '    <select id="p-gender-' + idx + '" onchange="syncPassengerFromUi(' + idx + ')">';
      html += '      <option value="M"' + (p.gender === 'M' ? ' selected' : '') + '>Male (M)</option>';
      html += '      <option value="F"' + (p.gender === 'F' ? ' selected' : '') + '>Female (F)</option>';
      html += '      <option value="T"' + (p.gender === 'T' ? ' selected' : '') + '>Transgender (T)</option>';
      html += '    </select>';
      html += '  </div>';
      html += '  <div class="field-row"><span>Berth Choice</span>';
      html += '    <select id="p-berth-' + idx + '" onchange="syncPassengerFromUi(' + idx + ')">';
      html += '      <option value=""' + (!p.berthPref ? ' selected' : '') + '>No Preference</option>';
      html += '      <option value="LB"' + (p.berthPref === 'LB' ? ' selected' : '') + '>Lower Berth (LB)</option>';
      html += '      <option value="MB"' + (p.berthPref === 'MB' ? ' selected' : '') + '>Middle Berth (MB)</option>';
      html += '      <option value="UB"' + (p.berthPref === 'UB' ? ' selected' : '') + '>Upper Berth (UB)</option>';
      html += '      <option value="SL"' + (p.berthPref === 'SL' ? ' selected' : '') + '>Side Lower (SL)</option>';
      html += '      <option value="SU"' + (p.berthPref === 'SU' ? ' selected' : '') + '>Side Upper (SU)</option>';
      html += '      <option value="WS"' + (p.berthPref === 'WS' ? ' selected' : '') + '>Window Seat (WS)</option>';
      html += '    </select>';
      html += '  </div>';
      html += '</div>';
    });
    container.innerHTML = html;
  }

  function syncPassengerFromUi(idx) {
    if (!currentPassengers[idx]) return;
    const nameEl = document.getElementById('p-name-' + idx);
    const ageEl = document.getElementById('p-age-' + idx);
    const genEl = document.getElementById('p-gender-' + idx);
    const berthEl = document.getElementById('p-berth-' + idx);

    if (nameEl) currentPassengers[idx].name = nameEl.value.toUpperCase();
    if (ageEl) currentPassengers[idx].age = Number(ageEl.value) || 30;
    if (genEl) currentPassengers[idx].gender = genEl.value;
    if (berthEl) currentPassengers[idx].berthPref = berthEl.value;
    setSaveState('unsaved changes', '#d29922');
  }

  function addPassengerUi() {
    if (currentPassengers.length >= 4) {
      alert('Tatkal quota allows a maximum of 4 passengers per ticket.');
      return;
    }
    currentPassengers.push({
      name: '',
      age: 30,
      gender: 'M',
      berthPref: 'LB',
      idType: '4',
      idNumber: ''
    });
    renderPassengersUi();
    setSaveState('new passenger added — click Save', '#d29922');
    const newIdx = currentPassengers.length - 1;
    setTimeout(() => {
      const el = document.getElementById('p-name-' + newIdx);
      if (el) el.focus();
    }, 60);
  }

  function removePassengerUi(idx) {
    if (currentPassengers.length <= 1) return;
    currentPassengers.splice(idx, 1);
    renderPassengersUi();
    setSaveState('passenger removed — click Save', '#d29922');
  }

  async function applyPreset(name) {
    if (!name) return;
    try {
      const res = await fetch('/api/presets/apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ presetName: name })
      });
      const data = await res.json();
      if (data.success && data.passengers) {
        currentPassengers = data.passengers;
        renderPassengersUi();
        setSaveState('Preset "' + name + '" applied (' + data.passengers.length + ' pax) ✓', '#7ee787');
      }
    } catch (e) {
      setSaveState('Preset apply failed', '#f85149');
    }
  }

  function quotaWindow() {
    const q = (quotaState.quota || 'GENERAL').toUpperCase();
    const cls = (quotaState.classCode || '').toUpperCase();
    const ac = ['1A', '2A', '3A', 'CC', 'EC'].indexOf(cls) !== -1;
    if (q === 'GENERAL') return { hour: 8, label: 'GENERAL · all classes · opens 08:00 AM' };
    if (ac) return { hour: 10, label: 'TATKAL AC · ' + cls + ' · opens 10:00 AM' };
    return { hour: 11, label: 'TATKAL Non-AC · ' + cls + ' · opens 11:00 AM' };
  }

  function updateQuotaPreview() {
    quotaState.quota = document.getElementById('j-quota').value;
    quotaState.classCode = document.getElementById('j-class').value;
    document.getElementById('quota-badge').textContent = quotaState.quota;
    document.getElementById('target-label').textContent = quotaWindow().label;
    updateTimer();
  }

  function formatIstParts(epochMs) {
    const d = new Date(epochMs + 19800000);
    const hh = String(d.getUTCHours()).padStart(2, '0');
    const mm = String(d.getUTCMinutes()).padStart(2, '0');
    const ss = String(d.getUTCSeconds()).padStart(2, '0');
    const ms = String(d.getUTCMilliseconds()).padStart(3, '0');
    return { hh, mm, ss, ms, short: hh + ':' + mm + ':' + ss + ' IST', full: hh + ':' + mm + ':' + ss + '.' + ms + ' IST' };
  }

  async function refreshClockSync() {
    const badge = document.getElementById('clock-offset-badge');
    if (badge) badge.textContent = 'Syncing…';
    try {
      const res = await fetch('/api/clock-sync', { method: 'POST' });
      const cs = await res.json();
      applyClockSyncState(cs);
    } catch {}
  }

  function applyClockSyncState(cs) {
    if (!cs) return;
    const rawOffset = Number(cs.offsetMs || 0);
    clockOffsetMs = Math.abs(rawOffset) <= 30000 ? rawOffset : 0;
    clockSynced = Boolean(cs.synced);
    clockIrctcSynced = Boolean(cs.irctcSynced);
    clockSource = cs.source || (clockSynced ? 'Synced' : 'Local (Unsynced)');

    const signOffset = (clockOffsetMs >= 0 ? '+' : '') + clockOffsetMs + 'ms';
    const badge = document.getElementById('clock-offset-badge');
    if (badge) {
      badge.textContent = clockSynced ? (signOffset + ' (' + clockSource + ')') : 'Local (Unsynced)';
      badge.style.color = !clockSynced
        ? '#f85149'
        : (clockIrctcSynced ? '#7ee787' : '#ffd369');
    }
    const cardOffset = document.getElementById('irctc-card-offset');
    if (cardOffset) {
      cardOffset.textContent = signOffset;
      cardOffset.style.color = !clockSynced
        ? '#f85149'
        : (Math.abs(clockOffsetMs) < 100 ? '#7ee787' : '#ffd369');
    }
    const pill = document.getElementById('clock-source-pill');
    if (pill) {
      pill.textContent = clockSource;
      pill.style.color = clockIrctcSynced ? '#7ee787' : (clockSynced ? '#ffd369' : '#f85149');
    }
  }

  function updateTimer() {
    const validOffset = (typeof clockOffsetMs === 'number' && Math.abs(clockOffsetMs) <= 30000) ? clockOffsetMs : 0;
    const irctcNowMs = Date.now() + validOffset;
    const ist = formatIstParts(irctcNowMs);

    const headerClk = document.getElementById('irctc-header-clock');
    if (headerClk) headerClk.textContent = ist.short;
    const cardClk = document.getElementById('irctc-card-clock');
    if (cardClk) cardClk.textContent = ist.full;

    const now = new Date(irctcNowMs);
    const target = new Date(now.getTime());
    target.setHours(quotaWindow().hour, 0, 0, 0);
    const diff = target - now;
    const cd = document.getElementById('cd');
    if (diff <= 0) {
      cd.textContent = 'WINDOW OPEN';
      cd.style.color = '#7ee787';
      return;
    }
    const h = String(Math.floor(diff / 3600000)).padStart(2, '0');
    const m = String(Math.floor((diff % 3600000) / 60000)).padStart(2, '0');
    const s = String(Math.floor((diff % 60000) / 1000)).padStart(2, '0');
    const ms = String(diff % 1000).padStart(3, '0');
    cd.textContent = h + ":" + m + ":" + s + "." + ms;
    cd.style.color = diff < 60000 ? "#f85149" : "#7ee787";
  }
  setInterval(updateTimer, 50);

  function updateAvailTrainDisplay(forceReset) {
    const tNum = (document.getElementById('t-num')?.value || '').trim();
    const jClass = (document.getElementById('j-class')?.value || '').trim();
    const availTrain = document.getElementById('avail-train');
    if (availTrain && (forceReset || !availTrain.dataset.hasLive)) {
      delete availTrain.dataset.hasLive;
      availTrain.textContent = 'Train ' + (tNum || '--') + ' · ' + (jClass || '--');
    }
    if (forceReset) {
      const availBadge = document.getElementById('avail-badge');
      if (availBadge) {
        availBadge.textContent = 'NOT CHECKED';
        availBadge.style.background = '#21262d';
        availBadge.style.color = '#8b949e';
      }
      const availText = document.getElementById('avail-text');
      if (availText) {
        availText.textContent = '--';
        availText.style.color = '#8b949e';
      }
      const availCard = document.getElementById('avail-card');
      if (availCard) {
        availCard.style.borderColor = 'var(--border)';
        availCard.style.background = 'var(--card)';
      }
      const availSub = document.getElementById('avail-sub');
      if (availSub) availSub.style.display = 'none';
    }
  }

  async function loadConfig() {
    try {
      const res = await fetch('/api/config');
      const data = await res.json();
      if (data.journey) {
        document.getElementById('j-from').value = data.journey.from || '';
        document.getElementById('j-to').value = data.journey.to || '';
        document.getElementById('j-date').value = data.journey.date || '';
        document.getElementById('j-class').value = data.journey.classCode || '3A';
        document.getElementById('j-quota').value = data.journey.quota || 'GENERAL';
        const bc = document.getElementById('j-booking-choice');
        if (bc) bc.value = data.journey.bookingChoice || 'WAITLIST_OK';
        const cOnly = document.getElementById('j-confirm-only');
        if (cOnly) cOnly.checked = Boolean(data.journey.bookOnlyIfConfirmed);
      }
      if (data.train) document.getElementById('t-num').value = data.train.number || '';
      if (data.presets) {
        const sel = document.getElementById('preset-selector');
        if (sel) {
          sel.innerHTML = '<option value="">-- Apply Preset Roster --</option>';
          Object.keys(data.presets).forEach(k => {
            const opt = document.createElement('option');
            opt.value = k;
            opt.textContent = k + ' (' + data.presets[k].length + ' pax)';
            sel.appendChild(opt);
          });
        }
      }
      if (data.passengers && Array.isArray(data.passengers) && data.passengers.length > 0) {
        currentPassengers = data.passengers;
      }
      renderPassengersUi();
      if (data.mobile) document.getElementById('p-mob').value = data.mobile;
      if (data.login) {
        if (data.login.username) document.getElementById('l-user').value = data.login.username;
        if (data.login.password) document.getElementById('l-pass').value = data.login.password;
      }
      if (data.payment) {
        document.getElementById('p-upi').value = data.payment.upiId || '';
        const pp = document.getElementById('p-payment-provider');
        if (pp) {
          pp.value = data.payment.provider || 'PAYTM_UPI';
          updatePaymentProviderDisplay(pp.value);
        }
      }
      if (data.timingProfile) {
        const tp = document.getElementById('p-timing-profile');
        if (tp) tp.value = data.timingProfile;
      }
      updateQuotaPreview();
      updateAvailTrainDisplay();
    } catch (e) { console.error(e); }
  }

  function journeyPayload() {
    return {
      journey: {
        from: document.getElementById('j-from').value.toUpperCase().trim(),
        to: document.getElementById('j-to').value.toUpperCase().trim(),
        date: document.getElementById('j-date').value.trim(),
        classCode: document.getElementById('j-class').value,
        quota: document.getElementById('j-quota').value,
        bookingChoice: document.getElementById('j-booking-choice')?.value || 'WAITLIST_OK',
        bookOnlyIfConfirmed: document.getElementById('j-confirm-only')?.checked || false
      },
      train: { number: document.getElementById('t-num').value.trim() }
    };
  }

  function setSaveState(text, color) {
    const el = document.getElementById('save-state');
    if (!el) return;
    el.textContent = text;
    el.style.color = color || '#7ee787';
  }

  async function postConfig(payload) {
    const res = await fetch('/api/config', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(payload)
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
  }

  async function onJourneyChange() {
    updateQuotaPreview();
    updateAvailTrainDisplay(true);
    const payload = journeyPayload();
    if (!payload.journey.from || !payload.journey.to || !payload.journey.date) {
      setSaveState('incomplete — not saved', '#f85149');
      return;
    }
    setSaveState('saving…', '#d29922');
    try {
      await postConfig(payload);
      setSaveState('saved ✓', '#7ee787');
    } catch (e) {
      setSaveState('save failed', '#f85149');
    }
  }

  async function saveConfig() {
    for (let i = 0; i < currentPassengers.length; i++) {
      syncPassengerFromUi(i);
    }
    const payload = journeyPayload();
    payload.passengers = currentPassengers;
    payload.mobile = document.getElementById('p-mob')?.value || '';
    payload.payment = {
      mode: "UPI",
      upiId: document.getElementById('p-upi')?.value || '',
      provider: document.getElementById('p-payment-provider')?.value || 'PAYTM_UPI'
    };
    payload.timingProfile = document.getElementById('p-timing-profile')?.value || 'OPTION_1_DEFAULT';

    try {
      await postConfig(payload);
      setSaveState('saved ✓ (' + currentPassengers.length + ' pax)', '#7ee787');
      alert("Configuration Saved for " + currentPassengers.length + " passenger(s)!");
    } catch (e) {
      setSaveState('save failed', '#f85149');
      alert("Save failed — is the dashboard running?");
    }
    updateQuotaPreview();
  }

  function updatePaymentProviderDisplay(provider) {
    const s8Name = document.getElementById('step-8-name');
    if (s8Name) {
      if (provider === 'IPAY_UPI') {
        s8Name.textContent = 'IRCTC iPay (Direct QR)';
      } else if (provider === 'IRCTC_EWALLET') {
        s8Name.textContent = 'IRCTC e-Wallet (Instant Payment)';
      } else {
        s8Name.textContent = 'Multiple Payment Service (QR)';
      }
    }
  }

  async function onPaymentProviderChange() {
    const provider = document.getElementById('p-payment-provider')?.value || 'PAYTM_UPI';
    updatePaymentProviderDisplay(provider);
    setSaveState('saving…', '#d29922');
    try {
      await postConfig({ payment: { mode: "UPI", upiId: document.getElementById('p-upi')?.value || '', provider } });
      setSaveState('saved ✓', '#7ee787');
    } catch (e) {
      setSaveState('save failed', '#f85149');
    }
  }

  async function onTimingProfileChange() {
    const timingProfile = document.getElementById('p-timing-profile')?.value || 'OPTION_1_DEFAULT';
    setSaveState('saving…', '#d29922');
    try {
      await postConfig({ timingProfile });
      setSaveState('saved ✓ (' + (timingProfile === 'OPTION_2_TURBO_10S' ? '⚡ Turbo' : 'Safe') + ')', '#7ee787');
    } catch (e) {
      setSaveState('save failed', '#f85149');
    }
  }

  function togglePassVisibility() {
    const input = document.getElementById('l-pass');
    if (input) {
      input.type = input.type === 'password' ? 'text' : 'password';
    }
  }

  async function onCredentialsChange() {
    const username = document.getElementById('l-user')?.value.trim() || '';
    const password = document.getElementById('l-pass')?.value || '';
    setSaveState('saving credentials…', '#d29922');
    try {
      await postConfig({ login: { username, password } });
      setSaveState('credentials saved ✓', '#7ee787');
    } catch (e) {
      console.error(e);
      setSaveState('save failed', '#f85149');
    }
  }

  async function saveCredentials() {
    const username = document.getElementById('l-user')?.value.trim() || '';
    const password = document.getElementById('l-pass')?.value || '';
    if (!username) {
      alert('Please enter an IRCTC User ID');
      return;
    }
    setSaveState('saving…', '#d29922');
    try {
      await postConfig({ login: { username, password } });
      setSaveState('saved to config.json ✓', '#7ee787');
      alert('IRCTC User ID & Password saved to config.json!');
    } catch (e) {
      console.error(e);
      alert('Failed to save credentials: ' + e.message);
    }
  }

  // Auto-refresh step statuses in UI on fresh start
  function resetStepVisuals() {
    for (let i = 0; i <= 8; i++) {
      const el = document.getElementById('step-' + i);
      const badge = document.getElementById('badge-' + i);
      if (el) {
        el.className = 'step-item is-idle';
      }
      if (badge) {
        badge.textContent = 'READY';
      }
    }
    // Hide and clear QR code & fullscreen modal
    const qrCard = document.getElementById('qr-card');
    if (qrCard) qrCard.style.display = 'none';
    const qrThumb = document.getElementById('qr-thumb');
    if (qrThumb) qrThumb.src = '';
    const qrLarge = document.getElementById('qr-large');
    if (qrLarge) qrLarge.src = '';
    const qrModal = document.getElementById('qr-modal');
    if (qrModal) {
      qrModal.style.display = 'none';
      delete qrModal.dataset.modalType;
    }

    // Clear live screen mirror to blank/idle state
    const liveShot = document.getElementById('live-shot');
    const noShot = document.getElementById('no-shot');
    if (liveShot) {
      liveShot.style.display = 'none';
      liveShot.src = '';
    }
    if (noShot) {
      noShot.style.display = 'block';
    }

    // Reset Seat Availability card visuals
    const availCard = document.getElementById('avail-card');
    if (availCard) {
      availCard.style.borderColor = 'var(--border)';
      availCard.style.background = 'var(--card)';
    }
    const availBadge = document.getElementById('avail-badge');
    if (availBadge) {
      availBadge.textContent = 'NOT CHECKED';
      availBadge.style.background = '#21262d';
      availBadge.style.color = '#8b949e';
    }
    const availText = document.getElementById('avail-text');
    if (availText) {
      availText.textContent = '--';
      availText.style.color = '#8b949e';
    }
    const availTrain = document.getElementById('avail-train');
    if (availTrain) {
      delete availTrain.dataset.hasLive;
      const tNum = (document.getElementById('t-num')?.value || '').trim();
      const jClass = (document.getElementById('j-class')?.value || '').trim();
      availTrain.textContent = 'Train ' + (tNum || '--') + ' · ' + (jClass || '--');
    }
    const availSub = document.getElementById('avail-sub');
    if (availSub) availSub.style.display = 'none';
  }

  async function resetBrowser() {
    resetStepVisuals();
    const qrCard = document.getElementById('qr-card');
    if (qrCard) qrCard.style.display = 'none';

    const btns = document.querySelectorAll('.btn-reset-browser');
    btns.forEach(b => { b.textContent = '⏳ Launching Fresh Browser...'; b.disabled = true; });

    try {
      await fetch('/api/action', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({ action: 'reset_browser' })
      });
    } catch (e) {
      console.error(e);
    } finally {
      setTimeout(() => {
        btns.forEach(b => {
          b.disabled = false;
          if (b.id === 'header-reset-btn') b.textContent = '🌐 NEW BROWSER SESSION';
          else b.textContent = '🔄 Reset & New Browser';
        });
        pollStatus();
      }, 4000);
    }
  }

  async function resetSteps() {
    return resetBrowser();
  }

  let guardrailEnabled = true;
  const prereqMap = { 1: 0, 2: 1, 3: 2, 4: 3, 5: 4, 6: 5, 8: 6 };

  async function toggleNetworkRecord(enabled) {
    const badge = document.getElementById('rec-badge');
    if (badge) {
      badge.textContent = enabled ? '🔴 REC (Recording)' : 'Record Network';
      badge.style.color = enabled ? '#f85149' : '#8b949e';
    }
    await fetch('/api/network-recorder', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({ enabled })
    });
  }

  async function exportNetworkLog() {
    try {
      const res = await fetch('/api/network-recorder/download');
      if (!res.ok) {
        alert('No recorded network log found yet. Please make sure "Record Network" is turned ON first.');
        return;
      }
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.style.display = 'none';
      a.href = url;
      a.download = 'network_flight_recorder.jsonl';
      document.body.appendChild(a);
      a.click();
      setTimeout(() => {
        window.URL.revokeObjectURL(url);
        a.remove();
      }, 1000);
    } catch (err) {
      alert('Failed to download network log: ' + err);
    }
  }

  async function clearNetworkLog() {
    if (!confirm('Clear the recorded network log file?')) return;
    await fetch('/api/network-recorder', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({ action: 'clear' })
    });
    alert('Network log cleared!');
  }

  async function toggleGuardrail(enabled) {
    guardrailEnabled = enabled;
    const txt = document.getElementById('guardrail-text');
    if (txt) {
      txt.textContent = enabled ? 'GUARD ON' : 'GUARD OFF';
      txt.style.color = enabled ? '#7ee787' : '#8b949e';
    }
    await fetch('/api/action', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({ action: 'set_guardrail', enabled })
    });
    pollStatus();
  }

  async function toggleMode(isManual) {
    const mode = isManual ? 'manual' : 'auto';
    const modeText = document.getElementById('mode-text');
    if (modeText) {
      modeText.textContent = isManual ? 'MANUAL' : 'AUTO';
      modeText.style.color = isManual ? '#79c0ff' : '#58a6ff';
    }
    const banner = document.getElementById('manual-banner');
    if (banner) banner.style.display = isManual ? 'block' : 'none';
    const runAll = document.getElementById('run-all-btn');
    if (runAll) {
      if (isManual) {
        runAll.textContent = '👤 MANUAL ASSIST (TRACKING LIVE)';
        runAll.style.background = '#1f6feb';
      } else {
        runAll.textContent = '⚡ EXECUTE ALL STEPS';
        runAll.style.background = '#e5534b';
      }
    }
    await fetch('/api/action', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({ action: 'set_mode', mode })
    });
  }

  async function triggerStep(n) {
    if (guardrailEnabled) {
      const prereq = prereqMap[n];
      if (prereq !== undefined && n !== 7) {
        const prereqBadge = document.getElementById('badge-' + prereq);
        const isDone = prereqBadge && prereqBadge.textContent.indexOf('DONE') !== -1;
        if (!isDone) {
          alert('🛡️ Step Guardrail: Step ' + n + ' requires Step ' + prereq + ' to be completed first!');
          return;
        }
      }
    }

    const el = document.getElementById('step-' + n);
    const badge = document.getElementById('badge-' + n);
    if (el) {
      el.className = 'step-item is-running';
    }
    if (badge) badge.textContent = '⚡ RUNNING...';

    const res = await fetch('/api/action', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({ action: 'run_step', step: n })
    });
    const result = await res.json().catch(() => ({}));
    if (res.status === 403 || result.error) {
      alert('🔒 ' + (result.error || 'License activation required.'));
      document.getElementById('license-card')?.scrollIntoView({ behavior: 'smooth' });
    }
    pollStatus();
  }

  async function triggerAction(action) {
    if (action === 'run_all' || action === 'schedule' || action === 'cancel') {
      // Refresh UI automatically on fresh start
      resetStepVisuals();
    }
    const schedBtn = document.getElementById('header-schedule-btn');
    if (schedBtn) {
      if (action === 'schedule') {
        schedBtn.className = 'btn-armed';
        schedBtn.innerHTML = '🎯 SCHEDULE ARMED';
      } else if (action === 'cancel') {
        schedBtn.className = 'primary';
        schedBtn.innerHTML = '▶ ACTIVATE SCHEDULE';
      }
    }
    const res = await fetch('/api/action', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({ action })
    });
    const result = await res.json().catch(() => ({}));
    if (res.status === 403 || result.error) {
      alert('🔒 ' + (result.error || 'License activation required.'));
      document.getElementById('license-card')?.scrollIntoView({ behavior: 'smooth' });
    }
    pollStatus();
  }

  // Poll status: updates green for completed, amber for running, refreshes on fresh start
  async function pollStatus() {
    try {
      const res = await fetch('/api/status');
      const data = await res.json();
      if (!data || !data.steps) return;

      // Update schedule button state: idle vs armed vs working
      const isWorking = Boolean(data.isRunning || data.busyLabel || Object.values(data.steps || {}).some(s => s && s.status === 'running'));
      const schedBtn = document.getElementById('header-schedule-btn');
      if (schedBtn) {
        if (isWorking) {
          schedBtn.className = 'btn-working';
          schedBtn.innerHTML = '⚡ SPRINT WORKING...';
          schedBtn.title = 'Booking sprint is currently executing: ' + (data.busyLabel || 'running steps');
        } else if (data.isScheduled) {
          schedBtn.className = 'btn-armed';
          schedBtn.innerHTML = '🎯 SCHEDULE ARMED';
          schedBtn.title = 'Schedule is armed and waiting for booking window countdown!';
        } else {
          schedBtn.className = 'primary';
          schedBtn.innerHTML = '▶ ACTIVATE SCHEDULE';
          schedBtn.title = 'Click to arm schedule for automatic Tatkal execution';
        }
      }

      if (data.clockSync) {
        applyClockSyncState(data.clockSync);
      }

      if (data.steps) {
        renderWaterfall(data.steps);
      }

      if (data.mode) {
        const isManual = data.mode === 'manual';
        const toggle = document.getElementById('mode-toggle');
        if (toggle && toggle.checked !== isManual) toggle.checked = isManual;
        const modeText = document.getElementById('mode-text');
        if (modeText) {
          modeText.textContent = isManual ? 'MANUAL' : 'AUTO';
          modeText.style.color = isManual ? '#79c0ff' : '#58a6ff';
        }
        const banner = document.getElementById('manual-banner');
        if (banner) banner.style.display = isManual ? 'block' : 'none';
        const runAll = document.getElementById('run-all-btn');
        if (runAll) {
          if (isManual) {
            runAll.textContent = '👤 MANUAL ASSIST (TRACKING LIVE)';
            runAll.style.background = '#1f6feb';
          } else {
            runAll.textContent = '⚡ EXECUTE ALL STEPS';
            runAll.style.background = '#e5534b';
          }
        }
      }

      if (typeof data.guardrail === 'boolean') {
        guardrailEnabled = data.guardrail;
        const toggle = document.getElementById('guardrail-toggle');
        if (toggle && toggle.checked !== guardrailEnabled) toggle.checked = guardrailEnabled;
        const txt = document.getElementById('guardrail-text');
        if (txt) {
          txt.textContent = guardrailEnabled ? 'GUARD ON' : 'GUARD OFF';
          txt.style.color = guardrailEnabled ? '#7ee787' : '#8b949e';
        }
      }

      if (typeof data.networkRecording === 'boolean') {
        const toggle = document.getElementById('rec-network-toggle');
        const badge = document.getElementById('rec-badge');
        if (toggle && toggle.checked !== data.networkRecording) {
          toggle.checked = data.networkRecording;
        }
        if (badge) {
          badge.textContent = data.networkRecording ? '🔴 REC (Recording)' : 'Record Network';
          badge.style.color = data.networkRecording ? '#f85149' : '#8b949e';
        }
      }

      let paymentActive = false;

      for (let i = 0; i <= 8; i++) {
        const item = document.getElementById('step-' + i);
        const badge = document.getElementById('badge-' + i);
        if (!item || !badge) continue;

        const s = data.steps[i];
        const status = s ? s.status : 'idle';

        item.classList.remove('is-idle', 'is-running', 'is-completed', 'is-failed');

        // Button locking based on guardrail prerequisites
        const prereq = prereqMap[i];
        const canRun = !guardrailEnabled || prereq === undefined || i === 7 || data.steps[prereq]?.status === 'completed';
        const btn = item.querySelector('button');
        if (btn) {
          if (!canRun && status !== 'completed' && status !== 'running') {
            btn.disabled = true;
            btn.style.opacity = '0.35';
            btn.style.cursor = 'not-allowed';
            btn.title = 'Guardrail: Step ' + prereq + ' must be completed first';
          } else {
            btn.disabled = false;
            btn.style.opacity = '1';
            btn.style.cursor = 'pointer';
            btn.title = '';
          }
        }

        if (status === 'completed') {
          item.classList.add('is-completed');
          const dur = s.durationMs ? ' (' + (s.durationMs / 1000).toFixed(1) + 's)' : '';
          badge.textContent = '✓ DONE' + dur;
        } else if (status === 'running') {
          item.classList.add('is-running');
          badge.textContent = '⚡ RUNNING...';
          if (i === 8) paymentActive = true;
        } else if (status === 'failed') {
          item.classList.add('is-failed');
          if (i === 3 && data.availability?.status === 'NOT_AVAILABLE') {
            badge.textContent = '❌ NOT AVAIL';
          } else if (i === 3 && data.availability?.status === 'WAITLIST' && !data.availability?.proceeded) {
            badge.textContent = '🚫 STOPPED (WL)';
          } else {
            badge.textContent = '❌ FAILED';
          }
        } else {
          item.classList.add('is-idle');
          badge.textContent = 'READY';
        }
      }

      // Update Live Seat Availability Card
      const availCard = document.getElementById('avail-card');
      const availBadge = document.getElementById('avail-badge');
      const availTrain = document.getElementById('avail-train');
      const availText = document.getElementById('avail-text');
      const availSub = document.getElementById('avail-sub');

      const tNum = (document.getElementById('t-num')?.value || '').trim();
      const jClass = (document.getElementById('j-class')?.value || '').trim();

      if (data.availability && data.availability.status && (!data.availability.train || !tNum || data.availability.train === tNum)) {
        const av = data.availability;
        if (availTrain) {
          availTrain.dataset.hasLive = 'true';
          availTrain.textContent = 'Train ' + (av.train || tNum || '--') + ' · ' + (av.classCode || jClass || '--');
        }
        if (availText) availText.textContent = av.text;

        if (av.status === 'AVAILABLE') {
          if (availCard) {
            availCard.style.borderColor = '#2ea043';
            availCard.style.background = 'rgba(46, 160, 67, 0.12)';
          }
          if (availBadge) {
            availBadge.textContent = '✅ CONFIRMED AVAILABLE';
            availBadge.style.background = '#238636';
            availBadge.style.color = '#ffffff';
          }
          if (availText) availText.style.color = '#7ee787';
          if (availSub) {
            availSub.textContent = 'Seats available — Proceeded to Book Now';
            availSub.style.color = '#7ee787';
            availSub.style.display = 'block';
          }
        } else if (av.status === 'WAITLIST') {
          if (av.proceeded) {
            if (availCard) {
              availCard.style.borderColor = '#d29922';
              availCard.style.background = 'rgba(210, 153, 34, 0.14)';
            }
            if (availBadge) {
              availBadge.textContent = '⚠️ WAITLIST (OK TO BOOK)';
              availBadge.style.background = '#d29922';
              availBadge.style.color = '#0d1117';
            }
            if (availText) availText.style.color = '#ffd369';
            if (availSub) {
              availSub.textContent = 'Waitlist OK choice active — Proceeded to Book Now';
              availSub.style.color = '#ffd369';
              availSub.style.display = 'block';
            }
          } else {
            if (availCard) {
              availCard.style.borderColor = '#da3633';
              availCard.style.background = 'rgba(218, 54, 51, 0.16)';
            }
            if (availBadge) {
              availBadge.textContent = '🚫 WAITLIST (STOPPED)';
              availBadge.style.background = '#da3633';
              availBadge.style.color = '#ffffff';
            }
            if (availText) availText.style.color = '#f85149';
            if (availSub) {
              availSub.textContent = 'Stopped: Preference is set to "Only Available"';
              availSub.style.color = '#f85149';
              availSub.style.display = 'block';
            }
          }
        } else if (av.status === 'NOT_AVAILABLE') {
          if (availCard) {
            availCard.style.borderColor = '#da3633';
            availCard.style.background = 'rgba(218, 54, 51, 0.2)';
          }
          if (availBadge) {
            availBadge.textContent = '❌ NOT AVAILABLE';
            availBadge.style.background = '#da3633';
            availBadge.style.color = '#ffffff';
          }
          if (availText) availText.style.color = '#f85149';
          if (availSub) {
            availSub.textContent = 'No seats available — Booking halted immediately';
            availSub.style.color = '#f85149';
            availSub.style.display = 'block';
          }
        } else if (av.status === 'UNKNOWN') {
          if (availCard) {
            availCard.style.borderColor = '#d29922';
            availCard.style.background = 'rgba(210, 153, 34, 0.14)';
          }
          if (availBadge) {
            availBadge.textContent = '⚠️ UNKNOWN / STOPPED';
            availBadge.style.background = '#d29922';
            availBadge.style.color = '#0d1117';
          }
          if (availText) availText.style.color = '#ffd369';
          if (availSub) {
            availSub.textContent = 'Unrecognized availability string — Safety halted';
            availSub.style.color = '#ffd369';
            availSub.style.display = 'block';
          }
        }
      } else {
        updateAvailTrainDisplay();
      }

      // Check for QR display: if step 8 is running/completed or qrAvailable
      const qrCard = document.getElementById('qr-card');
      const qrThumb = document.getElementById('qr-thumb');
      const qrLarge = document.getElementById('qr-large');
      const qrModal = document.getElementById('qr-modal');

      const isQrActive = Boolean(data.qrAvailable || data.steps[8]?.status === 'completed' || data.steps[8]?.status === 'running');
      if (isQrActive && !lastQrState) {
        playChime();
      }
      lastQrState = isQrActive;

      if (qrCard) {
        if (isQrActive) {
          qrCard.style.display = 'flex';
          const stamp = Date.now();
          if (qrThumb && (!qrThumb.src || qrThumb.src.indexOf('/api/qr') === -1)) {
            qrThumb.src = '/api/qr?_r=' + stamp;
          }
          if (qrLarge && (!qrLarge.src || qrLarge.src.indexOf('/api/qr') === -1)) {
            qrLarge.src = '/api/qr?_r=' + stamp;
          }
        } else {
          qrCard.style.display = 'none';
          if (qrThumb) qrThumb.src = '';
          if (qrLarge) qrLarge.src = '';
          if (qrModal && qrModal.dataset.modalType === 'qr') {
            qrModal.style.display = 'none';
          }
        }
      }

      // Auto-refresh live screen mirror while steps are executing
      if (data.isRunning) {
        const liveShot = document.getElementById('live-shot');
        if (liveShot) {
          liveShot.src = '/api/screenshot?_r=' + Date.now();
        }
      }
    } catch (e) {}
  }
  setInterval(pollStatus, 350);

  async function pollLogs() {
    try {
      const res = await fetch('/api/logs');
      const logs = await res.json();
      const div = document.getElementById('logs');
      if (div && logs.length) {
        div.innerHTML = logs.map(l => {
          let color = '#58a6ff';
          if (l.category && l.category.includes('STEP')) color = '#7ee787';
          if (l.level === 2) color = '#d29922';
          if (l.level === 3) color = '#f85149';
          return '<div class="log-line"><span class="log-time" style="color:' + color + '">[' + l.timestamp + ']</span> <b style="color:' + color + '">[' + l.category + ']</b> ' + l.message + '</div>';
        }).join('');
        div.scrollTop = div.scrollHeight;
      }
    } catch (e) {}
  }
  setInterval(pollLogs, 400);

  function refreshShot() {
    const img = document.getElementById('live-shot');
    if (img) img.src = '/api/screenshot?_r=' + Date.now();
  }

  function openQrModal() {
    const m = document.getElementById('qr-modal');
    const qrLarge = document.getElementById('qr-large');
    const cap = document.getElementById('qr-modal-caption');
    if (cap) cap.innerHTML = '📲 Scan QR Code with any UPI App (GPay / PhonePe / Paytm / BHIM)<br><span style="font-size: 11px; color: #8b949e; font-weight: normal;">Click anywhere to dismiss</span>';
    if (m) m.dataset.modalType = 'qr';
    if (qrLarge) qrLarge.src = '/api/qr?_r=' + Date.now();
    if (m) m.style.display = 'flex';
  }

  function closeQrModal() {
    const m = document.getElementById('qr-modal');
    if (m) {
      m.style.display = 'none';
      delete m.dataset.modalType;
    }
    const qrLarge = document.getElementById('qr-large');
    if (qrLarge) qrLarge.src = '';
  }

  function openLiveModal() {
    const m = document.getElementById('qr-modal');
    const qrLarge = document.getElementById('qr-large');
    const cap = document.getElementById('qr-modal-caption');
    if (cap) cap.innerHTML = '🖥️ Live IRCTC Screen Mirror<br><span style="font-size: 11px; color: #8b949e; font-weight: normal;">Click anywhere to dismiss</span>';
    if (m) m.dataset.modalType = 'live';
    if (qrLarge) qrLarge.src = '/api/screenshot?_r=' + Date.now();
    if (m) m.style.display = 'flex';
  }

  async function loadLicenseStatus() {
    try {
      const res = await fetch('/api/license');
      const data = await res.json();
      const hwidInput = document.getElementById('lic-hwid');
      const keyInput = document.getElementById('lic-key');
      const badge = document.getElementById('lic-status-badge');
      const msg = document.getElementById('lic-msg');
      const banner = document.getElementById('lic-banner-unactivated');
      const card = document.getElementById('license-card');

      if (hwidInput && data.hwid) hwidInput.value = data.hwid;
      if (keyInput && data.licenseKey) keyInput.value = data.licenseKey;

      if (data.isLicensed) {
        if (badge) {
          badge.textContent = (data.status || 'ACTIVE') + (data.expiry ? ' · Exp: ' + String(data.expiry).split('T')[0] : '');
          badge.style.background = '#238636';
          badge.style.color = '#ffffff';
        }
        if (card) card.style.borderColor = '#238636';
        if (banner) banner.style.display = 'none';
        if (msg) {
          msg.style.display = 'block';
          msg.style.color = '#7ee787';
          msg.textContent = '✅ License active (' + (data.planType || 'PRO') + ' Plan)';
        }
      } else {
        if (badge) {
          badge.textContent = 'ACTIVATION REQUIRED';
          badge.style.background = '#da3633';
          badge.style.color = '#ffffff';
        }
        if (card) card.style.borderColor = '#da3633';
        if (banner) banner.style.display = 'flex';
        if (msg) {
          msg.style.display = 'block';
          msg.style.color = '#f85149';
          msg.textContent = data.reason ? '⚠️ ' + data.reason : '⚠️ Please enter and activate your license key.';
        }
      }
    } catch (e) {
      console.error('Error fetching license status:', e);
    }
  }

  async function activateLicense() {
    const key = (document.getElementById('lic-key')?.value || '').trim();
    if (!key) {
      alert('Please enter a license key');
      return;
    }
    const btn = document.getElementById('btn-activate-lic');
    const msg = document.getElementById('lic-msg');
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Verifying with server…';
    }
    try {
      const res = await fetch('/api/license', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ licenseKey: key })
      });
      const result = await res.json();
      if (result.success && result.valid) {
        alert('🎉 License Activated Successfully!\\nPlan: ' + (result.planType || 'PRO') + (result.expiry ? '\\nExpires: ' + String(result.expiry).split('T')[0] : ''));
        await loadLicenseStatus();
      } else {
        alert('❌ License Activation Failed:\\n' + (result.reason || 'Invalid license key'));
        if (msg) {
          msg.style.display = 'block';
          msg.style.color = '#f85149';
          msg.textContent = '❌ ' + (result.reason || 'Verification failed');
        }
      }
    } catch (e) {
      alert('Network error while activating license: ' + e.message);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = '⚡ Activate License';
      }
    }
  }

  function copyHWID() {
    const hwid = document.getElementById('lic-hwid')?.value || '';
    if (hwid) {
      navigator.clipboard.writeText(hwid).then(() => {
        alert('Machine HWID copied to clipboard:\\n' + hwid);
      }).catch(() => {
        prompt('Copy your Machine HWID below:', hwid);
      });
    }
  }

  loadConfig();
  loadLicenseStatus();
  pollStatus();
</script>
</body>
</html>`;
}
