// ══════════════════════════════════════════════════════════════
//  OFFLINE LOOKUP MODULE — IRCTC STATIONS & TRAINS
//  Instant zero-latency matching from pre-indexed railway datasets
// ══════════════════════════════════════════════════════════════

import stationsData from './stations.json';
import trainsData from './trains.json';

export interface StationInfo {
    code: string;
    name: string;
    display: string;
}

export interface TrainInfo {
    number: string;
    name: string;
}

// Pre-built in-memory lookup indexes for O(1) matching
const stationByCode = new Map<string, string>();
const codeByName = new Map<string, string>();
const allStations: StationInfo[] = [];

for (const [code, name] of Object.entries(stationsData as Record<string, string>)) {
    const upperCode = code.toUpperCase().trim();
    const cleanName = name.trim();
    stationByCode.set(upperCode, cleanName);
    codeByName.set(cleanName.toUpperCase(), upperCode);
    allStations.push({
        code: upperCode,
        name: cleanName,
        display: `${cleanName.toUpperCase()} - ${upperCode}`,
    });
}

const trainByNumber = new Map<string, string>();
const trainByName = new Map<string, string>();
const allTrains: TrainInfo[] = [];

for (const [num, name] of Object.entries(trainsData as Record<string, string>)) {
    const cleanNum = num.trim();
    const cleanName = name.trim();
    trainByNumber.set(cleanNum, cleanName);
    trainByName.set(cleanName.toUpperCase(), cleanNum);
    allTrains.push({ number: cleanNum, name: cleanName });
}

/**
 * Returns station details by 2-5 letter station code (e.g. "NDLS" -> New Delhi).
 */
export function getStationByCode(code: string): StationInfo | null {
    if (!code) return null;
    const upper = code.toUpperCase().trim();
    const name = stationByCode.get(upper);
    if (!name) return null;
    return {
        code: upper,
        name,
        display: `${name.toUpperCase()} - ${upper}`,
    };
}

/**
 * Resolves any input (station code, full station name, or "NAME - CODE") to standard StationInfo.
 */
export function findStation(query: string): StationInfo | null {
    if (!query) return null;
    const trimmed = query.trim();

    // 1. Try parsing "NAME - CODE" or "NAME (CODE)"
    const match = trimmed.match(/[-(\s]+([A-Z0-9]{2,6})\s*\)?$/i);
    if (match && stationByCode.has(match[1].toUpperCase())) {
        return getStationByCode(match[1]);
    }

    // 2. Direct code match (e.g. "NDLS", "SBC", "CNB")
    const byCode = getStationByCode(trimmed);
    if (byCode) return byCode;

    // 3. Exact name match
    const upperName = trimmed.toUpperCase();
    const code = codeByName.get(upperName);
    if (code) return getStationByCode(code);

    // 4. StartsWith name search
    const startsWith = allStations.find(s => s.name.toUpperCase().startsWith(upperName));
    if (startsWith) return startsWith;

    // 5. Includes name search
    const includes = allStations.find(s => s.name.toUpperCase().includes(upperName));
    if (includes) return includes;

    return null;
}

/**
 * Returns station code (e.g. "NDLS") from user input.
 */
export function getStationCode(query: string): string {
    const station = findStation(query);
    if (station) return station.code;
    const clean = (query || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    return clean.slice(0, 5);
}

/**
 * Returns IRCTC formatted display string (e.g. "NEW DELHI - NDLS").
 */
export function getStationDisplay(query: string): string {
    const station = findStation(query);
    if (station) return station.display;
    return (query || '').toUpperCase().trim();
}

/**
 * Returns train info by 5-digit number or train name.
 */
export function getTrainInfo(numberOrName: string): TrainInfo | null {
    if (!numberOrName) return null;
    const trimmed = numberOrName.trim();

    // 1. Direct 5-digit number match
    const byNum = trainByNumber.get(trimmed);
    if (byNum) return { number: trimmed, name: byNum };

    // 2. Name lookup
    const upper = trimmed.toUpperCase();
    const num = trainByName.get(upper);
    if (num) return { number: num, name: trainByNumber.get(num) || trimmed };

    // 3. Partial name match
    const match = allTrains.find(t => t.name.toUpperCase().includes(upper));
    if (match) return match;

    return null;
}

/**
 * Checks whether an IRCTC train card text matches the target train number or name.
 */
export function matchesTrainCard(cardText: string, targetNumberOrName: string): boolean {
    if (!cardText || !targetNumberOrName) return false;
    const cardUpper = cardText.toUpperCase();
    const targetUpper = targetNumberOrName.toUpperCase().trim();

    // 1. Direct string match
    if (cardUpper.includes(targetUpper)) return true;

    // 2. Offline lookup expansion: target number -> also match train name
    const info = getTrainInfo(targetUpper);
    if (info) {
        if (info.number && cardUpper.includes(info.number)) return true;
        // Match the first 1-2 words of the train name (e.g. "KONGU" from "Kongu Express")
        const nameKeywords = info.name.toUpperCase().split(/\s+/).filter(w => w.length > 2 && !/EXPRESS|EXP|SUPERFAST|SF|SPECIAL|SPL/i.test(w));
        for (const kw of nameKeywords) {
            if (cardUpper.includes(kw)) return true;
        }
    }

    return false;
}
