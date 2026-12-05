// ══════════════════════════════════════════════════════════════
//  CAPTCHA SOLVER — Tesseract.js local OCR + ocr.space fallback
// ══════════════════════════════════════════════════════════════

import { Page } from 'playwright';
import { logger } from '../utils/logger';
import { CaptchaConfig } from '../config/config-schema';

// Tesseract.js import (lazy loaded)
let Tesseract: any = null;
let tesseractWorker: any = null;

/**
 * Initialize Tesseract.js worker (call once at startup)
 */
export async function initTesseract(): Promise<void> {
    try {
        Tesseract = require('tesseract.js');
        tesseractWorker = await Tesseract.createWorker('eng');
        logger.info('CAPTCHA', 'Tesseract.js worker initialized');
    } catch (err) {
        logger.warn('CAPTCHA', 'Tesseract.js init failed, will use cloud OCR', err);
    }
}

/**
 * Extract captcha image as base64 from the page
 */
export async function getCaptchaBase64(page: Page, imgSelector: string): Promise<string | null> {
    try {
        // Method 1: Get the live img.src URL and fetch exact raw binary bytes via browser request context (preserves cookies)
        const imgUrl = await page.evaluate((sel) => {
            const img = document.querySelector(sel) as HTMLImageElement | null;
            if (!img) return null;
            return img.src || null;
        }, imgSelector).catch(() => null);

        if (imgUrl && !imgUrl.startsWith('data:')) {
            try {
                const response = await page.request.get(imgUrl);
                if (response.ok()) {
                    const body = await response.body();
                    if (body && body.length > 100) {
                        logger.info('CAPTCHA', `✓ Extracted binary captcha image via session request (${body.length} bytes)`);
                        return body.toString('base64');
                    }
                }
            } catch (fetchErr) {
                logger.warn('CAPTCHA', `Binary fetch failed, falling back to canvas: ${fetchErr}`);
            }
        }

        // Method 2: Element screenshot fallback
        const imgEl = page.locator(imgSelector).first();
        if (await imgEl.isVisible().catch(() => false)) {
            const screenshotBuf = await imgEl.screenshot().catch(() => null);
            if (screenshotBuf && screenshotBuf.length > 100) {
                return screenshotBuf.toString('base64');
            }
        }

        // Method 3: In-page canvas render fallback (scaled 3x)
        const base64 = await page.evaluate((sel) => {
            const img = document.querySelector(sel) as HTMLImageElement;
            if (!img) return null;

            const canvas = document.createElement('canvas');
            canvas.width = (img.naturalWidth || 200) * 3;
            canvas.height = (img.naturalHeight || 60) * 3;
            const ctx = canvas.getContext('2d');
            if (!ctx) return null;

            ctx.scale(3, 3);
            ctx.drawImage(img, 0, 0);
            return canvas.toDataURL('image/png').split(',')[1];
        }, imgSelector);

        return base64;
    } catch (err) {
        logger.error('CAPTCHA', 'Failed to extract captcha image', err);
        return null;
    }
}

/**
 * Solve captcha using local Tesseract.js
 */
async function solveWithTesseract(base64: string): Promise<string> {
    if (!tesseractWorker) throw new Error('Tesseract worker not initialized');

    const imageBuffer = Buffer.from(base64, 'base64');
    const { data: { text } } = await tesseractWorker.recognize(imageBuffer);

    const cleaned = text.replace(/[\s\n\r]/g, '').trim();
    if (!cleaned) throw new Error('Empty OCR result from Tesseract');

    logger.info('CAPTCHA', `Tesseract result: "${cleaned}"`);
    return cleaned;
}

/**
 * Solve captcha using ocr.space cloud API (fallback)
 */
async function solveWithOcrSpace(base64: string, apiKey: string): Promise<string> {
    const got = require('got');

    const response = await got.post('https://api.ocr.space/parse/image', {
        form: {
            apikey: apiKey,
            base64Image: `data:image/png;base64,${base64}`,
            language: 'eng',
            isOverlayRequired: 'false',
            scale: 'true',
            OCREngine: '2',
        },
        responseType: 'json',
        timeout: { request: 10000 },
    });

    const data = response.body as any;
    if (data.IsErroredOnProcessing) {
        throw new Error(`OCR.space error: ${data.ErrorMessage}`);
    }

    const text = (data.ParsedResults?.[0]?.ParsedText || '').replace(/[\s\n\r]/g, '').trim();
    if (!text) throw new Error('Empty OCR result from ocr.space');

    logger.info('CAPTCHA', `OCR.space result: "${text}"`);
    return text;
}

/**
 * Solve a captcha image — tries local Tesseract first, then cloud
 */
export async function solveCaptcha(
    base64: string,
    config: CaptchaConfig
): Promise<string> {
    // Try local OCR first (faster, no network dependency)
    if (config.useLocalOCR && tesseractWorker) {
        try {
            return await solveWithTesseract(base64);
        } catch (err) {
            logger.warn('CAPTCHA', 'Local OCR failed, trying cloud...', err);
        }
    }

    // Fallback to cloud OCR
    if (config.ocrSpaceKey) {
        return await solveWithOcrSpace(base64, config.ocrSpaceKey);
    }

    throw new Error('No OCR method available — configure Tesseract or ocr.space API key');
}

/**
 * Fill captcha answer into input using Angular-safe setter
 */
export async function fillCaptchaInput(
    page: Page,
    inputSelector: string,
    answer: string
): Promise<void> {
    await page.evaluate(({ sel, val }) => {
        const el = document.querySelector(sel) as HTMLInputElement;
        if (!el) return;

        const setter = Object.getOwnPropertyDescriptor(
            window.HTMLInputElement.prototype, 'value'
        )?.set;
        if (setter) setter.call(el, val);

        ['input', 'change', 'keyup', 'blur'].forEach(ev => {
            el.dispatchEvent(new Event(ev, { bubbles: true }));
        });
    }, { sel: inputSelector, val: answer });

    logger.info('CAPTCHA', `Filled captcha answer: "${answer}"`);
}

/**
 * Refresh the captcha image
 */
export async function refreshCaptcha(page: Page): Promise<void> {
    // Try clicking refresh button
    const refreshed = await page.evaluate(() => {
        const btn = document.querySelector('app-captcha [class*="refresh"], app-captcha button') as HTMLElement;
        if (btn) { btn.click(); return true; }

        // Fallback: force reload the captcha image
        const img = document.querySelector('app-captcha img, img[src*="captcha"]') as HTMLImageElement;
        if (img) {
            img.src = img.src.split('?')[0] + '?_r=' + Date.now();
            return true;
        }
        return false;
    });

    if (refreshed) {
        logger.info('CAPTCHA', 'Captcha refreshed');
    }
}

/**
 * Cleanup Tesseract worker
 */
export async function terminateTesseract(): Promise<void> {
    if (tesseractWorker) {
        await tesseractWorker.terminate();
        tesseractWorker = null;
        logger.info('CAPTCHA', 'Tesseract worker terminated');
    }
}
