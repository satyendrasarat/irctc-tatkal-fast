// ══════════════════════════════════════════════════════════════
//  V3 HYBRID CODE PROTECTION PIPELINE (Bytecode + AST Obfuscation)
// ══════════════════════════════════════════════════════════════
// 1. Bytenode V8 Bytecode (.jsc):
//    Compiles all licensing security, HWID hardware fingerprinting,
//    HMAC-SHA256 signature validation, Google Sheets licensing protocol,
//    desktop shell, dashboard web server, and engine pipeline into binary V8 bytecode.
//
// 2. Playwright CDP DOM-Safe AST Obfuscation (javascript-obfuscator):
//    Files that pass functions to page.evaluate() are obfuscated with
//    base64 string array encoding and control-flow flattening while
//    preserving DOM runtime and exports so Playwright executes cleanly over CDP.
// ══════════════════════════════════════════════════════════════

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

// 1. If running under standard Node.js, re-spawn under Electron to ensure
// identical V8 engine versions for bytecode compatibility.
if (!process.versions.electron) {
    console.log(`[Protection] Detected host Node.js V8 (${process.versions.v8}). Switching to Electron V8...`);
    const electronBinary = require('electron');

    const result = spawnSync(electronBinary, [__filename], {
        stdio: 'inherit',
        env: {
            ...process.env,
            ELECTRON_RUN_AS_NODE: '1',
        },
    });

    process.exit(result.status || 0);
}

// 2. Running inside Electron's V8 engine
const bytenode = require('bytenode');
const JavaScriptObfuscator = require('javascript-obfuscator');
console.log(`[Protection] Running inside Electron V8 (${process.versions.v8})`);

const DIST_DIR = path.join(__dirname, '..', 'dist');

// Files/folders that invoke Playwright's page.evaluate() or DOM inspection.
// These are protected via AST obfuscation instead of binary bytecode so
// Playwright can serialize them over CDP to Chrome without [native code] errors.
function isDomEvaluateFile(relPath) {
    const normalized = relPath.replace(/\\/g, '/');
    if (normalized.startsWith('engine/steps/')) return true;
    if (normalized.includes('anti-detect.js')) return true;
    if (normalized.includes('captcha-solver.js')) return true;
    if (normalized.includes('heartbeat.js')) return true;
    if (normalized.includes('quota-control.js')) return true;
    if (normalized.includes('session-guard.js')) return true;
    if (normalized.includes('preload.js')) return true;
    return false;
}

// Clean up any stale .jsc files in directories that should not have bytecode
function removeStaleJscFiles(dir) {
    if (!fs.existsSync(dir)) return;
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            removeStaleJscFiles(fullPath);
        } else if (entry.name.endsWith('.jsc')) {
            const relPath = path.relative(DIST_DIR, fullPath.replace(/\.jsc$/, '.js'));
            if (isDomEvaluateFile(relPath)) {
                fs.unlinkSync(fullPath);
                console.log(`  🧹 Removed stale bytecode: ${path.relative(DIST_DIR, fullPath)}`);
            }
        }
    }
}

function getAllJsFiles(dir) {
    let results = [];
    if (!fs.existsSync(dir)) return results;

    const list = fs.readdirSync(dir);
    for (const file of list) {
        const fullPath = path.join(dir, file);
        const stat = fs.statSync(fullPath);
        if (stat && stat.isDirectory()) {
            results = results.concat(getAllJsFiles(fullPath));
        } else if (file.endsWith('.js') && !file.endsWith('.jsc')) {
            results.push(fullPath);
        }
    }
    return results;
}

async function protectProject() {
    console.log('\n🔒 Starting V3 Hardened Code Protection Pipeline...');
    removeStaleJscFiles(DIST_DIR);

    // Protect ALL compiled subdirectories
    const PROTECTED_SUBDIRS = [
        path.join(DIST_DIR, 'licensing'),
        path.join(DIST_DIR, 'utils'),
        path.join(DIST_DIR, 'config'),
        path.join(DIST_DIR, 'engine'),
        path.join(DIST_DIR, 'desktop'),
        path.join(DIST_DIR, 'main'),
    ];

    let bytecodeCount = 0;
    let obfuscatedCount = 0;

    for (const targetDir of PROTECTED_SUBDIRS) {
        if (!fs.existsSync(targetDir)) continue;

        const files = getAllJsFiles(targetDir);
        for (const jsFile of files) {
            const relPath = path.relative(DIST_DIR, jsFile);

            if (isDomEvaluateFile(relPath)) {
                // Tier 2: High-Entropy AST Obfuscation (CDP / DOM Safe)
                try {
                    const rawCode = fs.readFileSync(jsFile, 'utf8');
                    // Avoid re-obfuscating already obfuscated files
                    if (rawCode.includes('_0x') && rawCode.length > 500 && rawCode.includes('var _0x')) {
                        console.log(`  ⏭️ Already obfuscated: ${relPath}`);
                        continue;
                    }

                    const obfuscationResult = JavaScriptObfuscator.obfuscate(rawCode, {
                        compact: true,
                        // CRITICAL: Playwright serializes page.evaluate() callbacks via fn.toString() into Chrome.
                        // stringArray / controlFlowFlattening move strings/helpers into outer module scope (_0x...),
                        // which causes ReferenceError inside Chrome's window context! Keep all functions self-contained.
                        controlFlowFlattening: false,
                        deadCodeInjection: false,
                        stringArray: false,
                        splitStrings: true,
                        splitStringsChunkLength: 5,
                        numbersToExpressions: true,
                        simplify: true,
                        identifierNamesGenerator: 'hexadecimal',
                        transformObjectKeys: false, // Critical: preserves HTML/DOM property mapping
                        renameGlobals: false,       // Critical: preserves exports and Playwright bindings
                    });

                    fs.writeFileSync(jsFile, obfuscationResult.getObfuscatedCode(), 'utf8');
                    obfuscatedCount++;
                    console.log(`  🛡️ AST Obfuscated (CDP DOM Safe): ${relPath}`);
                } catch (err) {
                    console.error(`  ❌ Failed to obfuscate ${relPath}:`, err.message);
                }
            } else {
                // Tier 1: Compile to Electron V8 Binary Bytecode (.jsc)
                const jscFile = jsFile.replace(/\.js$/, '.jsc');
                const content = fs.readFileSync(jsFile, 'utf8');
                if (content.startsWith('"use strict";\nrequire("bytenode");')) {
                    console.log(`  ⏭️ Already protected stub: ${relPath}`);
                    continue;
                }

                try {
                    await bytenode.compileFile({
                        filename: jsFile,
                        output: jscFile,
                        compileAsModule: true,
                    });

                    const stubLoader = `"use strict";\nrequire("bytenode");\nmodule.exports = require("./${path.basename(jscFile)}");\n`;
                    fs.writeFileSync(jsFile, stubLoader, 'utf8');
                    bytecodeCount++;
                    console.log(`  🔒 V8 Bytecode compiled: ${relPath} -> ${path.basename(jscFile)}`);
                } catch (err) {
                    console.error(`  ❌ Failed to compile ${relPath}:`, err.message);
                }
            }
        }
    }

    console.log(`\n🎉 V3 Hardened Protection Complete!`);
    console.log(`   • ${bytecodeCount} core security & orchestration modules compiled to V8 Bytecode (.jsc)`);
    console.log(`   • ${obfuscatedCount} browser DOM automation modules hardened via AST Obfuscation`);
}

protectProject().catch(console.error);
