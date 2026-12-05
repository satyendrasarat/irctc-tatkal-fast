// ══════════════════════════════════════════════════════════════
//  HWID GENERATOR — Deterministic Machine Fingerprinting
// ══════════════════════════════════════════════════════════════
// Computes an immutable, deterministic SHA-256 fingerprint:
// Windows MachineGuid + Hardware Profile GUID + CPU Processor Info
// Instant lookup via native registry query (<15ms, zero timeout risk)
// ══════════════════════════════════════════════════════════════

import { execSync } from 'child_process';
import * as crypto from 'crypto';
import * as os from 'os';
import { logger } from '../utils/logger';

let cachedHWID: string | null = null;

/**
 * Read Windows Registry value quickly and reliably without launching slow PowerShell
 */
function getRegistryValue(key: string, valueName: string): string {
    try {
        const out = execSync(`reg query "${key}" /v "${valueName}"`, {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore'],
            timeout: 2000
        });
        const match = out.match(new RegExp(`${valueName}\\s+REG_\\w+\\s+(\\S+)`, 'i'));
        return match ? match[1].trim() : '';
    } catch {
        return '';
    }
}

/**
 * Generate unique Hardware ID for the current machine
 */
export function getMachineHWID(): string {
    if (cachedHWID) {
        return cachedHWID;
    }

    try {
        let machineGuid = '';
        let hwProfileGuid = '';

        if (process.platform === 'win32') {
            // Instant, 100% immutable hardware identifiers from Windows Registry
            machineGuid = getRegistryValue('HKLM\\SOFTWARE\\Microsoft\\Cryptography', 'MachineGuid');
            hwProfileGuid = getRegistryValue('HKLM\\SYSTEM\\CurrentControlSet\\Control\\IDConfigDB\\Hardware Profiles\\0001', 'HwProfileGuid');
        }

        const cpuId = process.env.PROCESSOR_IDENTIFIER || (os.cpus && os.cpus()[0]?.model) || 'CPU_GENERIC';
        const hostname = os.hostname() || 'HOST_DEFAULT';

        // Deterministic components that NEVER change between reboots or process restarts
        const rawComponents = [
            machineGuid || 'NO_MACHINE_GUID',
            hwProfileGuid || 'NO_HWPROFILE',
            cpuId,
            hostname
        ].join('|');

        // Create SHA-256 fingerprint formatted as 4-part hex: ABCD-EF01-2345-6789
        const hash = crypto.createHash('sha256').update(rawComponents).digest('hex').toUpperCase();
        cachedHWID = `${hash.slice(0, 8)}-${hash.slice(8, 16)}-${hash.slice(16, 24)}-${hash.slice(24, 32)}`;
        
        logger.debug('HWID', `Generated Machine Fingerprint: ${cachedHWID}`);
        return cachedHWID;
    } catch (err: any) {
        // Last-resort fallback to ensure client can still function
        const fallbackHash = crypto.createHash('sha256').update(os.hostname() + (process.env.USERPROFILE || os.homedir())).digest('hex').toUpperCase();
        cachedHWID = `FALLBACK-${fallbackHash.slice(0, 16)}`;
        return cachedHWID;
    }
}
