// ══════════════════════════════════════════════════════════════
//  STEP ROUTER & DISPATCHER
//  Routes between GENERAL (pristine baseline) and TATKAL (development copy)
// ══════════════════════════════════════════════════════════════

import { Page } from 'playwright';
import { AppConfig, StepKey } from '../../config/config-schema';
import { isTatkalQuota } from '../../config/quota';
import * as general from './general';
import * as tatkal from './tatkal';

export { general, tatkal };

/**
 * Returns the step function map matching the active quota/flow in config
 */
export function getStepHandlers(config: AppConfig): Record<StepKey, (page: Page, config: AppConfig) => Promise<void | Page>> {
    return isTatkalQuota(config.journey.quota)
        ? {
            login: tatkal.stepLogin,
            fillForm: tatkal.stepFillForm,
            search: tatkal.stepSearch,
            bookNow: tatkal.stepBookNow,
            passengers: tatkal.stepPassengers,
            next: tatkal.stepNext,
            reviewContinue: tatkal.stepReview,
            captcha: tatkal.stepCaptcha,
            payment: tatkal.stepPayment,
        }
        : {
            login: general.stepLogin,
            fillForm: general.stepFillForm,
            search: general.stepSearch,
            bookNow: general.stepBookNow,
            passengers: general.stepPassengers,
            next: general.stepNext,
            reviewContinue: general.stepReview,
            captcha: general.stepCaptcha,
            payment: general.stepPayment,
        };
}
