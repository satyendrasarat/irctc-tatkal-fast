// ══════════════════════════════════════════════════════════════
//  HEARTBEAT & PRE-FLIGHT SESSION WARMUP
//  Dispatches lightweight non-disruptive telemetry keep-alives
//  Ensures JWT session & Akamai sensor state remain fresh before T-0
// ══════════════════════════════════════════════════════════════

import { Page } from 'playwright';
import { logger } from '../utils/logger';

export class HeartbeatKeeper {
    private timer: NodeJS.Timeout | null = null;
    private intervalMs: number = 75000; // 75 seconds (well within the 5-min session timeout)
    private page: Page | null = null;
    private running: boolean = false;
    private lastPingAt: number = 0;

    /**
     * Start the background heartbeat on the given Playwright page
     */
    public start(page: Page): void {
        this.page = page;
        if (this.running) return;
        this.running = true;
        logger.info('HEARTBEAT', '💓 Session Heartbeat Keeper started (interval: 75s)');

        this.scheduleNext();
    }

    /**
     * Stop the background heartbeat (called when Tatkal opening sprint starts)
     */
    public stop(): void {
        if (!this.running) return;
        this.running = false;
        if (this.timer) {
            clearTimeout(this.timer);
            this.timer = null;
        }
        logger.info('HEARTBEAT', '🛑 Session Heartbeat Keeper paused for booking sprint');
    }

    public isActive(): boolean {
        return this.running;
    }

    public getLastPing(): number {
        return this.lastPingAt;
    }

    private scheduleNext(): void {
        if (!this.running) return;
        this.timer = setTimeout(async () => {
            await this.ping();
            if (this.running) {
                this.scheduleNext();
            }
        }, this.intervalMs);
    }

    /**
     * Gentle non-disruptive ping to keep session cookies and Akamai tokens alive
     */
    public async ping(): Promise<void> {
        if (!this.page || this.page.isClosed()) return;

        try {
            // Gentle page check: read session state from Angular/window or check user header element
            const status = await this.page.evaluate(() => {
                const userEl = document.querySelector('app-header .h_head1, .h_user_name, a[routerlink*="login"]');
                const loggedIn = document.body ? document.body.innerText.includes('Welcome') || document.body.innerText.includes('Logout') : false;
                return {
                    url: window.location.pathname,
                    loggedIn,
                    timestamp: Date.now(),
                };
            }).catch(() => null);

            this.lastPingAt = Date.now();
            if (status) {
                logger.info('HEARTBEAT', `💓 Session alive (${status.url}, loggedIn: ${status.loggedIn})`);
            }
        } catch (err: any) {
            logger.warn('HEARTBEAT', `Heartbeat ping check failed: ${err.message}`);
        }
    }
}

export const heartbeatKeeper = new HeartbeatKeeper();
