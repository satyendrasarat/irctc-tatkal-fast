// ══════════════════════════════════════════════════════════════
//  CLOCK SYNCHRONIZATION ENGINE
//  Calibrates local machine clock against IRCTC server time & atomic NTP
//  Uses monotonic performance.now() anchoring + RTT compensation for ms precision
// ══════════════════════════════════════════════════════════════

import { Page, Request } from 'playwright';
import * as dgram from 'dgram';
import { performance } from 'perf_hooks';
import got from 'got';
import { logger } from '../utils/logger';

/** Accept clock skew up to 30 seconds (real machines can drift 3–10s behind/ahead of NTP). */
export const MAX_CLOCK_DRIFT_MS = 30000;

/** NTP epoch (Jan 1 1900) to Unix epoch (Jan 1 1970) offset in seconds. */
const NTP_EPOCH_OFFSET_SEC = 2208988800;

/** IST offset from UTC (+05:30) in milliseconds. */
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

export interface ClockSample {
    offset: number;       // Server time minus local time in ms
    rtt: number;          // Round-trip time in ms
    timestamp: number;    // When the sample was taken
    source: string;       // NTP, HTTP HEAD, Dynamic API Date, Test...
    rawServerSecMs?: number; // Exact whole-second epoch ms for HTTP Date header quantization bounds
    adjustedClientMs?: number; // Client receive time minus rtt/2
}

export interface ClockStats {
    offsetMs: number;
    synced: boolean;
    irctcSynced: boolean;
    sampleCount: number;
    irctcSampleCount: number;
    ntpSampleCount: number;
    source: string;
    irctcServerTimeMs: number;
    irctcTime: string;
    irctcTimeIst: string;
    localTime: string;
    localTimeIst: string;
    avgRttMs: number;
}

/** Format an epoch timestamp as HH:MM:SS.mmm in IST (UTC+05:30). */
export function formatIstTime(epochMs: number): string {
    const d = new Date(epochMs + IST_OFFSET_MS);
    const hh = String(d.getUTCHours()).padStart(2, '0');
    const mm = String(d.getUTCMinutes()).padStart(2, '0');
    const ss = String(d.getUTCSeconds()).padStart(2, '0');
    const mmm = String(d.getUTCMilliseconds()).padStart(3, '0');
    return `${hh}:${mm}:${ss}.${mmm}`;
}

function isIrctcSource(source: string): boolean {
    return source === 'Dynamic API Date' || source.startsWith('IRCTC');
}

function isNtpOrFallbackSource(source: string): boolean {
    return source === 'NTP' || source === 'HTTP HEAD';
}

export class ClockSyncEngine {
    private offsetMs: number = 0;
    private anchorServerMs: number = Date.now();
    private anchorMonoMs: number = performance.now();
    private hasAnchor: boolean = false;
    private syncSource: string = 'Local (Unsynced)';

    private irctcSamples: ClockSample[] = [];
    private ntpSamples: ClockSample[] = [];
    private testSamples: ClockSample[] = [];
    private maxSamples: number = 10;
    private attachedPages = new WeakSet<Page>();
    private requestTimers = new WeakMap<Request, number>();
    private lastIrctcSampleTime: number = 0;
    private lastLogTime: number = 0;
    private syncInFlight: Promise<number> | null = null;

    /**
     * Return synchronized Date object corresponding to IRCTC server time
     */
    public now(): Date {
        return new Date(this.nowMs());
    }

    /**
     * Return synchronized millisecond timestamp using monotonic drift-free anchor
     */
    public nowMs(): number {
        if (!this.hasAnchor) {
            return Date.now() + this.offsetMs;
        }
        return Math.round(this.anchorServerMs + (performance.now() - this.anchorMonoMs));
    }

    /**
     * Return current calculated clock offset in milliseconds
     * Positive means local clock is behind IRCTC; Negative means local clock is ahead.
     */
    public getOffsetMs(): number {
        return this.offsetMs;
    }

    /**
     * Whether at least one valid clock sync calibration has been completed
     */
    public isSynced(): boolean {
        return this.totalSampleCount() > 0;
    }

    /**
     * Whether at least one live IRCTC server response sample has been recorded
     */
    public isIrctcSynced(): boolean {
        return this.irctcSamples.length > 0;
    }

    private totalSampleCount(): number {
        return this.irctcSamples.length + this.ntpSamples.length + this.testSamples.length;
    }

    /**
     * Summary status for logs and Web Dashboard
     */
    public getStats(): ClockStats {
        const syncedNowMs = this.nowMs();
        const localNowMs = Date.now();
        const d = new Date(syncedNowMs);
        const activePool = this.irctcSamples.length
            ? this.irctcSamples
            : this.ntpSamples.length
                ? this.ntpSamples
                : this.testSamples;
        const avgRttMs = activePool.length
            ? Math.round(activePool.reduce((acc, s) => acc + s.rtt, 0) / activePool.length)
            : 0;

        return {
            offsetMs: this.offsetMs,
            synced: this.isSynced(),
            irctcSynced: this.isIrctcSynced(),
            sampleCount: this.totalSampleCount(),
            irctcSampleCount: this.irctcSamples.length,
            ntpSampleCount: this.ntpSamples.length,
            source: this.syncSource,
            irctcServerTimeMs: syncedNowMs,
            irctcTime: d.toISOString().replace('T', ' ').slice(0, 23),
            irctcTimeIst: formatIstTime(syncedNowMs),
            localTime: new Date(localNowMs).toISOString().replace('T', ' ').slice(0, 23),
            localTimeIst: formatIstTime(localNowMs),
            avgRttMs,
        };
    }

    /**
     * Ingest a server timestamp sample and recalculate smoothed offset.
     * Supports optional rawServerSecMs (for 1s-quantized HTTP Date headers) to tighten bounds.
     */
    public recordSample(serverTimeMs: number, rttMs: number, source: string, rawServerSecMs?: number): void {
        const clientRecvTime = Date.now();
        const adjustedClientTime = clientRecvTime - (rttMs / 2);
        const sampleOffset = Math.round(serverTimeMs - adjustedClientTime);

        // Sanity Check: Real machines rarely drift more than 30s unless clock is misset.
        // Anything beyond 30s is likely a cached CDN response or stale asset header.
        if (Math.abs(sampleOffset) > MAX_CLOCK_DRIFT_MS) {
            logger.debug('CLOCK_SYNC', `Discarded invalid/stale server timestamp from ${source}: offset ${sampleOffset}ms exceeds ${MAX_CLOCK_DRIFT_MS}ms threshold`);
            return;
        }

        const sample: ClockSample = {
            offset: sampleOffset,
            rtt: rttMs,
            timestamp: clientRecvTime,
            source,
            rawServerSecMs,
            adjustedClientMs: adjustedClientTime,
        };

        if (isIrctcSource(source)) {
            this.lastIrctcSampleTime = clientRecvTime;
            this.irctcSamples.push(sample);
            if (this.irctcSamples.length > this.maxSamples) {
                this.irctcSamples.shift();
            }
        } else if (isNtpOrFallbackSource(source)) {
            if (source === 'NTP') {
                this.ntpSamples = this.ntpSamples.filter(s => s.source === 'NTP');
            } else if (this.ntpSamples.some(s => s.source === 'NTP')) {
                // Keep higher-precision NTP over coarse HTTP HEAD fallback
                return;
            }
            this.ntpSamples.push(sample);
            if (this.ntpSamples.length > this.maxSamples) {
                this.ntpSamples.shift();
            }
        } else {
            this.testSamples.push(sample);
            if (this.testSamples.length > this.maxSamples) {
                this.testSamples.shift();
            }
        }

        this.computeSmoothedOffset();
    }

    private trimmedMedian(samples: ClockSample[]): number {
        const sorted = [...samples].map(s => s.offset).sort((a, b) => a - b);
        const n = sorted.length;
        if (n === 0) return 0;
        if (n <= 2) return sorted[0];

        const trim = Math.floor(n * 0.2);
        const trimmed = sorted.slice(trim, n - trim);
        const sum = trimmed.reduce((acc, v) => acc + v, 0);
        return Math.round(sum / trimmed.length);
    }

    /**
     * Narrow IRCTC HTTP Date quantization interval across multiple samples:
     * Each 1s HTTP Date header `S` implies true server time was in [S, S + 999].
     */
    private irctcDateBounds(samples: ClockSample[]): { minOffset: number; maxOffset: number; midpoint: number } | null {
        const bounded = samples.filter(
            s => typeof s.rawServerSecMs === 'number' && typeof s.adjustedClientMs === 'number'
        );
        if (!bounded.length) return null;

        let minOffset = -Infinity;
        let maxOffset = Infinity;
        for (const s of bounded) {
            const lo = s.rawServerSecMs! - s.adjustedClientMs!;
            const hi = (s.rawServerSecMs! + 999) - s.adjustedClientMs!;
            if (lo > minOffset) minOffset = lo;
            if (hi < maxOffset) maxOffset = hi;
        }

        if (minOffset <= maxOffset) {
            return {
                minOffset: Math.round(minOffset),
                maxOffset: Math.round(maxOffset),
                midpoint: Math.round((minOffset + maxOffset) / 2),
            };
        }
        return null;
    }

    private computeSmoothedOffset(): void {
        if (!this.totalSampleCount()) return;

        let chosenOffset = 0;
        let chosenSource = 'Local (Unsynced)';

        if (this.irctcSamples.length > 0 && this.ntpSamples.length > 0) {
            const ntpOffset = this.trimmedMedian(this.ntpSamples);
            const irctcMedian = this.trimmedMedian(this.irctcSamples);
            const bounds = this.irctcDateBounds(this.irctcSamples);
            const hasPreciseNtp = this.ntpSamples.some(s => s.source === 'NTP');

            if (hasPreciseNtp && bounds && ntpOffset >= bounds.minOffset - 60 && ntpOffset <= bounds.maxOffset + 60) {
                // IRCTC server clock is verified to match atomic NTP within quantization bounds:
                // keep sub-20ms NTP precision without 1s HTTP Date jitter.
                chosenOffset = ntpOffset;
                chosenSource = 'IRCTC + NTP';
            } else if (hasPreciseNtp && Math.abs(irctcMedian - ntpOffset) <= 650 && !bounds) {
                chosenOffset = ntpOffset;
                chosenSource = 'IRCTC + NTP';
            } else {
                // IRCTC server clock itself differs from NTP (or only coarse fallback exists): follow IRCTC!
                chosenOffset = bounds ? bounds.midpoint : irctcMedian;
                chosenSource = 'IRCTC Server';
            }
        } else if (this.irctcSamples.length > 0) {
            const bounds = this.irctcDateBounds(this.irctcSamples);
            chosenOffset = bounds ? bounds.midpoint : this.trimmedMedian(this.irctcSamples);
            chosenSource = 'IRCTC Server';
        } else if (this.ntpSamples.length > 0) {
            chosenOffset = this.trimmedMedian(this.ntpSamples);
            chosenSource = this.ntpSamples.some(s => s.source === 'NTP') ? 'NTP Atomic' : 'HTTP Fallback';
        } else {
            chosenOffset = this.trimmedMedian(this.testSamples);
            chosenSource = this.testSamples[this.testSamples.length - 1]?.source || 'Test';
        }

        const prevOffset = this.offsetMs;
        const prevSource = this.syncSource;
        const firstSync = !this.hasAnchor;

        this.offsetMs = chosenOffset;
        this.syncSource = chosenSource;
        this.anchorMonoMs = performance.now();
        this.anchorServerMs = Date.now() + this.offsetMs;
        this.hasAnchor = true;

        // Log on first sync, source upgrade, or significant (>150ms) shift (rate-limited to 30s)
        const now = Date.now();
        const shifted = Math.abs(prevOffset - chosenOffset) > 150 || prevSource !== chosenSource;
        if (firstSync || (shifted && now - this.lastLogTime > 30000)) {
            this.lastLogTime = now;
            logger.info(
                'CLOCK_SYNC',
                `⏰ Server Time Sync [${this.syncSource}]: offset ${this.offsetMs > 0 ? '+' : ''}${this.offsetMs}ms ` +
                `(IRCTC IST: ${formatIstTime(this.nowMs())}, Local IST: ${formatIstTime(now)})`
            );
        }
    }

    /**
     * Attach request/response listeners to an active Playwright page.
     * Inspects live dynamic IRCTC API responses — ignores cached static assets & Akamai beacons.
     */
    public attachToPage(page: Page): void {
        if (this.attachedPages.has(page)) return;
        this.attachedPages.add(page);

        page.on('request', (req) => {
            this.requestTimers.set(req, Date.now());
        });

        page.on('response', async (res) => {
            try {
                const url = res.url();
                if (!url.includes('irctc.co.in')) return;

                // Prioritize live dynamic IRCTC API endpoints; avoid CDN-cached static assets & Akamai telemetry
                const isDynamicApi =
                    url.includes('/mapps1/') ||
                    url.includes('/authprovider/') ||
                    url.includes('/eticketing/webservices/');
                if (!isDynamicApi) {
                    return;
                }

                // Collect up to 5 initial IRCTC samples quickly (every 2s), then throttle to 15s
                const minInterval = this.irctcSamples.length < 5 ? 2000 : 15000;
                if (this.irctcSamples.length > 0 && Date.now() - this.lastIrctcSampleTime < minInterval) {
                    return;
                }

                const req = res.request();
                const startTime = this.requestTimers.get(req) || (Date.now() - 50);
                const rtt = Math.max(5, Date.now() - startTime);

                const headers = res.headers();
                const dateHeader = headers['date'];
                if (dateHeader) {
                    const parsedServerSecMs = new Date(dateHeader).getTime();
                    if (!isNaN(parsedServerSecMs)) {
                        this.recordSample(parsedServerSecMs + 500, rtt, 'Dynamic API Date', parsedServerSecMs);
                    }
                }
            } catch {
                // Ignore transient page response errors
            }
        });
    }

    /**
     * Query an SNTP server over UDP (millisecond resolution, avoids HTTP 1s Date quantization & Akamai HEAD timeouts).
     */
    private queryNtpServer(host: string, timeoutMs = 1500): Promise<{ offset: number; rtt: number } | null> {
        return new Promise((resolve) => {
            let settled = false;
            const sock = dgram.createSocket('udp4');
            const finish = (val: { offset: number; rtt: number } | null) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                try { sock.close(); } catch {}
                resolve(val);
            };

            const timer = setTimeout(() => finish(null), timeoutMs);
            const packet = Buffer.alloc(48);
            packet[0] = 0x1b; // LI=0, Version=3, Mode=3 (Client)

            let t1 = 0;
            sock.on('error', () => finish(null));
            sock.on('message', (msg) => {
                const t4 = Date.now();
                if (msg.length < 48) return finish(null);
                const toMs = (offsetByte: number) => {
                    const secs = msg.readUInt32BE(offsetByte) - NTP_EPOCH_OFFSET_SEC;
                    const frac = msg.readUInt32BE(offsetByte + 4);
                    return secs * 1000 + Math.round((frac / 0x100000000) * 1000);
                };
                const t2 = toMs(32); // Receive timestamp on server
                const t3 = toMs(40); // Transmit timestamp on server
                const rtt = Math.max(1, (t4 - t1) - Math.max(0, t3 - t2));
                const offset = Math.round(((t2 - t1) + (t3 - t4)) / 2);
                finish({ offset, rtt });
            });

            t1 = Date.now();
            sock.send(packet, 0, packet.length, 123, host, (err) => {
                if (err) finish(null);
            });
        });
    }

    /**
     * Explicitly calibrate clock: queries SNTP servers in parallel for fast startup (<1.5s),
     * falling back to lightweight HTTPS Date probe if UDP/123 is blocked.
     */
    public async syncOnce(url: string = 'https://www.google.com/generate_204'): Promise<number> {
        if (this.syncInFlight) {
            return this.syncInFlight;
        }

        this.syncInFlight = (async () => {
            const hosts = ['time.google.com', 'time.cloudflare.com', 'pool.ntp.org'];
            const results = await Promise.all(hosts.map(h => this.queryNtpServer(h, 1500)));
            let gotNtp = false;
            for (const res of results) {
                if (res && Math.abs(res.offset) <= MAX_CLOCK_DRIFT_MS) {
                    const now = Date.now();
                    this.recordSample(now + res.offset - Math.round(res.rtt / 2), res.rtt, 'NTP');
                    gotNtp = true;
                }
            }
            if (gotNtp) {
                return this.offsetMs;
            }

            try {
                const sendTime = Date.now();
                const resp = await got.head(url, {
                    timeout: { request: 2500 },
                    headers: {
                        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
                    },
                });

                const rtt = Math.max(5, Date.now() - sendTime);
                const dateStr = resp.headers['date'];
                if (dateStr) {
                    const parsedSecMs = new Date(dateStr).getTime();
                    if (!isNaN(parsedSecMs)) {
                        this.recordSample(parsedSecMs + 500, rtt, 'HTTP HEAD', parsedSecMs);
                        return this.offsetMs;
                    }
                }
            } catch (err: any) {
                logger.debug('CLOCK_SYNC', `Passive clock calibration fallback used: ${err.message}`);
            }
            return this.offsetMs;
        })().finally(() => {
            this.syncInFlight = null;
        });

        return this.syncInFlight;
    }
}

export const clockSync = new ClockSyncEngine();
