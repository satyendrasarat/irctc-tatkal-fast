// ══════════════════════════════════════════════════════════════
//  LOGGER — Structured logging with timestamps
//  Writes every entry to the console AND appends it to booking.log,
//  so a failed run can be debugged after the fact.
// ══════════════════════════════════════════════════════════════

import * as fs from 'fs';
import * as path from 'path';

export enum LogLevel {
    DEBUG = 0,
    INFO = 1,
    WARN = 2,
    ERROR = 3,
    STEP = 4,
}

export interface LogEntry {
    timestamp: string;
    level: LogLevel;
    category: string;
    message: string;
    data?: any;
}

type LogListener = (entry: LogEntry) => void;

/** Append to booking.log, rotating once it passes this size. */
const MAX_LOG_BYTES = 10 * 1024 * 1024;

/** Keep the in-memory ring used by the dashboard bounded. */
const MAX_ENTRIES = 5000;

/** Turn an optional data payload into a single log-friendly line. */
function describe(data: any): string {
    if (data === undefined || data === null) return '';
    if (data instanceof Error) return ` | ${data.stack || data.message}`;
    if (typeof data === 'string') return ` | ${data}`;
    try {
        return ` | ${JSON.stringify(data)}`;
    } catch {
        return ` | ${String(data)}`;
    }
}

class Logger {
    private level: LogLevel = LogLevel.INFO;
    private entries: LogEntry[] = [];
    private listeners: LogListener[] = [];
    private filePath: string | null = null;

    constructor() {
        const envLevel = (process.env.LOG_LEVEL || '').toLowerCase();
        if (envLevel === 'debug') this.level = LogLevel.DEBUG;

        this.openLogFile();
    }

    /**
     * Open (and announce) the run log. Called once at startup; failures are
     * silent so logging can never take the pipeline down.
     */
    private openLogFile(): void {
        try {
            const target = process.env.IRCTC_LOG_FILE || path.join(process.cwd(), 'booking.log');
            const dir = path.dirname(target);
            if (dir && !fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

            if (fs.existsSync(target) && fs.statSync(target).size > MAX_LOG_BYTES) {
                fs.renameSync(target, `${target}.1`);
            }

            this.filePath = target;
            const now = new Date();
            const p = (n: number) => String(n).padStart(2, '0');
            const stamp = `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())} ${this.ts()}`;
            fs.appendFileSync(
                target,
                `\n===== run ${stamp} | pid ${process.pid} | ` +
                `args "${process.argv.slice(2).join(' ')}" | cwd ${process.cwd()} =====\n`
            );
        } catch {
            this.filePath = null;
        }
    }

    private writeFile(line: string): void {
        if (!this.filePath) return;
        try {
            fs.appendFileSync(this.filePath, `${line}\n`);
        } catch {
            // Disk/full/permission problems must not break the pipeline.
        }
    }

    setLevel(level: LogLevel): void {
        this.level = level;
    }

    onLog(listener: LogListener): () => void {
        this.listeners.push(listener);
        return () => {
            this.listeners = this.listeners.filter(l => l !== listener);
        };
    }

    getEntries(): LogEntry[] {
        return [...this.entries];
    }

    /** Absolute path of the run log, or null when file logging is disabled. */
    getLogFilePath(): string | null {
        return this.filePath;
    }

    /** Local wall-clock time, so log lines match the machine/dashboard clock. */
    private ts(): string {
        const d = new Date();
        const p = (n: number, w = 2) => String(n).padStart(w, '0');
        return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
    }

    private emit(level: LogLevel, category: string, message: string, data?: any): void {
        if (level < this.level) return;

        const entry: LogEntry = {
            timestamp: this.ts(),
            level,
            category,
            message,
            data,
        };
        this.entries.push(entry);
        if (this.entries.length > MAX_ENTRIES) {
            this.entries.splice(0, this.entries.length - MAX_ENTRIES);
        }
        this.listeners.forEach(l => l(entry));

        const prefix = `[${entry.timestamp}] [${LogLevel[level]}] [${category}]`;
        const line = `${prefix} ${message}`;

        // The file gets the full payload (objects, stacks) in one line.
        this.writeFile(`${line}${describe(data)}`);

        switch (level) {
            case LogLevel.ERROR:
                console.error(line, data || '');
                break;
            case LogLevel.WARN:
                console.warn(line, data || '');
                break;
            case LogLevel.STEP:
                console.log(`\x1b[36m${line}\x1b[0m`, data || '');
                break;
            default:
                console.log(line, data || '');
        }
    }

    debug(category: string, message: string, data?: any): void {
        this.emit(LogLevel.DEBUG, category, message, data);
    }

    info(category: string, message: string, data?: any): void {
        this.emit(LogLevel.INFO, category, message, data);
    }

    warn(category: string, message: string, data?: any): void {
        this.emit(LogLevel.WARN, category, message, data);
    }

    error(category: string, message: string, data?: any): void {
        this.emit(LogLevel.ERROR, category, message, data);
    }

    step(stepName: string, message: string, data?: any): void {
        this.emit(LogLevel.STEP, `STEP:${stepName}`, message, data);
    }

    /** Visual separator for a new run/section in the log file. */
    section(title: string): void {
        this.writeFile(`\n----- ${title} @ ${new Date().toISOString()} -----`);
        console.log(`\n\x1b[35m──── ${title} ────\x1b[0m`);
    }

    clear(): void {
        this.entries = [];
    }

    exportJSON(): string {
        return JSON.stringify({
            meta: { exportedAt: new Date().toISOString(), totalEntries: this.entries.length },
            entries: this.entries,
        }, null, 2);
    }
}

// Singleton
export const logger = new Logger();
