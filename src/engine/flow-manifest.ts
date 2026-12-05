// ══════════════════════════════════════════════════════════════
//  FLOW MANIFEST — Dynamic Remote Selector Hot-Patching Engine
// ══════════════════════════════════════════════════════════════
// Decouples automation mechanics from IRCTC DOM selectors.
// Selectors and delays can be hot-patched remotely via Google
// Sheets / Apps Script without requiring client app rebuilds.
// ══════════════════════════════════════════════════════════════

import * as fs from 'fs';
import * as path from 'path';
import got from 'got';
import { FlowManifest } from '../licensing/types';
import { logger } from '../utils/logger';

const MANIFEST_CACHE_FILE = path.join(process.cwd(), '.flow-manifest.cache.json');

const DEFAULT_FLOW_MANIFEST: FlowManifest = {
    version: '3.1.0',
    minAppVersion: '3.0.0',
    updatedAt: '2026-11-22T00:00:00.000Z',
    selectors: {
        passengerPage: {
            payModeBhimUpi: "input[name='paymentType'][value='2']",
            payModeIpay: "input[name='paymentType'][value='1']",
            continueButton: "button.train_Search.btnDefault"
        },
        reviewPage: {
            continueButton: "button.train_Search.btnDefault",
            captchaInput: "#captcha, input[placeholder*='aptcha']"
        },
        paymentPage: {
            bhimOption: "div.payment-option:has-text('BHIM'), label:has-text('BHIM')",
            payButton: "button:has-text('Pay')"
        }
    },
    timing: {
        step3RetryDelayMs: 1400,
        step5ProceedDelayMs: 1200,
        quotaSyncOffsetMs: -450
    }
};

class FlowManifestEngine {
    private currentManifest: FlowManifest;

    constructor() {
        this.currentManifest = this.loadLocalManifest();
    }

    /**
     * Load manifest from local disk cache or default fallback
     */
    private loadLocalManifest(): FlowManifest {
        try {
            if (fs.existsSync(MANIFEST_CACHE_FILE)) {
                const raw = fs.readFileSync(MANIFEST_CACHE_FILE, 'utf8');
                const parsed = JSON.parse(raw);
                logger.debug('FLOW_MANIFEST', `Loaded cached manifest v${parsed.version}`);
                return parsed;
            }
        } catch (e: any) {
            logger.warn('FLOW_MANIFEST', `Failed to read cached manifest: ${e.message}`);
        }
        return DEFAULT_FLOW_MANIFEST;
    }

    /**
     * Save updated manifest to disk cache
     */
    private saveManifest(manifest: FlowManifest): void {
        try {
            fs.writeFileSync(MANIFEST_CACHE_FILE, JSON.stringify(manifest, null, 2), 'utf8');
            this.currentManifest = manifest;
        } catch (e: any) {
            logger.warn('FLOW_MANIFEST', `Failed to cache manifest: ${e.message}`);
        }
    }

    /**
     * Fetch remote manifest from Google Apps Script Web App
     */
    public async fetchRemoteManifest(endpointUrl: string): Promise<boolean> {
        if (!endpointUrl || !endpointUrl.startsWith('http')) {
            return false;
        }

        try {
            logger.info('FLOW_MANIFEST', 'Checking for remote flow hot-patches...');
            const url = new URL(endpointUrl);
            url.searchParams.set('action', 'manifest');

            const response = await got.get(url.toString(), {
                responseType: 'json',
                followRedirect: true,
                timeout: { request: 5000 },
                retry: { limit: 1 }
            });

            const body = response.body as any;
            const manifestData = body?.payload?.manifest || body?.manifest;

            if (manifestData && manifestData.version) {
                if (manifestData.version !== this.currentManifest.version) {
                    logger.info('FLOW_MANIFEST', `⚡ New flow patch applied: v${this.currentManifest.version} -> v${manifestData.version}`);
                } else {
                    logger.info('FLOW_MANIFEST', `Flow rules up-to-date (v${manifestData.version})`);
                }
                this.saveManifest(manifestData);
                return true;
            }
        } catch (e: any) {
            logger.warn('FLOW_MANIFEST', `Remote manifest fetch bypassed: ${e.message}. Using active cache.`);
        }
        return false;
    }

    /**
     * Get dynamic selector with fallback
     */
    public getSelector(section: string, key: string, fallback: string): string {
        try {
            const val = this.currentManifest.selectors?.[section]?.[key];
            if (val && typeof val === 'string') return val;
        } catch {}
        return fallback;
    }

    /**
     * Get dynamic timing parameter with fallback
     */
    public getTiming(key: string, fallback: number): number {
        try {
            const val = this.currentManifest.timing?.[key];
            if (typeof val === 'number') return val;
        } catch {}
        return fallback;
    }

    /**
     * Get full active manifest
     */
    public getManifest(): FlowManifest {
        return this.currentManifest;
    }
}

export const flowManifest = new FlowManifestEngine();
