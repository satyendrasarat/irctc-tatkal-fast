// ══════════════════════════════════════════════════════════════
//  LICENSING TYPES & INTERFACES (V3 Architecture)
// ══════════════════════════════════════════════════════════════

export type LicenseStatus = 'ACTIVE' | 'EXPIRED' | 'SUSPENDED' | 'REVOKED' | 'UNREGISTERED';

export interface LicenseVerificationPayload {
    licenseKey: string;
    status: LicenseStatus;
    planType: string;
    expiryDate: string | null;
    firstActivation: boolean;
    verifiedAt: string;
    manifestVersion: string;
}

export interface SignedServerResponse<T = any> {
    payload: T;
    signature: string;
    signedAt: string;
}

export interface LicenseVerificationResult {
    valid: boolean;
    reason?: string;
    code?: string;
    status?: LicenseStatus;
    planType?: string;
    expiryDate?: string | null;
    isOfflineGrace?: boolean;
    firstActivation?: boolean;
    verifiedAt?: string;
}

export interface CachedLicenseState {
    licenseKey: string;
    hwid: string;
    lastVerifiedAt: string;
    expiryDate: string | null;
    planType: string;
    signature: string;
}

export interface FlowManifest {
    version: string;
    minAppVersion: string;
    updatedAt: string;
    selectors: {
        passengerPage?: Record<string, string>;
        reviewPage?: Record<string, string>;
        paymentPage?: Record<string, string>;
        [step: string]: any;
    };
    timing?: {
        step3RetryDelayMs?: number;
        step5ProceedDelayMs?: number;
        quotaSyncOffsetMs?: number;
        [key: string]: any;
    };
}
