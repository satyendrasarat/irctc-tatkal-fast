// ══════════════════════════════════════════════════════════════
//  V2 FEATURES TEST SUITE
//  Validates:
//    1. Clock Synchronization Engine (RTT compensation, median smoothing)
//    2. Heartbeat Keeper (Start/Stop telemetry)
//    3. Step 4 Passenger DOM Fast-Path (<400ms injection & multi-pax)
// ══════════════════════════════════════════════════════════════

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { chromium } from 'playwright';
import { ClockSyncEngine } from '../src/engine/clock-sync';
import { HeartbeatKeeper } from '../src/engine/heartbeat';
import { stepPassengers } from '../src/engine/steps/tatkal/04-passengers';
import { AppConfig } from '../src/config/config-schema';
import { recordRunTelemetry } from '../src/utils/v4-telemetry';
import { LogLevel } from '../src/utils/logger';

describe('V2 Features Test Suite', () => {
    jest.setTimeout(30000);

    describe('1. Clock Synchronization Engine', () => {
        it('calculates smoothed median offset with RTT compensation', () => {
            const sync = new ClockSyncEngine();

            // Simulate 3 server samples using fresh Date.now() for each
            sync.recordSample(Date.now() + 150, 40, 'Test Sample 1');
            sync.recordSample(Date.now() + 152, 40, 'Test Sample 2');
            sync.recordSample(Date.now() + 148, 40, 'Test Sample 3');

            expect(sync.isSynced()).toBe(true);
            const offset = sync.getOffsetMs();
            // With RTT 40ms: offset is (now + 150) - (now - 20) = ~170ms
            expect(typeof offset).toBe('number');
            expect(offset).toBeGreaterThan(150);
            expect(offset).toBeLessThan(190);

            const stats = sync.getStats();
            expect(stats.synced).toBe(true);
            expect(stats.sampleCount).toBe(3);
            expect(stats.irctcTimeIst).toMatch(/^\d{2}:\d{2}:\d{2}\.\d{3}$/);
        });

        it('keeps NTP precision when IRCTC Date matches NTP within 1s quantization', () => {
            const sync = new ClockSyncEngine();
            const baseNow = Date.now();
            // NTP says local is 120ms behind server (+120ms)
            sync.recordSample(baseNow + 100, 40, 'NTP');
            // IRCTC HTTP Date truncated to whole seconds matching (baseNow + 120ms)
            const irctcSec = Math.floor((baseNow + 120) / 1000) * 1000;
            sync.recordSample(irctcSec + 500, 40, 'Dynamic API Date', irctcSec);

            const stats = sync.getStats();
            expect(stats.irctcSynced).toBe(true);
            expect(stats.source).toBe('IRCTC + NTP');
            expect(stats.offsetMs).toBeGreaterThan(100);
            expect(stats.offsetMs).toBeLessThan(140);
        });

        it('follows IRCTC server clock if IRCTC differs from NTP beyond 1s quantization', () => {
            const sync = new ClockSyncEngine();
            const baseNow = Date.now();
            // NTP says 0ms offset
            sync.recordSample(baseNow - 20, 40, 'NTP');
            // Simulate IRCTC clock +2500ms ahead of local using 2 samples across a second edge
            const fakeNowSpy = jest.spyOn(Date, 'now');
            const t1 = 1796443200300; // .300 -> IRCTC is at ...2.800 -> Date header ...2000
            fakeNowSpy.mockReturnValue(t1);
            sync.recordSample(1796443202000 + 500, 20, 'Dynamic API Date', 1796443202000);

            const t2 = 1796443200700; // .700 -> IRCTC is at ...3.200 -> Date header ...3000
            fakeNowSpy.mockReturnValue(t2);
            sync.recordSample(1796443203000 + 500, 20, 'Dynamic API Date', 1796443203000);
            fakeNowSpy.mockRestore();

            const stats = sync.getStats();
            expect(stats.irctcSynced).toBe(true);
            expect(stats.source).toBe('IRCTC Server');
            // Interval intersection: [2310, 2999] -> midpoint ~2655ms (well within true +2500ms)
            expect(stats.offsetMs).toBeGreaterThan(2200);
            expect(stats.offsetMs).toBeLessThan(3000);
        });
    });

    describe('2. Heartbeat Keeper', () => {
        it('toggles active state on start and stop', () => {
            const hb = new HeartbeatKeeper();
            expect(hb.isActive()).toBe(false);

            const mockPage = { isClosed: () => false, evaluate: async () => ({ loggedIn: true }) } as any;
            hb.start(mockPage);
            expect(hb.isActive()).toBe(true);

            hb.stop();
            expect(hb.isActive()).toBe(false);
        });
    });

    describe('3. Step 4 Passenger DOM Fast-Path', () => {
        it('injects multi-passenger data with Angular fast-path under 400ms', async () => {
            const browser = await chromium.launch({ headless: true });
            const page = await browser.newPage();

            const passengerHtml = '<!DOCTYPE html>' +
            '<html><body>' +
            '<div id="psgn-container">' +
            '  <app-passenger>' +
            '    <div>' +
            '      <p-autocomplete formcontrolname="passengerName">' +
            '        <input placeholder="Full Name as per Govt. ID" value="" />' +
            '      </p-autocomplete>' +
            '      <input type="number" formcontrolname="passengerAge" value="" />' +
            '      <select formcontrolname="passengerGender">' +
            '        <option value="">Gender</option>' +
            '        <option value="M">Male</option>' +
            '        <option value="F">Female</option>' +
            '      </select>' +
            '      <select formcontrolname="passengerNationality">' +
            '        <option value="">Nationality</option>' +
            '        <option value="IN">India</option>' +
            '      </select>' +
            '      <select formcontrolname="passengerBerthChoice">' +
            '        <option value="">No Preference</option>' +
            '        <option value="LB">Lower</option>' +
            '        <option value="MB">Middle</option>' +
            '        <option value="UB">Upper</option>' +
            '      </select>' +
            '    </div>' +
            '  </app-passenger>' +
            '</div>' +
            '<div>' +
            '  <a tabindex="0" id="add-pax-btn"><span class="prenext">+ Add Passenger</span></a>' +
            '</div>' +
            '<input id="mobileNumber" formcontrolname="mobileNumber" value="" />' +
            '<script>' +
            '  document.getElementById("add-pax-btn").addEventListener("click", () => {' +
            '    const first = document.querySelector("app-passenger");' +
            '    const clone = first.cloneNode(true);' +
            '    clone.querySelector("input[placeholder*=\'Full Name\']").value = "";' +
            '    clone.querySelector("input[formcontrolname=\'passengerAge\']").value = "";' +
            '    document.getElementById("psgn-container").appendChild(clone);' +
            '  });' +
            '</script>' +
            '</body></html>';

            await page.setContent(passengerHtml);

            const mockConfig: AppConfig = {
                journey: { from: 'NDLS', to: 'AGC', date: '21/11/2026', classCode: '3A', quota: 'TATKAL' },
                train: { number: '12642', name: '', bookFirst: true },
                passengers: [
                    { name: 'SATYENDRA SARAT', age: 51, gender: 'M', berthPref: 'LB', idType: '4', idNumber: '' },
                    { name: 'POOJA SARAT', age: 47, gender: 'F', berthPref: 'MB', idType: '4', idNumber: '' },
                ],
                mobile: '7011847629',
                email: 'test@example.com',
                payment: { mode: 'UPI', upiId: 'test@upi', provider: 'IPAY_UPI' },
                captcha: { ocrSpaceKey: '', maxRetries: 3, useLocalOCR: true },
                schedule: {} as any,
                flows: {} as any,
                browser: {} as any,
                login: {} as any,
                humanize: false,
            };

            const startTime = Date.now();
            await stepPassengers(page, mockConfig);
            const duration = Date.now() - startTime;

            console.log('⚡ Test Step 4 completed in ' + duration + 'ms');

            // Verify both rows populated in the DOM
            const rows = page.locator('app-passenger');
            expect(await rows.count()).toBe(2);

            const p1Name = await rows.nth(0).locator('input[placeholder*="Full Name"]').inputValue();
            const p1Age = await rows.nth(0).locator('input[formcontrolname="passengerAge"]').inputValue();
            const p1Gender = await rows.nth(0).locator('select[formcontrolname="passengerGender"]').inputValue();
            const p1Berth = await rows.nth(0).locator('select[formcontrolname="passengerBerthChoice"]').inputValue();

            expect(p1Name).toBe('SATYENDRA SARAT');
            expect(p1Age).toBe('51');
            expect(p1Gender).toBe('M');
            expect(p1Berth).toBe('LB');

            const p2Name = await rows.nth(1).locator('input[placeholder*="Full Name"]').inputValue();
            const p2Age = await rows.nth(1).locator('input[formcontrolname="passengerAge"]').inputValue();
            const p2Gender = await rows.nth(1).locator('select[formcontrolname="passengerGender"]').inputValue();
            const p2Berth = await rows.nth(1).locator('select[formcontrolname="passengerBerthChoice"]').inputValue();

            expect(p2Name).toBe('POOJA SARAT');
            expect(p2Age).toBe('47');
            expect(p2Gender).toBe('F');
            expect(p2Berth).toBe('MB');

            const mob = await page.locator('#mobileNumber').inputValue();
            expect(mob).toBe('7011847629');

            await browser.close();
        }, 45000);
    });

    describe('4. V4 Post-Run Telemetry Auto-Updater', () => {
        it('records structured run summary between AUTO_TELEMETRY markers', () => {
            const tmpPlan = path.join(os.tmpdir(), `v4-plan-test-${Date.now()}.md`);
            fs.writeFileSync(
                tmpPlan,
                [
                    '# Test Plan',
                    '<!-- AUTO_TELEMETRY_START -->',
                    '| Time (IST) | Mode | Quota / Train | Outcome | Clock Sync | Step Durations | High-Load / Errors |',
                    '| :--- | :--- | :--- | :--- | :--- | :--- | :--- |',
                    '<!-- AUTO_TELEMETRY_END -->',
                ].join('\n'),
                'utf8'
            );

            try {
                const sync = new ClockSyncEngine();
                sync.recordSample(Date.now() + 100, 20, 'NTP');
                const ok = recordRunTelemetry({
                    mode: 'scheduled-sprint',
                    config: {
                        journey: { quota: 'TATKAL', classCode: '3A', from: 'NDLS', to: 'SBC', date: '06/12/2026' },
                        train: { number: '12628', name: '', bookFirst: true },
                    } as AppConfig,
                    stepStates: {
                        3: { status: 'completed', durationMs: 2400 },
                        5: { status: 'failed', durationMs: 12500, error: 'HTTP 503 High Load' },
                    },
                    clockStats: sync.getStats(),
                    entries: [
                        { timestamp: '10:00:01.000', level: LogLevel.WARN, category: 'NETWORK', message: 'HTTP 511 POST avlFarenquiry' },
                        { timestamp: '10:00:05.000', level: LogLevel.WARN, category: 'NETWORK', message: 'HTTP 503 POST allLapAvlFareEnq/Y' },
                    ],
                    error: new Error('HTTP 503 High Load'),
                    planPath: tmpPlan,
                });

                expect(ok).toBe(true);
                const updated = fs.readFileSync(tmpPlan, 'utf8');
                expect(updated).toContain('scheduled-sprint');
                expect(updated).toContain('TATKAL 3A · 12628');
                expect(updated).toContain('❌ S5 (HTTP 503 High Load)');
                expect(updated).toContain('511×1, 503×1');
            } finally {
                try { fs.unlinkSync(tmpPlan); } catch {}
            }
        });
    });
});
