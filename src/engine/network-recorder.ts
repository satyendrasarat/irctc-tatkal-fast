// ══════════════════════════════════════════════════════════════
//  NETWORK FLIGHT RECORDER
//  Passively logs all browser HTTP traffic via Chrome DevTools Protocol.
//  Zero DOM/JavaScript injection — completely invisible to IRCTC & Akamai.
// ══════════════════════════════════════════════════════════════

import * as fs from 'fs';
import * as path from 'path';

export interface NetworkLogRecord {
    timestamp: string;
    epochMs: number;
    method: string;
    url: string;
    resourceType: string;
    status: number;
    durationMs: number;
    isError: boolean;
    isSlow: boolean;
    errorText?: string;
    responseSnippet?: string;
    requestBodySnippet?: string;
}

class NetworkRecorder {
    private enabled: boolean = false;
    private logFile: string = path.join(process.cwd(), 'network_flight_recorder.jsonl');
    private recentRecords: NetworkLogRecord[] = [];
    private maxInMemory = 150;

    constructor() {
        // Disabled by default; user toggles ON in the UI
        this.enabled = false;
    }

    isEnabled(): boolean {
        return this.enabled;
    }

    setEnabled(enable: boolean): void {
        this.enabled = enable;
        if (enable) {
            // Write a session separator
            const entry = JSON.stringify({
                _type: 'SESSION_START',
                timestamp: new Date().toISOString(),
                message: '--- Network Recording Started ---',
            });
            fs.appendFileSync(this.logFile, entry + '\n', 'utf8');
        }
    }

    getLogFilePath(): string {
        return this.logFile;
    }

    getRecent(limit = 50): NetworkLogRecord[] {
        return this.recentRecords.slice(-limit);
    }

    clear(): void {
        this.recentRecords = [];
        try {
            if (fs.existsSync(this.logFile)) {
                fs.unlinkSync(this.logFile);
            }
        } catch {}
    }

    record(record: NetworkLogRecord): void {
        if (!this.enabled) return;

        // Keep in-memory buffer for real-time dashboard UI
        this.recentRecords.push(record);
        if (this.recentRecords.length > this.maxInMemory) {
            this.recentRecords.shift();
        }

        // Persist structured JSONL to disk asynchronously
        try {
            const line = JSON.stringify(record) + '\n';
            fs.appendFile(this.logFile, line, 'utf8', () => {});
        } catch {}
    }
}

export const networkRecorder = new NetworkRecorder();
