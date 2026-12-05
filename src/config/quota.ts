// ══════════════════════════════════════════════════════════════
//  QUOTA — Normalisation, dropdown label matching & IRCTC timings
// ══════════════════════════════════════════════════════════════

import { AppConfig, QuotaCode, QuotaFlow } from './config-schema';
import { DEFAULT_FLOWS } from './default-config';

/** Classes booked under AC Tatkal (10:00 AM). Everything else is Non-AC (11:00 AM). */
export const AC_CLASSES: readonly string[] = ['1A', '2A', '3A', 'CC', 'EC'];

/** How the quota is labelled on the IRCTC quota dropdown. */
export const QUOTA_LABELS: Record<QuotaCode, string> = {
    'GENERAL': 'GENERAL',
    'TATKAL': 'TATKAL',
    'PREMIUM TATKAL': 'PREMIUM TATKAL',
};

/** Multilingual & common IRCTC aliases for quota labels (English + Hindi). */
export const QUOTA_ALIASES: Record<QuotaCode, string[]> = {
    'GENERAL': ['GENERAL', 'सामान्य', 'GEN', 'GN', 'GENERAL QUOTA'],
    'TATKAL': ['TATKAL', 'तत्काल', 'TQ', 'TK', 'TATKAL QUOTA'],
    'PREMIUM TATKAL': ['PREMIUM TATKAL', 'प्रीमियम तत्काल', 'PT', 'PTQ', 'PREMIUM TATKAL QUOTA'],
};

/** Get all recognized label variants for a given quota. */
export function getQuotaAliases(quota: string | undefined | null): string[] {
    const code = normalizeQuota(quota);
    return QUOTA_ALIASES[code] || [code];
}

/**
 * Accepts the loose spellings people put in config.json
 * ('general', 'GN', 'tatkal quota', 'premium tatkal', …) and returns the code
 * used by IRCTC. Unknown values are passed through so the dropdown can still
 * try to match them.
 */
export function normalizeQuota(quota: string | undefined | null): QuotaCode {
    const q = String(quota ?? '').trim().toUpperCase().replace(/\s+/g, ' ');

    if (!q || q === 'GENERAL' || q === 'GENERAL QUOTA' || q === 'GEN' || q === 'GN' || q === 'सामान्य') {
        return 'GENERAL';
    }
    if (q === 'PREMIUM TATKAL' || q === 'PREMIUM TATKAL QUOTA' || q === 'PT' || q === 'PTQ' || q === 'प्रीमियम तत्काल') {
        return 'PREMIUM TATKAL';
    }
    if (q === 'TATKAL' || q === 'TATKAL QUOTA' || q === 'TQ' || q === 'TK' || q === 'तत्काल') {
        return 'TATKAL';
    }
    return q as QuotaCode;
}

/** Tatkal quotas need the Tatkal window; GENERAL does not. */
export function isTatkalQuota(quota: string | undefined | null): boolean {
    return normalizeQuota(quota) !== 'GENERAL';
}

export function isAcClass(classCode: string | undefined | null): boolean {
    return AC_CLASSES.includes(String(classCode ?? '').trim().toUpperCase());
}

/**
 * Does a dropdown label (e.g. "GENERAL", "TATKAL (TQ)", "तत्काल") represent `quota`?
 * Exact-first so "TATKAL" never matches "PREMIUM TATKAL".
 */
export function quotaMatchesLabel(label: string, quota: string | undefined | null): boolean {
    const norm = (v: string) => String(v ?? '').toUpperCase().replace(/\s+/g, ' ').trim();
    const l = norm(label);
    if (!l) return false;

    const qCode = normalizeQuota(quota);
    const aliases = QUOTA_ALIASES[qCode] || [qCode];
    for (const a of aliases) {
        const na = norm(a);
        if (l === na || l === `${na} QUOTA` || l.startsWith(`${na} (`)) {
            return true;
        }
    }
    return false;
}

export interface QuotaWindow {
    kind: 'GENERAL' | 'TATKAL-AC' | 'TATKAL-NONAC';
    label: string;
    hour: number;
    min: number;
    sec: number;
}

/** Opening time configuration that applies to the configured class + quota. */
export function quotaWindowOf(config: AppConfig): QuotaWindow {
    const quota = normalizeQuota(config.journey.quota);
    const s = config.schedule;

    if (quota === 'GENERAL') {
        return {
            kind: 'GENERAL',
            label: 'all classes',
            hour: s.generalOpenHour ?? 8,
            min: s.generalOpenMin ?? 0,
            sec: s.generalOpenSec ?? 0,
        };
    }

    if (isAcClass(config.journey.classCode)) {
        return {
            kind: 'TATKAL-AC',
            label: `TATKAL AC · ${config.journey.classCode}`,
            hour: s.tatkalOpenHour,
            min: s.tatkalOpenMin,
            sec: s.tatkalOpenSec,
        };
    }

    return {
        kind: 'TATKAL-NONAC',
        label: `TATKAL Non-AC · ${config.journey.classCode}`,
        hour: s.nonAcTatkalOpenHour ?? 11,
        min: s.nonAcTatkalOpenMin ?? 0,
        sec: s.nonAcTatkalOpenSec ?? 0,
    };
}

/** Today's opening time for the configured quota/class. */
export function quotaOpenTime(config: AppConfig, now: Date = new Date()): Date {
    const { hour, min, sec } = quotaWindowOf(config);
    const t = new Date(now);
    t.setHours(hour, min, sec, 0);
    return t;
}

/**
 * The moment the scheduler treats as T (offset 0).
 *
 * - Tatkal → today's Tatkal opening time.
 * - GENERAL in the future → 08:00 today.
 * - GENERAL already open → now + lead time, so the negative offsets
 *   (login -120s, form -60s, search -10s) still fit and the steps run
 *   immediately instead of being skipped.
 */
export function bookingWindowStart(config: AppConfig, now: Date = new Date()): Date {
    const open = quotaOpenTime(config, now);
    if (isTatkalQuota(config.journey.quota)) {
        // If today's Tatkal window already passed by more than 10 minutes,
        // target tomorrow's opening time so the countdown and schedule remain valid.
        if (open.getTime() <= now.getTime() - 10 * 60 * 1000) {
            const nextDay = new Date(open);
            nextDay.setDate(nextDay.getDate() + 1);
            return nextDay;
        }
        return open;
    }
    if (open.getTime() > now.getTime()) return open;

    const s = config.schedule;
    const lead = Math.max(0, -(s.loginAt || 0), -(s.fillFormAt || 0), -(s.searchAt || 0));
    return new Date(now.getTime() + (lead + 5) * 1000);
}

/** Which remembered flow applies, and its step plan. PREMIUM TATKAL → TATKAL. */
export function flowForQuota(config: AppConfig): { key: 'GENERAL' | 'TATKAL'; flow: QuotaFlow } {
    const key = isTatkalQuota(config.journey.quota) ? 'TATKAL' : 'GENERAL';
    return { key, flow: config.flows?.[key] ?? DEFAULT_FLOWS[key] };
}

/** Human-readable order, e.g. "0 → 1 → … → 7 → 6 → 8" for TATKAL. */
export function flowOrderLabel(flow: QuotaFlow, stepNumber: (key: string) => number): string {
    return flow.steps.map(key => stepNumber(key)).join(' → ');
}

/** One-line summary for logs: "TATKAL · TATKAL AC · 3A · opens 10:00". */
export function quotaSummary(config: AppConfig): string {
    const quota = normalizeQuota(config.journey.quota);
    const w = quotaWindowOf(config);
    const hh = String(w.hour).padStart(2, '0');
    const mm = String(w.min).padStart(2, '0');
    return `${quota} · ${w.label} · opens ${hh}:${mm}`;
}
