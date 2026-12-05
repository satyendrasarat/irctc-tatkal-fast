// ══════════════════════════════════════════════════════════════
//  CONFIG LOADER — Read / merge / persist config.json at runtime
// ══════════════════════════════════════════════════════════════

import * as fs from 'fs';
import * as path from 'path';
import { AppConfig } from './config-schema';
import { DEFAULT_CONFIG } from './default-config';
import { logger } from '../utils/logger';

/**
 * Determine the writable config.json path across development, CLI, and packaged Electron app.
 */
function resolveConfigPath(): string {
    // 1. Check local working directory config.json (development / CLI)
    const cwdConfig = path.join(process.cwd(), 'config.json');
    if (fs.existsSync(cwdConfig)) {
        return cwdConfig;
    }

    // 2. Check packaged Electron resourcesPath
    const resourcesPath = (process as any).resourcesPath;
    if (resourcesPath && typeof resourcesPath === 'string') {
        const resourceConfig = path.join(resourcesPath, 'config.json');
        if (fs.existsSync(resourceConfig)) {
            return resourceConfig;
        }
    }

    // 3. In packaged desktop app, use writable user data directory (no admin rights required)
    try {
        const electron = require('electron');
        const app = electron.app || electron.remote?.app;
        if (app && typeof app.getPath === 'function') {
            return path.join(app.getPath('userData'), 'config.json');
        }
    } catch {}

    // 4. Default fallback
    return cwdConfig;
}

/** Project-root or runtime config.json. */
export const CONFIG_PATH = resolveConfigPath();

/**
 * Deep-merge user config over defaults so partially specified nested objects
 * (e.g. `train` without `bookFirst`) keep their default values.
 */
export function deepMerge<T>(base: T, override: any): T {
    if (override === undefined || override === null) return base;
    if (Array.isArray(base) || Array.isArray(override)) return override as T;
    if (typeof base === 'object' && base !== null && typeof override === 'object') {
        const out: any = { ...base };
        for (const key of Object.keys(override)) {
            out[key] = deepMerge((base as any)[key], override[key]);
        }
        return out as T;
    }
    return override as T;
}

/**
 * Read config.json as-is. Returns {} when the file is missing/empty/invalid,
 * which callers treat as "keep current values".
 */
export function readConfigFile(): Partial<AppConfig> {
    try {
        if (!fs.existsSync(CONFIG_PATH)) return {};

        const raw = fs.readFileSync(CONFIG_PATH, 'utf-8').replace(/^\uFEFF/, '');
        if (!raw.trim()) return {};

        return JSON.parse(raw) as Partial<AppConfig>;
    } catch (err) {
        logger.warn('CONFIG', `Failed to read ${CONFIG_PATH} — using defaults`, err);
        return {};
    }
}

/** Full AppConfig = defaults merged with whatever is currently on disk. */
export function loadConfigFromDisk(): AppConfig {
    return deepMerge(DEFAULT_CONFIG, readConfigFile());
}

/** Persist a full config back to config.json. */
export function saveConfigToDisk(config: AppConfig): boolean {
    try {
        fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2), 'utf-8');
        logger.info('CONFIG', `Config saved to ${CONFIG_PATH}`);
        return true;
    } catch (err) {
        logger.error('CONFIG', 'Failed to save config', err);
        return false;
    }
}
