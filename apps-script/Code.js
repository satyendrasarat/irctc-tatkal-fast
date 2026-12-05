/**
 * ══════════════════════════════════════════════════════════════
 *  IRCTC TATKAL FAST V3 — GOOGLE APPS SCRIPT LICENSE SERVER
 * ══════════════════════════════════════════════════════════════
 *  Zero-Cost Serverless Backend for:
 *  1. License Key Authentication & Status Verification
 *  2. Hardware Machine Binding (HWID Lock)
 *  3. Dynamic Flow Hot-Patching (Manifest Delivery)
 *  4. Cryptographic HMAC-SHA256 Response Signing
 * ══════════════════════════════════════════════════════════════
 */

// Shared secret key for HMAC signing (MUST match secret in client bytecode)
const HMAC_SECRET = "IRCTC_TATKAL_V3_SUPER_SECRET_HMAC_KEY_2026";

// Sheet names
const SHEET_LICENSES = "Licenses";
const SHEET_FLOW_RULES = "FlowRules";

/**
 * Handle HTTP GET Requests (e.g. quick browser ping, manifest fetch)
 */
function doGet(e) {
  return handleRequest(e ? e.parameter : {});
}

/**
 * Handle HTTP POST Requests (standard client verification)
 */
function doPost(e) {
  var params = {};
  try {
    if (e && e.postData && e.postData.contents) {
      params = JSON.parse(e.postData.contents);
    } else if (e && e.parameter) {
      params = e.parameter;
    }
  } catch (err) {
    return jsonResponse({
      success: false,
      code: "INVALID_JSON",
      message: "Malformed request payload"
    });
  }
  return handleRequest(params);
}

/**
 * Core Request Router
 */
function handleRequest(params) {
  var action = params.action || "verify";

  switch (action) {
    case "ping":
      return jsonResponse({ success: true, timestamp: new Date().toISOString(), message: "License Server Online" });

    case "initRules":
      return handleInitDatabase();

    case "debug":
      var dbgSs = SpreadsheetApp.getActiveSpreadsheet();
      var dbgSheet = dbgSs ? dbgSs.getSheetByName(SHEET_LICENSES) : null;
      var dbgData = dbgSheet ? dbgSheet.getDataRange().getValues() : [];
      return jsonResponse({
        success: true,
        sheetUrl: dbgSs ? dbgSs.getUrl() : "NONE",
        sheetId: dbgSs ? dbgSs.getId() : "NONE",
        rowCount: dbgData.length,
        rows: dbgData
      });

    case "addKey":
      var addSs = SpreadsheetApp.getActiveSpreadsheet();
      var addSheet = addSs.getSheetByName(SHEET_LICENSES);
      if (!addSheet) {
        addSheet = addSs.insertSheet(SHEET_LICENSES);
      }
      var newKey = (params.key || "sarat").toString().trim();
      addSheet.appendRow([
        newKey,
        "",
        "2026-12-31T23:59:59Z",
        "COMMERCIAL",
        1,
        "ACTIVE",
        "",
        "Master Demo Key"
      ]);
      return jsonResponse({ success: true, message: "Added key: " + newKey });

    case "verify":
      return handleVerify(params);

    case "manifest":
      return handleManifest(params);

    default:
      return jsonResponse({ success: false, code: "UNKNOWN_ACTION", message: "Action not recognized" });
  }
}

/**
 * Verify License Key and Machine HWID
 */
function handleVerify(params) {
  var licenseKey = (params.licenseKey || "").trim().toUpperCase();
  var hwid = (params.hwid || "").trim();
  var appVersion = (params.appVersion || "3.0.0").trim();

  if (!licenseKey) {
    return jsonResponse({ success: false, code: "MISSING_KEY", message: "License key is required" });
  }

  if (!hwid) {
    return jsonResponse({ success: false, code: "MISSING_HWID", message: "Machine HWID is required" });
  }

  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(SHEET_LICENSES);
  if (!sheet) {
    return jsonResponse({ success: false, code: "CONFIG_ERROR", message: "Licenses sheet tab not found" });
  }

  var data = sheet.getDataRange().getValues();
  if (data.length <= 1) {
    return jsonResponse({ success: false, code: "NO_LICENSES", message: "No active licenses registered in database" });
  }

  // Row header mapping:
  // A: LicenseKey, B: BoundHWID, C: ExpiryDate, D: PlanType, E: MaxDevices, F: Status, G: LastCheckIn, H: Remarks
  var targetRowIndex = -1;
  var record = null;

  for (var i = 1; i < data.length; i++) {
    var keyInSheet = (data[i][0] || "").toString().trim().toUpperCase();
    if (keyInSheet === licenseKey) {
      targetRowIndex = i + 1; // 1-based index in sheet
      record = {
        key: keyInSheet,
        boundHwid: (data[i][1] || "").toString().trim(),
        expiry: data[i][2],
        planType: (data[i][3] || "PRO").toString().trim(),
        maxDevices: parseInt(data[i][4] || 1, 10),
        status: (data[i][5] || "ACTIVE").toString().trim().toUpperCase(),
        lastCheckIn: data[i][6],
        remarks: (data[i][7] || "").toString().trim()
      };
      break;
    }
  }

  if (!record) {
    return jsonResponse({
      success: false,
      code: "INVALID_LICENSE",
      message: "License key not found or unregistered"
    });
  }

  // 1. Status Check
  if (record.status !== "ACTIVE") {
    return jsonResponse({
      success: false,
      code: "LICENSE_" + record.status,
      message: "License is " + record.status + ". Please contact administrator."
    });
  }

  // 2. Expiration Check
  var now = new Date();
  if (record.expiry) {
    var expiryDate = new Date(record.expiry);
    if (!isNaN(expiryDate.getTime()) && now.getTime() > expiryDate.getTime()) {
      return jsonResponse({
        success: false,
        code: "LICENSE_EXPIRED",
        message: "License expired on " + expiryDate.toISOString().split("T")[0]
      });
    }
  }

  // 3. HWID Machine Binding Check
  var isFirstActivation = false;
  if (!record.boundHwid) {
    // First time activation on this machine -> Auto-bind current HWID
    sheet.getRange(targetRowIndex, 2).setValue(hwid);
    record.boundHwid = hwid;
    isFirstActivation = true;
  } else if (record.boundHwid !== hwid) {
    // Machine mismatch!
    return jsonResponse({
      success: false,
      code: "HWID_MISMATCH",
      message: "License key is locked to another machine. Contact admin to transfer hardware."
    });
  }

  // Update Last Check-in timestamp and client version
  var checkInStamp = new Date().toISOString() + " (v" + appVersion + ")";
  sheet.getRange(targetRowIndex, 7).setValue(checkInStamp);

  // Return success payload with HMAC signature
  var responseData = {
    licenseKey: record.key,
    status: "ACTIVE",
    planType: record.planType,
    expiryDate: record.expiry ? new Date(record.expiry).toISOString() : null,
    firstActivation: isFirstActivation,
    verifiedAt: now.toISOString(),
    manifestVersion: getManifestVersion()
  };

  return signedResponse({
    success: true,
    data: responseData
  });
}

/**
 * Return Dynamic Flow Manifest (Selectors, XPaths, Congestion Timeouts)
 */
function handleManifest(params) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(SHEET_FLOW_RULES);

  var manifest = getDefaultManifest();

  // If dynamic rules exist in Sheet, override default
  if (sheet) {
    var data = sheet.getDataRange().getValues();
    if (data.length > 1) {
      for (var i = 1; i < data.length; i++) {
        var key = (data[i][0] || "").toString().trim();
        var value = (data[i][1] || "").toString().trim();
        if (key && value) {
          try {
            // Support JSON values or raw strings
            if (value.startsWith("{") || value.startsWith("[")) {
              setNestedProperty(manifest, key, JSON.parse(value));
            } else {
              setNestedProperty(manifest, key, value);
            }
          } catch (e) {
            setNestedProperty(manifest, key, value);
          }
        }
      }
    }
  }

  return signedResponse({
    success: true,
    manifest: manifest
  });
}

/**
 * Get current Manifest Version
 */
function getManifestVersion() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(SHEET_FLOW_RULES);
  if (sheet) {
    var ver = sheet.getRange("B1").getValue();
    if (ver) return ver.toString().trim();
  }
  return "3.1.0";
}

/**
 * Default fallback Flow Manifest
 */
function getDefaultManifest() {
  return {
    version: "3.1.0",
    minAppVersion: "3.0.0",
    updatedAt: new Date().toISOString(),
    selectors: {
      passengerPage: {
        payModeBhimUpi: "input[name='paymentType'][value='2']",
        payModeIpay: "input[name='paymentType'][value='1']",
        continueButton: "button.train_Search.btnDefault"
      },
      reviewPage: {
        continueButton: "button.train_Search.btnDefault",
        captchaInput: "#captcha, input[placeholder*='aptcha']"
      },
      paymentPage: {
        bhimOption: "div.payment-option:has-text('BHIM'), label:has-text('BHIM')",
        payButton: "button:has-text('Pay')"
      }
    },
    timing: {
      step3RetryDelayMs: 1400,
      step5ProceedDelayMs: 1200,
      quotaSyncOffsetMs: -450
    }
  };
}

/**
 * Set nested object value by dotted path
 */
function setNestedProperty(obj, path, value) {
  var parts = path.split(".");
  var curr = obj;
  for (var i = 0; i < parts.length - 1; i++) {
    if (!curr[parts[i]]) curr[parts[i]] = {};
    curr = curr[parts[i]];
  }
  curr[parts[parts.length - 1]] = value;
}

/**
 * JSON Response helper
 */
function jsonResponse(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

/**
 * Cryptographically Signed Response helper (HMAC-SHA256)
 */
function signedResponse(payloadObj) {
  var payloadString = JSON.stringify(payloadObj);
  var signatureBytes = Utilities.computeHmacSha256Signature(payloadString, HMAC_SECRET);
  var signatureHex = signatureBytes.map(function(byte) {
    return ("0" + (byte & 0xFF).toString(16)).slice(-2);
  }).join("");

  var wrapper = {
    payload: payloadObj,
    signature: signatureHex,
    signedAt: new Date().toISOString()
  };

  return ContentService.createTextOutput(JSON.stringify(wrapper))
    .setMimeType(ContentService.MimeType.JSON);
}

function handleInitDatabase() {
  initDatabase();
  return jsonResponse({
    success: true,
    message: "FlowRules & Licenses sheets populated successfully!"
  });
}

/**
 * Admin Setup Function: Run from editor or via ?action=initRules to populate the Sheets
 */
function initDatabase() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();

  // 1. Setup Licenses Sheet
  var licSheet = ss.getSheetByName(SHEET_LICENSES);
  if (!licSheet) {
    licSheet = ss.insertSheet(SHEET_LICENSES);
  }
  licSheet.getRange(1, 1, 1, 8).setValues([[
    "LicenseKey", "BoundHWID", "ExpiryDate", "PlanType", "MaxDevices", "Status", "LastCheckIn", "Remarks"
  ]]).setFontWeight("bold").setBackground("#e8f0fe");

  // Add demo test key if sheet is fresh
  if (licSheet.getLastRow() === 1) {
    licSheet.appendRow([
      "TATKAL-PRO-DEMO-2026",
      "", // Blank HWID for auto-binding
      "2026-12-31T23:59:59Z",
      "COMMERCIAL",
      1,
      "ACTIVE",
      "",
      "Demo Master Key"
    ]);
  }

  // 2. Setup FlowRules Sheet
  var flowSheet = ss.getSheetByName(SHEET_FLOW_RULES);
  if (!flowSheet) {
    flowSheet = ss.insertSheet(SHEET_FLOW_RULES);
  }
  flowSheet.clear(); // Refresh table
  flowSheet.getRange(1, 1, 1, 4).setValues([[
    "RuleKey", "RuleValue", "Description / Purpose", "LastUpdated"
  ]]).setFontWeight("bold").setBackground("#e6f4ea");

  var nowStr = new Date().toISOString();
  var defaultRules = [
    ["version", "3.1.0", "Manifest Version for client auto-update check", nowStr],
    ["selectors.passengerPage.payModeBhimUpi", "input[name='paymentType'][value='2']", "Step 5: BHIM / UPI payment mode radio input", nowStr],
    ["selectors.passengerPage.payModeIpay", "input[name='paymentType'][value='1']", "Step 5: IRCTC iPay payment mode radio input", nowStr],
    ["selectors.passengerPage.continueButton", "button.train_Search.btnDefault", "Step 5: Proceed to Review page Continue button", nowStr],
    ["selectors.reviewPage.continueButton", "button.train_Search.btnDefault", "Step 6: Review page Continue to Payment button", nowStr],
    ["selectors.reviewPage.captchaInput", "#captcha, input[placeholder*='aptcha']", "Step 7: Tatkal review captcha text input field", nowStr],
    ["selectors.paymentPage.bhimOption", "div.payment-option:has-text('BHIM'), label:has-text('BHIM')", "Step 8: BHIM/UPI provider tab on payment page", nowStr],
    ["selectors.paymentPage.payButton", "button:has-text('Pay')", "Step 8: Submit payment button", nowStr],
    ["timing.step3RetryDelayMs", "1400", "Step 3: Congestion retry backoff delay (ms)", nowStr],
    ["timing.step5ProceedDelayMs", "1200", "Step 5: Cooldown before clicking Continue (ms)", nowStr],
    ["timing.quotaSyncOffsetMs", "-450", "Atomic clock quota open pre-firing lead time (ms)", nowStr]
  ];

  flowSheet.getRange(2, 1, defaultRules.length, 4).setValues(defaultRules);
  flowSheet.setColumnWidth(1, 280);
  flowSheet.setColumnWidth(2, 350);
  flowSheet.setColumnWidth(3, 380);
  flowSheet.setColumnWidth(4, 220);

  Logger.log("FlowRules & Licenses initialized successfully with all rules!");
}
