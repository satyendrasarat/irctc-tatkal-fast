import { loadConfigFromDisk } from '../src/config/config-loader';
import { flowForQuota, flowOrderLabel, quotaSummary } from '../src/config/quota';

const base = loadConfigFromDisk();

for (const quota of ['GENERAL', 'TATKAL', 'PREMIUM TATKAL'] as const) {
    const cfg = { ...base, journey: { ...base.journey, quota } };
    const { key, flow } = flowForQuota(cfg);
    const numbers: Record<string, number> = {
        login: 0, fillForm: 1, search: 2, bookNow: 3, passengers: 4,
        next: 5, reviewContinue: 6, captcha: 7, payment: 8,
    };
    console.log(`${quota.padEnd(14)} → flow=${key.padEnd(7)} order=${flowOrderLabel(flow, k => numbers[k])}`);
    console.log(`  ${quotaSummary(cfg)}`);
}
