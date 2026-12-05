// ══════════════════════════════════════════════════════════════
//  SELECTORS — All IRCTC DOM selectors and XPaths in one file
//  Source: Reverse-engineered from GADAR userscript + live site
// ══════════════════════════════════════════════════════════════

/**
 * XPath selectors — most reliable for IRCTC's Angular/PrimeNG
 */
export const XPATH = {
    // Home page - journey search form
    FROM_INPUT:    '//p-autocomplete[@formcontrolname="origin"]//input',
    TO_INPUT:      '//p-autocomplete[@formcontrolname="destination"]//input',
    DATE_INPUT:    '//p-calendar[@formcontrolname="journeyDate"]//input',
    QUOTA_DD:      '//p-dropdown[@formcontrolname="journeyQuota" or @formcontrolname="quota"]',
    CLASS_DD:      '//p-dropdown[@formcontrolname="journeyClass"]',

    // Captcha
    CAPTCHA_IMG:   '//app-captcha//img',

    // Autocomplete list items
    AUTOCOMPLETE_ITEMS: '//li[contains(@class,"ui-autocomplete-item") or contains(@class,"p-autocomplete-item")]',
} as const;

/**
 * CSS selectors — faster than XPath, used as fallbacks
 */
export const CSS = {
    // Login
    LOGIN_BUTTON:            'a.loginText, a[aria-label*="Login"], button',  // Text: 'LOGIN / REGISTER'
    USERNAME_INPUT:          'input[formcontrolname="userid"], input[formcontrolname="userId"], input[placeholder*="User Name"], input#userId',
    PASSWORD_INPUT:          'input[formcontrolname="password"], input[type="password"], input[placeholder*="assword"]',
    LOGIN_CAPTCHA_IMG:       'app-login img[src*="captcha"], img[src*="captcha"], img[id*="captcha"], app-captcha img',
    LOGIN_CAPTCHA_INPUT:     'app-login input[placeholder*="aptcha"], input[id*="captcha"], app-captcha input',
    LOGIN_SUBMIT:            'button:has-text("SIGN IN")',
    LOGGED_IN_INDICATOR:     'a:has-text("MY ACCOUNT"), a:has-text("LOGOUT"), a:has-text("Logout"), a:has-text("Sign Out")',

    // Journey form
    FROM_INPUT:              'input#origin, input[placeholder*="From"]',
    TO_INPUT:                'input#destination, input[placeholder*="To"]',
    DATE_INPUT:              'input#jDate, p-calendar#jDate input, p-calendar input',
    CLASS_DROPDOWN:          'p-dropdown[formcontrolname="journeyClass"], p-dropdown#journeyClass',
    QUOTA_DROPDOWN:          'p-dropdown[formcontrolname="journeyQuota"], p-dropdown[formcontrolname="quota"], p-dropdown#journeyQuota',
    SEARCH_BUTTON:           'button.search_btn, button',  // Filter by text 'Search Trains'

    // Train list
    TRAIN_LIST_CONTAINER:    'app-train-avl-enq, .train-list, .train-avl-main',
    TRAIN_ROW:               '.train-Header, .train-list-table-main, app-train-avl-enq, [class*="train-row"]',
    BOOK_NOW_BUTTON:         'button',  // Filter by text 'Book Now'

    // Passenger form. Current IRCTC build: the name is a p-autocomplete and
    // gender/nationality/berth are native <select>s. p-dropdown is kept for
    // older builds.
    PASSENGER_NAME:          'p-autocomplete[formcontrolname="passengerName"] input, input[formcontrolname="passengerName"], input[placeholder*="Full Name" i], input[placeholder*="Passenger Name"]',
    PASSENGER_AGE:           'input[formcontrolname="passengerAge"], input[placeholder*="Age"]',
    PASSENGER_GENDER:        'select[formcontrolname="passengerGender"], p-dropdown[formcontrolname="passengerGender"]',
    PASSENGER_BERTH:         'select[formcontrolname="passengerBerthChoice"], p-dropdown[formcontrolname="passengerBerthChoice"]',
    PASSENGER_ID_TYPE:       'select[formcontrolname="passengerIdCardType"], p-dropdown[formcontrolname="passengerIdCardType"]',
    PASSENGER_ID_NUMBER:     'input[formcontrolname="passengerIdCardNumber"]',
    MOBILE_INPUT:            'input[formcontrolname="mobileNumber"], input[placeholder*="Mobile"]',
    ADD_PASSENGER_LINK:      'a, span, button',  // Filter by text 'ADD PASSENGER'

    // Navigation
    NEXT_BUTTON:             'button',  // Filter by text: 'Next', 'Continue', 'Proceed'

    // Captcha (review page)
    CAPTCHA_IMG:             'app-captcha img, img[src*="captcha"]',
    CAPTCHA_INPUT:           'input[placeholder*="aptcha"], app-captcha input, input[formcontrolname*="captcha" i]',
    CAPTCHA_REFRESH:         'app-captcha [class*="refresh"], app-captcha button',
    CONTINUE_BUTTON:         'button, input[type="submit"]',  // Filter by text 'Continue'/'Proceed'

    // Payment
    UPI_OPTION:              'div, span, a, label, .payment-option',  // Filter by text 'BHIM'/'UPI'
    UPI_INPUT:               'input[placeholder*="UPI"], input[formcontrolname="vpa"], input[formcontrolname="upiId"]',
    IPAY_GATEWAY:            '.bank-text, span, div',  // Filter by text 'IRCTC iPay'
    PAY_BUTTON:              'button',  // Filter by text 'Pay'

    // PrimeNG dropdown items (global)
    DROPDOWN_ITEM:           '.p-dropdown-item, .ui-dropdown-item',
    AUTOCOMPLETE_ITEM:       '.ui-autocomplete-list-item, .p-autocomplete-item, li.ui-autocomplete-item',

    // Angular form controls
    FORM_CONTROL:            '[formcontrolname]',
} as const;

/**
 * Class code display names (for dropdown selection)
 */
export const CLASS_NAMES: Record<string, string> = {
    'ALL': 'All Classes',
    'SL':  'Sleeper',
    '3A':  'Third AC',
    '2A':  'Second AC',
    '1A':  'First AC',
    'CC':  'Chair Car',
    'EC':  'Exec Chair',
    '2S':  'Second Sitting',
};

/**
 * Gender display names
 */
export const GENDER_NAMES: Record<string, string> = {
    'M': 'Male',
    'F': 'Female',
    'T': 'Transgender',
};

/**
 * IRCTC URLs
 */
export const URLS = {
    HOME:          'https://www.irctc.co.in/nget/train-search',
    LOGIN_PAGE:    'https://www.irctc.co.in/nget/train-search',
    AUTH_TOKEN:    '/authprovider/webtoken',
} as const;
