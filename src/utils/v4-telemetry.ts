// ══════════════════════════════════════════════════════════════
//  V4 POST-RUN TELEMETRY — Auto-updates V4_PLAN.md after each run
//  Runs strictly AFTER pipeline completion/failure (0ms sprint overhead)
// ══════════════════════════════════════════════════════════════

import * as fs from 'fs';
import * as path from 'path';
import { AppConfig } from '../config/config-schema';
import { ClockStats, formatIstTime } from '../engine/clock-sync';
import { LogEntry, LogLevel, logger } from './logger';

export interface TelemetryStepState {
    status: 'idle' | 'running' | 'completed' | 'failed';
    startedAt?: number;
    completedAt?: number;
    durationMs?: number;
    error?: string;
}

export interface RunTelemetryInput {
    mode: 'scheduled-sprint' | 'run-all';
    config: AppConfig;
    stepStates: Record<number, TelemetryStepState>;
    clockStats: ClockStats;
    entries: LogEntry[];
    error?: unknown;
    planPath?: string;
}

const START_MARKER = '<!-- AUTO_TELEMETRY_START -->';
const END_MARKER = '<!-- AUTO_TELEMETRY_END -->';
const MAX_TELEMETRY_ROWS = 25;

function cleanCell(text: string): string {
    return String(text || '')
        .replace(/\|/g, '/')
        .replace(/[\r\n]+/g, ' ')
        .trim();
}

export function summarizeRunTelemetry(input: RunTelemetryInput): string {
    const nowMs = Date.now();
    const d = new Date(nowMs + 5.5 * 60 * 60 * 1000);
    const yyyy = d.getUTCFullYear();
    const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(d.getUTCDate()).padStart(2, '0');
    const timeIst = `${yyyy}-${mm}-${dd} ${formatIstTime(nowMs).slice(0, 8)}`;

    const quota = input.config?.journey?.quota || 'UNKNOWN';
    const cls = input.config?.journey?.classCode || '--';
    const train = input.config?.train?.number || (input.config?.train?.bookFirst ? 'FIRST' : '--');

    const stepParts: string[] = [];
    let failedStep: number | null = null;
    let failedReason = '';
    for (let i = 0; i <= 8; i++) {
        const st = input.stepStates[i];
        if (!st || st.status === 'idle') continue;
        if (st.status === 'completed') {
            const sec = st.durationMs !== undefined ? `${(st.durationMs / 1000).toFixed(1)}s` : 'ok';
            stepParts.push(`S${i}:${sec}`);
        } else if (st.status === 'failed') {
            failedStep = i;
            failedReason = st.error || '';
            const sec = st.durationMs !== undefined ? `${(st.durationMs / 1000).toFixed(1)}s` : 'err';
            stepParts.push(`S${i}:ERR(${sec})`);
        }
    }

    if (!failedReason && input.error) {
        failedReason = input.error instanceof Error ? input.error.message : String(input.error);
    }

    let c511 = 0;
    let c503 = 0;
    let c50074 = 0;
    let c401 = 0;
    let c510 = 0;
    let cSlow = 0;

    for (const e of input.entries) {
        const txt = `${e.message || ''} ${typeof e.data === 'string' ? e.data : ''}`;
        if (/HTTP 511|\(HTTP 511\)/i.test(txt)) c511++;
        if (/HTTP 503/i.test(txt)) c503++;
        if (/50074|High Load/i.test(txt)) c50074++;
        if (/HTTP 401/i.test(txt)) c401++;
        if (/HTTP 510/i.test(txt)) c510++;
        if (e.level === LogLevel.WARN && /Slow API/i.test(txt)) cSlow++;
    }

    const issueTags: string[] = [];
    if (c511) issueTags.push(`511×${c511}`);
    if (c503) issueTags.push(`503×${c503}`);
    if (c50074) issueTags.push(`50074/HL×${c50074}`);
    if (c401) issueTags.push(`401×${c401}`);
    if (c510) issueTags.push(`510×${c510}`);
    if (cSlow) issueTags.push(`Slow×${cSlow}`);
    const issueSummary = issueTags.length ? issueTags.join(', ') : 'Clean';

    const outcome = failedStep !== null || input.error
        ? `❌ S${failedStep ?? '?'} (${cleanCell(failedReason).slice(0, 60)})`
        : '✅ Completed';

    const cs = input.clockStats;
    const clockSummary = cs?.synced
        ? `${cs.offsetMs >= 0 ? '+' : ''}${cs.offsetMs}ms (${cs.source})`
        : 'Unsynced';

    return `| ${cleanCell(timeIst)} | ${cleanCell(input.mode)} | ${cleanCell(`${quota} ${cls} · ${train}`)} | ${outcome} | ${cleanCell(clockSummary)} | ${cleanCell(stepParts.join(' · ') || '--')} | ${cleanCell(issueSummary)} |`;
}

/**
 * Append a post-run summary row into V4_PLAN.md between AUTO_TELEMETRY markers.
 * Only writes if V4_PLAN.md already exists in cwd (never creates stray files in packaged builds).
 */
export function recordRunTelemetry(input: RunTelemetryInput): boolean {
    try {
        const target = input.planPath || path.join(process.cwd(), 'V4_PLAN.md');
        if (!fs.existsSync(target)) return false;

        const content = fs.readFileSync(target, 'utf8');
        const startIdx = content.indexOf(START_MARKER);
        const endIdx = content.indexOf(END_MARKER);
        if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) return false;

        const row = summarizeRunTelemetry(input);
        const between = content.slice(startIdx + START_MARKER.length, endIdx);
        const lines = between
            .split(/\r?\n/)
            .map(l => l.trimEnd())
            .filter(l => l.trim().length > 0);

        const headerLines = lines.slice(0, 2);
        const existingRows = lines.slice(2);
        // Prepend newest run at the top so latest telemetry is immediately visible
        const updatedRows = [row, ...existingRows].slice(0, MAX_TELEMETRY_ROWS);
        const newBlock = [
            START_MARKER,
            ...headerLines,
            ...updatedRows,
            END_MARKER,
        ].join('\n');

        const updatedContent =
            content.slice(0, startIdx) +
            newBlock +
            content.slice(endIdx + END_MARKER.length);

        fs.writeFileSync(target, updatedContent, 'utf8');
        logger.debug('TELEMETRY', `Updated V4_PLAN.md automated telemetry (${input.mode})`);
        return true;
    } catch {
        return false;
    }
}
