import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { getMachineHWID } from '../src/licensing/hwid';
import { LicenseClient } from '../src/licensing/license-client';

describe('V3 Licensing System Unit Tests', () => {
    test('HWID Generator should return a consistent 35-character uppercase hash', () => {
        const hwid1 = getMachineHWID();
        const hwid2 = getMachineHWID();

        expect(hwid1).toBeDefined();
        expect(hwid1.length).toBe(35); // 8-8-8-8 with 3 hyphens = 35 chars
        expect(hwid1).toBe(hwid2); // Caching check
        expect(/^[0-9A-F]{8}-[0-9A-F]{8}-[0-9A-F]{8}-[0-9A-F]{8}$/.test(hwid1)).toBe(true);
    });

    test('LicenseClient should return development status when no URL is configured', async () => {
        const client = new LicenseClient('', 'TATKAL-TEST-KEY');
        const res = await client.verify();

        expect(res.valid).toBe(true);
        expect(res.status).toBe('ACTIVE');
        expect(res.planType).toBe('LOCAL_DEV');
    });

    test('LicenseClient should reject verification when license key is empty', async () => {
        const client = new LicenseClient('https://script.google.com/test', '');
        const res = await client.verify();

        expect(res.valid).toBe(false);
        expect(res.code).toBe('NO_KEY');
    });
});
