import { getStationByCode, findStation, getStationDisplay, getStationCode, getTrainInfo, matchesTrainCard } from '../src/data/lookup';

describe('Offline Stations & Trains Lookup', () => {
    test('resolves station by code', () => {
        const ndls = getStationByCode('NDLS');
        expect(ndls).not.toBeNull();
        expect(ndls?.name).toBe('New Delhi');
        expect(ndls?.display).toBe('NEW DELHI - NDLS');
    });

    test('resolves station by full or partial name', () => {
        const sbc = findStation('Bangalore City');
        expect(sbc).not.toBeNull();
        expect(sbc?.code).toBe('SBC');
    });

    test('extracts clean station code', () => {
        expect(getStationCode('NEW DELHI - NDLS')).toBe('NDLS');
        expect(getStationCode('NDLS')).toBe('NDLS');
        expect(getStationCode('KSR BENGALURU - SBC')).toBe('SBC');
    });

    test('resolves train by 5-digit number and name', () => {
        const kongu = getTrainInfo('12648');
        expect(kongu).not.toBeNull();
        expect(kongu?.name).toMatch(/Kongu/i);

        const karnataka = getTrainInfo('Karnataka Express');
        expect(karnataka).not.toBeNull();
        expect(karnataka?.number).toBe('12628');
    });

    test('matches train card text bidirectionally', () => {
        expect(matchesTrainCard('KONGU SF EXP (12648)', '12648')).toBe(true);
        expect(matchesTrainCard('KONGU SF EXP (12648)', 'Kongu')).toBe(true);
        expect(matchesTrainCard('KONGU SF EXP', '12648')).toBe(true);
        expect(matchesTrainCard('KARNATAKA EXP (12628)', '12628')).toBe(true);
    });
});
