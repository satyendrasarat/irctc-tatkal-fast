// ══════════════════════════════════════════════════════════════
//  SEAT AVAILABILITY STORE
//  Stores latest live seat availability detected from IRCTC train card.
//  Enables live UI display and decision gates (Waitlist OK vs Only Available).
// ══════════════════════════════════════════════════════════════

export type AvailabilityStatus = 'AVAILABLE' | 'WAITLIST' | 'NOT_AVAILABLE' | 'UNKNOWN';

export interface SeatAvailabilityInfo {
    status: AvailabilityStatus;
    text: string;          // e.g. "AVAILABLE 0042", "WL8", "TQWL 5", "NOT AVAILABLE"
    train: string;         // e.g. "12644"
    classCode: string;     // e.g. "3A"
    date: string;          // e.g. "Fri, 20 Nov"
    timestamp: number;
    choice: 'WAITLIST_OK' | 'AVAILABLE_ONLY';
    proceeded: boolean;
    reason?: string;
}

/**
 * Universal IRCTC seat availability parser.
 * Handles tight markup like "WL8", "Fri, 20 NovWL8", "AVAILABLE-0010", "CURR_AVBL-5", "NOT AVAILABLE", "TQWL 5", "RAC14", etc.
 */
export function parseAvailability(raw: string | null | undefined): {
    status: AvailabilityStatus;
    cleanText: string;
} {
    if (!raw) return { status: 'UNKNOWN', cleanText: '--' };
    const text = String(raw).replace(/\s+/g, ' ').trim();

    // 1. Isolate the status portion if date or other text is prepended (e.g., "Fri, 20 NovWL8" -> "WL8")
    const match = text.match(
        /(NOT\s*AVAILABLE|REGRET|CURR_AVBL[-–\s]*\d*|AVAILABLE[-–\s]*\d*|AVBL[-–\s]*\d*|(?:TQWL|GNWL|RLWL|RSWL|PQWL|WL|RAC)[-–\s#]*\d*(?:\/(?:WL|RAC)?[-–\s#]*\d*)?|WAIT(?:ING)?\s*LIST[-–\s#]*\d*|TRAIN\s*CANCELLED|DEPARTED|RESV\s*SUSPENDED)/i
    );
    const candidate = match ? match[0].trim() : text;

    // 2. Classify:
    // NOT AVAILABLE
    if (/NOT\s*AVAILABLE|REGRET\b|CANCELLED|DEPARTED|SUSPENDED/i.test(candidate)) {
        return { status: 'NOT_AVAILABLE', cleanText: candidate.toUpperCase() };
    }

    // WAITLIST / RAC (handles WL8, WL 8, TQWL8, RAC14, GNWL 20, etc.)
    if (/(?:^|\b|\W|\d)(?:WL|TQWL|GNWL|RLWL|RSWL|PQWL|RAC)[-–\s#]*\d*|\bWAIT(?:ING)?\s*LIST/i.test(candidate) ||
        /(?:WL|RAC)\d+/i.test(candidate) ||
        /W\/?L/i.test(candidate)) {
        return { status: 'WAITLIST', cleanText: candidate.toUpperCase() };
    }

    // AVAILABLE:
    if (/AVAILABLE|CURR_AVBL|AVBL/i.test(candidate)) {
        return { status: 'AVAILABLE', cleanText: candidate.toUpperCase() };
    }

    return { status: 'UNKNOWN', cleanText: candidate };
}

class AvailabilityStore {
    private current: SeatAvailabilityInfo | null = null;

    set(info: SeatAvailabilityInfo | null): void {
        this.current = info;
    }

    get(): SeatAvailabilityInfo | null {
        return this.current;
    }

    reset(): void {
        this.current = null;
    }
}

export const availabilityStore = new AvailabilityStore();
