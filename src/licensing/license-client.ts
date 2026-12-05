// ══════════════════════════════════════════════════════════════
//  LICENSE CLIENT — Serverless Google Apps Script Licensing Engine
// ══════════════════════════════════════════════════════════════

import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import got from 'got';
import { getMachineHWID } from './hwid';
import { LicenseVerificationResult, CachedLicenseState, SignedServerResponse } from './types';
import { logger } from '../utils/logger';

// HMAC secret baked into client bytecode (matches GAS secret)
const CLIENT_HMAC_SECRET = 'IRCTC_TATKAL_V3_SUPER_SECRET_HMAC_KEY_2026';

// Local cache path for offline grace period
const CACHE_FILE = path.join(process.cwd(), '.license.cache');

// 24 Hours offline grace period (in milliseconds)
const OFFLINE_GRACE_MS = 24 * 60 * 60 * 1000;

export class LicenseClient {
    private endpointUrl: string;
    private licenseKey: string;
    private appVersion: string;

    constructor(endpointUrl: string, licenseKey: string, appVersion: string = '3.0.0') {
        this.endpointUrl = endpointUrl;
        this.licenseKey = (licenseKey || '').trim().toUpperCase();
        this.appVersion = appVersion;
    }

    /**
     * Verify HMAC-SHA256 signature returned by GAS backend
     */
    private verifySignature(payloadString: string, signatureHex: string): boolean {
        try {
            const hmac = crypto.createHmac('sha256', CLIENT_HMAC_SECRET);
            hmac.update(payloadString);
            const expectedHex = hmac.digest('hex');
            return crypto.timingSafeEqual(Buffer.from(expectedHex), Buffer.from(signatureHex));
        } catch {
            return false;
        }
    }

    /**
     * Read and decrypt local cached license state
     */
    private readCachedState(): CachedLicenseState | null {
        try {
            if (!fs.existsSync(CACHE_FILE)) return null;
            const content = fs.readFileSync(CACHE_FILE, 'utf8');
            return JSON.parse(content) as CachedLicenseState;
        } catch {
            return null;
        }
    }

    /**
     * Save verified license state locally for offline grace period
     */
    private writeCachedState(state: CachedLicenseState): void {
        try {
            fs.writeFileSync(CACHE_FILE, JSON.stringify(state, null, 2), 'utf8');
        } catch (e: any) {
            logger.warn('LICENSE', `Could not write license cache: ${e.message}`);
        }
    }

    /**
     * Primary Verification Flow
     */
    public async verify(): Promise<LicenseVerificationResult> {
        const hwid = getMachineHWID();

        if (!this.licenseKey) {
            return {
                valid: false,
                code: 'NO_KEY',
                reason: 'No license key configured. Please enter your license key in Settings.'
            };
        }

        // If no server endpoint is configured yet, allow offline validation with warning
        if (!this.endpointUrl || !this.endpointUrl.startsWith('http')) {
            logger.warn('LICENSE', 'No GAS License Endpoint URL configured. Operating in unlinked mode.');
            return {
                valid: true,
                status: 'ACTIVE',
                planType: 'LOCAL_DEV',
                reason: 'Development Mode (No Remote Server Configured)'
            };
        }

        try {
            logger.info('LICENSE', `Checking license with server... (HWID: ${hwid})`);

            const url = new URL(this.endpointUrl);
            url.searchParams.set('action', 'verify');
            url.searchParams.set('licenseKey', this.licenseKey);
            url.searchParams.set('hwid', hwid);
            url.searchParams.set('appVersion', this.appVersion);

            const response = await got.get(url.toString(), {
                responseType: 'json',
                followRedirect: true,
                timeout: { request: 6000 },
                retry: { limit: 1 }
            });

            const body = response.body as any;

            // Handle signed vs direct errors
            if (body.signature && body.payload) {
                // Cryptographic validation of backend response
                const payloadStr = JSON.stringify(body.payload);
                const isValidSignature = this.verifySignature(payloadStr, body.signature);

                if (!isValidSignature) {
                    logger.error('LICENSE', 'HMAC Signature verification failed! Possible MITM/tamper attempt.');
                    return {
                        valid: false,
                        code: 'TAMPER_DETECTED',
                        reason: 'Security check failed. Server signature could not be verified.'
                    };
                }

                if (body.payload.success && body.payload.data) {
                    const data = body.payload.data;

                    // Save verified state to cache
                    this.writeCachedState({
                        licenseKey: this.licenseKey,
                        hwid: hwid,
                        lastVerifiedAt: new Date().toISOString(),
                        expiryDate: data.expiryDate,
                        planType: data.planType,
                        signature: body.signature
                    });

                    logger.info('LICENSE', `✅ License Verified: [${data.planType}] (Expires: ${data.expiryDate || 'Lifetime'})`);
                    return {
                        valid: true,
                        status: data.status,
                        planType: data.planType,
                        expiryDate: data.expiryDate,
                        firstActivation: data.firstActivation,
                        verifiedAt: data.verifiedAt
                    };
                }
            }

            // Unsigned direct rejection from server
            return {
                valid: false,
                code: body.code || 'SERVER_REJECTED',
                reason: body.message || 'Server rejected license activation.'
            };

        } catch (networkErr: any) {
            logger.warn('LICENSE', `Remote license check unreachable: ${networkErr.message}. Checking offline cache...`);

            // Offline Grace Period Handler
            const cached = this.readCachedState();
            if (cached && cached.licenseKey === this.licenseKey && cached.hwid === hwid) {
                const lastCheckTime = new Date(cached.lastVerifiedAt).getTime();
                const now = Date.now();

                if (now - lastCheckTime < OFFLINE_GRACE_MS) {
                    const hoursLeft = Math.round((OFFLINE_GRACE_MS - (now - lastCheckTime)) / (1000 * 60 * 60));
                    logger.info('LICENSE', `🛡️ Offline grace period valid (${hoursLeft}h remaining). Proceeding.`);
                    return {
                        valid: true,
                        status: 'ACTIVE',
                        planType: cached.planType,
                        expiryDate: cached.expiryDate,
                        isOfflineGrace: true,
                        verifiedAt: cached.lastVerifiedAt
                    };
                } else {
                    return {
                        valid: false,
                        code: 'GRACE_EXPIRED',
                        reason: 'Offline grace period expired (24h). Please connect to the internet to verify your license.'
                    };
                }
            }

            return {
                valid: false,
                code: 'NETWORK_ERROR',
                reason: 'Could not connect to license server, and no valid offline cache was found.'
            };
        }
    }
}
