const addConsentListener = require('addConsentListener');
const callInWindow = require('callInWindow');
const copyFromDataLayer = require('copyFromDataLayer');
const copyFromWindow = require('copyFromWindow');
const createArgumentsQueue = require('createArgumentsQueue');
const createQueue = require('createQueue');
const getType = require('getType');
const injectScript = require('injectScript');
const isConsentGranted = require('isConsentGranted');
const JSON = require('JSON');
const localStorage = require('localStorage');
const makeInteger = require('makeInteger');
const makeNumber = require('makeNumber');
const makeString = require('makeString');
const makeTableMap = require('makeTableMap');
const Math = require('Math');
const Object = require('Object');
const sha256 = require('sha256');
const templateStorage = require('templateStorage');

// Call-once methods. They share one flag, so only the first call of either one reaches GTM.
let isTagExecutionFinished = false;

const gtmOnSuccess = () => {
  if (isTagExecutionFinished) return;
  isTagExecutionFinished = true;
  return data.gtmOnSuccess();
};

const gtmOnFailure = () => {
  if (isTagExecutionFinished) return;
  isTagExecutionFinished = true;
  return data.gtmOnFailure();
};

/*==============================================================================
==============================================================================*/

const isManualConsentDenied =
  !data.enableGoogleConsentMode && isUIConsentFieldDenied(data.consentGranted);
if (isManualConsentDenied) {
  return gtmOnSuccess();
}

const isManualOrGCMConsentGranted = data.enableGoogleConsentMode
  ? isConsentGranted('ad_storage')
  : !isManualConsentDenied;

const pixelIds = getPixelIds(data);
if (pixelIds.length === 0) {
  return gtmOnFailure();
}

// Manual: only reaches here with consent granted.
// GCM: reaches here in any case (granted or denied)
getOrCreateQueue();
if (data.enableGoogleConsentMode) {
  syncPixelConsent('ad_storage', isManualOrGCMConsentGranted);
}
sendEvent(data, isManualOrGCMConsentGranted, pixelIds);
pushEventIdToDataLayer(data);

runOnConsentGranted('ad_storage', isManualOrGCMConsentGranted, () => {
  loadSDK();
});

if (!isManualOrGCMConsentGranted) {
  // If consent is revoked, call gtmOnSuccess to avoid 'Still running' status.
  return gtmOnSuccess();
}

/*==============================================================================
  Vendor related functions
==============================================================================*/

function getOrCreateQueue() {
  const QUEUE_NAME = 'oaiq';

  const q = copyFromWindow(QUEUE_NAME);
  if (getType(q) === 'function') return q;

  return createArgumentsQueue(QUEUE_NAME, QUEUE_NAME + '.q');
}

function getPixelIds(data) {
  const pixelIds = getType(data.pixelId) === 'string' ? data.pixelId.split(',') : data.pixelId;
  if (getType(pixelIds) !== 'array') return [];

  return pixelIds.map((p) => makeString(p).trim()).filter((p) => p);
}

function sendEvent(data, isManualOrGCMConsentGranted, pixelIds) {
  getUserData(data, isManualOrGCMConsentGranted, (userData) => {
    const initData = {
      debug: data.debugEnabled
    };
    if (objHasProps(userData)) initData.user = userData;

    runOnConsentGranted('ad_storage', isManualOrGCMConsentGranted, () => {
      const queue = getOrCreateQueue();
      pixelIds.forEach((pixelId) => {
        queue('init', assign({ pixelId: pixelId }, initData));
      });
    });

    const eventNameInfo = getEventNameInfo(data);
    const eventName = eventNameInfo.eventName;
    const eventParameters = getEventParameters(data, eventName);
    const supplementaryData = {
      event_id: data.eventId ? makeString(data.eventId) : undefined,
      opt_out: data.optOut === true || data.optOut === false ? data.optOut : false
    };
    if (eventName === 'custom') supplementaryData.custom_event_name = eventNameInfo.customEventName;
    runOnConsentGranted('ad_storage', isManualOrGCMConsentGranted, () => {
      const queue = getOrCreateQueue();
      pixelIds.forEach((pixelId) => {
        queue('measureSingle', pixelId, eventName, eventParameters, supplementaryData);
      });
    });
  });
}

function getEventNameInfo(data) {
  const STANDARD_EVENT_NAMES = [
    'page_viewed',
    'appointment_scheduled',
    'checkout_started',
    'contents_viewed',
    'items_added',
    'lead_created',
    'order_created',
    'registration_completed',
    'subscription_created',
    'trial_started'
  ];

  const toEventNameInfo = (eventName) => {
    return STANDARD_EVENT_NAMES.indexOf(eventName) !== -1
      ? { eventName: eventName }
      : { eventName: 'custom', customEventName: eventName };
  };

  if (data.eventNameSetupMethod === 'inherit') {
    const eventName = copyFromDataLayer('event');

    const ga4ToOpenAIEventName = {
      page_view: 'page_viewed',
      'gtm.init': 'page_viewed',
      'gtm.js': 'page_viewed',
      'gtm.historyChange': 'page_viewed',
      'gtm.dom': 'page_viewed',
      add_to_cart: 'items_added',
      sign_up: 'registration_completed',
      begin_checkout: 'checkout_started',
      generate_lead: 'lead_created',
      purchase: 'order_created',
      view_item: 'contents_viewed',

      page_view_stape: 'page_viewed',
      add_to_cart_stape: 'items_added',
      sign_up_stape: 'registration_completed',
      begin_checkout_stape: 'checkout_started',
      purchase_stape: 'order_created',
      view_item_stape: 'contents_viewed',

      'gtm4wp.addProductToCartEEC': 'items_added',
      'gtm4wp.productClickEEC': 'contents_viewed',
      'gtm4wp.checkoutStepEEC': 'checkout_started',
      'gtm4wp.orderCompletedEEC': 'order_created'
    };

    return toEventNameInfo(ga4ToOpenAIEventName[eventName] || eventName);
  }

  return toEventNameInfo(
    data.eventName === 'standard' ? data.eventNameStandard : data.eventNameCustom
  );
}

function getUserData(data, isManualOrGCMConsentGranted, onDone) {
  if (!data.enableAdvancedMatching) {
    onDone();
    return;
  }

  let userData = {};

  if (data.enableEventUserDataEnhancement) {
    userData = getEventUserDataEnhancement(isManualOrGCMConsentGranted);
  }

  if (data.enableDataLayerMapping) {
    const userDataFromDataLayer = copyFromDataLayerWithVersion('user_data');
    // The External ID can also be a top-level key, so the mapping runs without user_data too.
    addUserData(
      userData,
      getType(userDataFromDataLayer) === 'object' ? userDataFromDataLayer : {},
      true
    );
  }

  if (getType(data.userDataFromVariable) === 'object') {
    addUserData(userData, data.userDataFromVariable, false);
  }

  if (data.userDataList && data.userDataList.length) {
    assign(userData, makeTableMap(data.userDataList, 'name', 'value'));
  }

  if (objIsEmptyOrContainsOnlyFalsyValues(userData)) {
    onDone();
    return;
  }

  hashDataIfNeeded(userData, (hashedUserData) => {
    if (data.enableEventUserDataEnhancement) {
      storeEventUserDataEnhancement(isManualOrGCMConsentGranted, hashedUserData);
    }
    onDone(hashedUserData);
  });
}

function hashDataIfNeeded(userData, onDone) {
  const hashableKeys = [
    'email_sha256',
    'external_id_sha256',
    'phone_number_sha256',
    'first_name_sha256',
    'last_name_sha256'
  ];
  const fieldsToHash = {};

  hashableKeys.forEach((key) => {
    if (userData[key] && !isHashed(userData[key])) {
      fieldsToHash[key] = userData[key];
    }
  });

  if (!objHasProps(fieldsToHash)) {
    onDone(userData);
    return;
  }

  hashUserDataFields(fieldsToHash, (hashedFields) => {
    assign(userData, hashedFields);
    onDone(userData);
  });
}

function getEventParametersType(eventName) {
  const eventParametersTypeMap = {
    custom: 'custom',
    checkout_started: 'contents',
    contents_viewed: 'contents',
    items_added: 'contents',
    order_created: 'contents',
    page_viewed: 'contents',
    appointment_scheduled: 'customer_action',
    lead_created: 'customer_action',
    registration_completed: 'customer_action',
    subscription_created: 'plan_enrollment',
    trial_started: 'plan_enrollment'
  };

  return eventParametersTypeMap[eventName];
}

function getEventParameters(data, eventName) {
  const eventParameters = {
    type: getEventParametersType(eventName)
  };

  if (data.enableDataLayerMapping) {
    let ecommerceObjFromDataLayer = copyFromDataLayerWithVersion('ecommerce');
    if (getType(ecommerceObjFromDataLayer) !== 'object') {
      ecommerceObjFromDataLayer = {};
    }

    addGA4EventParameters(eventParameters, ecommerceObjFromDataLayer);

    if (!eventParameters.contents) {
      addUAEventParameters(eventName, eventParameters, ecommerceObjFromDataLayer);
    }
  }

  if (getType(data.eventParametersFromVariable) === 'object') {
    assign(eventParameters, data.eventParametersFromVariable);
  }

  if (data.eventParametersList && data.eventParametersList.length) {
    const eventParametersFromList = makeTableMap(data.eventParametersList, 'name', 'value');
    if (eventParametersFromList.hasOwnProperty('amount_regular_unit')) {
      if (!eventParametersFromList.hasOwnProperty('amount')) {
        eventParametersFromList.amount = convertCurrencyValueToMinorUnit(
          eventParametersFromList.amount_regular_unit,
          eventParametersFromList.currency || eventParameters.currency
        );
      }

      Object.delete(eventParametersFromList, 'amount_regular_unit');
    }
    assign(eventParameters, eventParametersFromList);
  }

  return eventParameters;
}

function getEventUserDataEnhancement(isManualOrGCMConsentGranted) {
  if (!isManualOrGCMConsentGranted || !localStorage) return {};

  const gtmeec = localStorage.getItem('gtmeec-oa');
  if (gtmeec) {
    const gtmeecParsed = JSON.parse(gtmeec);
    if (getType(gtmeecParsed) === 'object') return gtmeecParsed;
  }

  return {};
}

function normalizeBasedOnSchemaKey(schemaKey, identifier) {
  if (schemaKey === 'email_sha256') return normalizeEmail(identifier);
  else if (schemaKey === 'external_id_sha256') return trim(identifier);
  else if (schemaKey === 'phone_number_sha256') return normalizePhone(identifier);
  else if (schemaKey === 'first_name_sha256' || schemaKey === 'last_name_sha256')
    return normalizeName(identifier);
  else return identifier;
}

function hashUserDataFields(userData, onDone) {
  const canUseHashSync = getType(copyFromWindow('dataTag256')) === 'function';
  const userDataHashed = {};
  const fieldsNormalized = {};

  Object.keys(userData).forEach((fieldName) => {
    const value = userData[fieldName];
    if (value === undefined || value === null || value === '') return;
    if (isHashed(value)) {
      userDataHashed[fieldName] = value;
      return;
    }
    fieldsNormalized[fieldName] = makeString(normalizeBasedOnSchemaKey(fieldName, value));
  });

  const fieldNamesToHash = Object.keys(fieldsNormalized);

  if (canUseHashSync) {
    fieldNamesToHash.forEach((fieldName) => {
      userDataHashed[fieldName] = callInWindow('dataTag256', fieldsNormalized[fieldName], 'HEX');
    });
    onDone(userDataHashed);
    return;
  } else {
    let pendingHashes = fieldNamesToHash.length;

    if (pendingHashes === 0) {
      onDone(userDataHashed);
      return;
    }

    fieldNamesToHash.forEach((fieldName) => {
      sha256(
        fieldsNormalized[fieldName],
        (digest) => {
          userDataHashed[fieldName] = digest;
          if (--pendingHashes === 0) onDone(userDataHashed);
        },
        () => {
          userDataHashed[fieldName] = undefined;
          if (--pendingHashes === 0) onDone(userDataHashed);
        },
        { outputEncoding: 'hex' }
      );
    });
  }
}

function storeUserDataInLocalStorage(userData) {
  if (!localStorage || !objHasProps(userData)) return;

  const gtmeec = JSON.stringify(userData);
  localStorage.setItem('gtmeec-oa', gtmeec);
}

function storeEventUserDataEnhancement(isManualOrGCMConsentGranted, userData) {
  if (!isManualOrGCMConsentGranted || !localStorage || !objHasProps(userData)) return;
  storeUserDataInLocalStorage(userData);
}

function pushEventIdToDataLayer(data) {
  if (!data.pushEventIdToDataLayer) return;

  const dataLayerQueueName = data.eventIdDataLayerVariableName || 'dataLayer';
  const dataLayerPush = createQueue(dataLayerQueueName);
  dataLayerPush({
    eventId: data.eventId,
    event: data.eventIdDataLayerEventName || 'openAIPixelDataLayerPush'
  });
}

function addUserData(userData, userDataFrom, useDL) {
  let email =
    userDataFrom.email ||
    userDataFrom.email_address ||
    userDataFrom.em ||
    userDataFrom.sha256_email_address ||
    userDataFrom.email_sha256;
  const emailType = getType(email);
  if (emailType === 'array' || emailType === 'object') email = email[0];
  if (email) userData.email_sha256 = email;

  const externalId =
    userDataFrom.external_id ||
    userDataFrom.user_id ||
    userDataFrom.userId ||
    (useDL
      ? copyFromDataLayerWithVersion('external_id') ||
        copyFromDataLayerWithVersion('user_id') ||
        copyFromDataLayerWithVersion('userId') ||
        undefined
      : undefined);
  if (externalId) userData.external_id_sha256 = externalId;

  const phone = userDataFrom.phone_number || userDataFrom.phone || userDataFrom.ph;
  if (phone) userData.phone_number_sha256 = phone;

  const firstName = userDataFrom.first_name || userDataFrom.firstName || userDataFrom.fn;
  if (firstName) userData.first_name_sha256 = firstName;

  const lastName = userDataFrom.last_name || userDataFrom.lastName || userDataFrom.ln;
  if (lastName) userData.last_name_sha256 = lastName;

  const city =
    userDataFrom.city ||
    userDataFrom.ct ||
    (userDataFrom.address && userDataFrom.address.city ? userDataFrom.address.city : undefined) ||
    (userDataFrom.address && userDataFrom.address[0] && userDataFrom.address[0].city
      ? userDataFrom.address[0].city
      : undefined);
  if (city) userData.city = city;

  const zip =
    userDataFrom.zip ||
    userDataFrom.postal_code ||
    userDataFrom.zp ||
    (userDataFrom.address && userDataFrom.address.postal_code
      ? userDataFrom.address.postal_code
      : undefined) ||
    (userDataFrom.address && userDataFrom.address[0] && userDataFrom.address[0].postal_code
      ? userDataFrom.address[0].postal_code
      : undefined) ||
    (userDataFrom.address && userDataFrom.address.zip ? userDataFrom.address.zip : undefined) ||
    (userDataFrom.address && userDataFrom.address[0] && userDataFrom.address[0].zip
      ? userDataFrom.address[0].zip
      : undefined);
  if (zip) userData.zip_code = zip;

  const country =
    userDataFrom.country ||
    (userDataFrom.address && userDataFrom.address.country
      ? userDataFrom.address.country
      : undefined) ||
    (userDataFrom.address && userDataFrom.address[0] && userDataFrom.address[0].country
      ? userDataFrom.address[0].country
      : undefined);
  if (country) userData.country = country;

  const region =
    userDataFrom.region ||
    userDataFrom.state ||
    userDataFrom.st ||
    (userDataFrom.address && userDataFrom.address.region ? userDataFrom.address.region : undefined) ||
    (userDataFrom.address && userDataFrom.address[0] && userDataFrom.address[0].region
      ? userDataFrom.address[0].region
      : undefined) ||
    (userDataFrom.address && userDataFrom.address.state ? userDataFrom.address.state : undefined) ||
    (userDataFrom.address && userDataFrom.address[0] && userDataFrom.address[0].state
      ? userDataFrom.address[0].state
      : undefined);
  if (region) userData.region = region;

  return userData;
}

function addUAEventParameters(eventName, eventParameters, ecommerce) {
  const eventActionMap = {
    contents_viewed: 'detail',
    items_added: 'add',
    checkout_started: 'checkout',
    order_created: 'purchase'
  };

  const action = eventActionMap[eventName];
  if (action) {
    const hasActionObject = getType(ecommerce[action]) === 'object';
    const hasActionFieldObject =
      hasActionObject && getType(ecommerce[action].actionField) === 'object';
    let valueFromItems = 0;

    const currency = eventParameters.currency || ecommerce.currencyCode;
    if (currency) eventParameters.currency = currency;

    if (
      hasActionObject &&
      getType(ecommerce[action].products) === 'array' &&
      ecommerce[action].products.length
    ) {
      eventParameters.contents = [];

      ecommerce[action].products.forEach((d) => {
        const content = {
          content_type: 'product'
        };
        if (d.id) content.id = makeString(d.id);
        content.quantity = makeInteger(d.quantity) || 1;
        if (d.price) {
          // It considers the value from data layer is in regular unit.
          const price = convertCurrencyValueToMinorUnit(d.price, eventParameters.currency);
          valueFromItems += content.quantity ? content.quantity * price : price;
          content.amount = price;
        }
        if (d.name) content.name = makeString(d.name);

        eventParameters.contents.push(content);
      });
    }

    const amountFromDataLayer =
      hasActionFieldObject && ecommerce[action].actionField.revenue
        ? ecommerce[action].actionField.revenue
        : undefined;
    // It considers the value from data layer is in regular unit.
    if (amountFromDataLayer) {
      eventParameters.amount = convertCurrencyValueToMinorUnit(
        amountFromDataLayer,
        eventParameters.currency
      );
    } else if (valueFromItems) {
      // Already converted to minor unit.
      eventParameters.amount = valueFromItems;
    }
  }

  return eventParameters;
}

function addGA4EventParameters(eventParameters, ecommerce) {
  const items = copyFromDataLayerWithVersion('items') || ecommerce.items;
  let valueFromItems = 0;
  let currency =
    eventParameters.currency || ecommerce.currency || copyFromDataLayerWithVersion('currency');

  if (getType(items) === 'array' && items.length) {
    eventParameters.contents = [];
    if (!currency && items[0].currency) currency = items[0].currency;

    items.forEach((d) => {
      const content = {
        content_type: 'product'
      };
      if (d.item_id) content.id = makeString(d.item_id);
      content.quantity = makeInteger(d.quantity) || 1;
      if (d.price) {
        // It considers the value from data layer is in regular unit.
        const price = convertCurrencyValueToMinorUnit(d.price, currency);
        valueFromItems += content.quantity ? content.quantity * price : price;
        content.amount = price;
      }
      if (d.item_name) content.name = makeString(d.item_name);

      eventParameters.contents.push(content);
    });
  }

  if (currency) eventParameters.currency = currency;

  const amountFromDataLayer = ecommerce.value || copyFromDataLayerWithVersion('value');
  // It considers the value from data layer is in regular unit.
  if (amountFromDataLayer) {
    eventParameters.amount = convertCurrencyValueToMinorUnit(
      amountFromDataLayer,
      eventParameters.currency
    );
  } else if (valueFromItems) {
    // Already converted to minor unit.
    eventParameters.amount = valueFromItems;
  }

  return eventParameters;
}

function getConsentCallbacksKey(consentType) {
  return 'oa_consent_callbacks_' + consentType;
}

function runOnConsentGranted(consentType, isManualOrGCMConsentGranted, callback) {
  if (isManualOrGCMConsentGranted) {
    callback();
    return;
  }

  if (!data.enableGoogleConsentMode) return;

  // User data is hashed asynchronously, so consent may have been granted since the tag was fired.
  // The listener may have already run then, and a callback stored now would wait for the next grant.
  if (isConsentGranted(consentType)) {
    updatePixelConsent(true);
    callback();
    return;
  }

  const callbacksKey = getConsentCallbacksKey(consentType);
  const queuedCallbacks = templateStorage.getItem(callbacksKey) || [];
  queuedCallbacks.push(callback);
  templateStorage.setItem(callbacksKey, queuedCallbacks);
}

// Mirrors the Google Consent Mode state into the pixel's own consent state, on this and on later changes.
function syncPixelConsent(consentType, isGranted) {
  updatePixelConsent(isGranted);

  const listenerAddedKey = 'oa_consent_listener_added_' + consentType;
  if (templateStorage.getItem(listenerAddedKey)) return;
  templateStorage.setItem(listenerAddedKey, true);

  addConsentListener(consentType, (type, granted) => {
    if (type !== consentType) return;

    // Must reach the pixel before the queued events, otherwise a stored refusal drops them.
    updatePixelConsent(granted);
    if (!granted) return;

    const callbacksKey = getConsentCallbacksKey(consentType);
    const queuedCallbacks = templateStorage.getItem(callbacksKey) || [];
    templateStorage.setItem(callbacksKey, []);
    queuedCallbacks.forEach((cb) => cb());
  });
}

// Only changes are sent. A denial is sent only after a grant: before one, the SDK is not loaded, and
// a queued denial would delete the click ID of a visitor who grants consent later on the page.
function updatePixelConsent(isGranted) {
  const pixelConsentKey = 'oa_pixel_consent_granted';
  const wasGranted = templateStorage.getItem(pixelConsentKey) === true;
  if (wasGranted === isGranted) return;

  templateStorage.setItem(pixelConsentKey, isGranted);
  const queue = getOrCreateQueue();
  queue('consent', isGranted);
}

function loadSDK() {
  injectScript(
    'https://bzrcdn.openai.com/sdk/oaiq.min.js',
    gtmOnSuccess,
    gtmOnFailure,
    'openaiPixel'
  );
}

/*==============================================================================
  Helpers
==============================================================================*/

function isUIConsentFieldDenied(field) {
  return [false, 'false', 0, '0', 'denied'].indexOf(field) !== -1;
}

function assign(target, source) {
  if (!source) return target;
  Object.keys(source).forEach((key) => {
    target[key] = source[key];
  });
  return target;
}

function objHasProps(obj) {
  return getType(obj) === 'object' && Object.keys(obj).length > 0;
}

function objIsEmptyOrContainsOnlyFalsyValues(obj) {
  if (getType(obj) !== 'object') return;
  const objValues = Object.values(obj);
  if (objValues.length === 0 || objValues.every((v) => !v)) return true;
}

function isHashed(value) {
  if (!value) return false;
  return makeString(value).match('^[A-Fa-f0-9]{64}$') !== null;
}

function normalizeEmail(email) {
  if (!email) return;
  return removeWhiteSpace(makeString(email)).toLowerCase();
}

function removeWhiteSpace(input) {
  if (!input) return;
  return makeString(input).split(' ').join('');
}

function normalizePhone(phone) {
  if (!phone) return;
  let value = makeString(phone);
  [' ', '\t', '\n', '(', ')', '.', '-'].forEach((char) => {
    value = value.split(char).join('');
  });
  if (value.charAt(0) === '+') value = value.substring(1);
  while (value.length && value.charAt(0) === '0') value = value.substring(1);
  return value;
}

function normalizeName(name) {
  if (!name) return;
  // ASCII whitespace and punctuation to strip; non-ASCII characters are preserved.
  const charsToStrip = [
    ' ', '\t', '\n', '\r',
    '!', '"', '#', '$', '%', '&', "'", '(', ')', '*', '+', ',', '-', '.', '/',
    ':', ';', '<', '=', '>', '?', '@', '[', '\\', ']', '^', '_', '`', '{', '|', '}', '~'
  ];
  let value = makeString(name).toLowerCase();
  charsToStrip.forEach((char) => {
    value = value.split(char).join('');
  });
  return value;
}

function trim(input) {
  if (!input) return;
  return makeString(input).trim();
}

function copyFromDataLayerWithVersion(key) {
  const dataLayerVersion = data.enableMostRecentDataLayerEventOnly ? 1 : 2;
  return copyFromDataLayer(key, dataLayerVersion);
}

function roundValue(value) {
  if (!value) return value;
  return Math.round(makeNumber(value) * 100) / 100;
}

function convertCurrencyValueToMinorUnit(value, currency) {
  if (!value) return value;

  // prettier-ignore
  const zeroDecimalCurrencies = [
    'BIF', 'CLP', 'DJF', 'GNF', 'IDR', 'ISK',
    'JPY', 'KMF', 'KRW', 'MGA', 'PYG', 'RWF',
    'UGX', 'VND', 'VUV', 'XAF', 'XOF', 'XPF'
  ];
  const threeDecimalCurrencies = ['BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND'];
  const upperCurrency = currency ? makeString(currency).toUpperCase() : '';

  let multiplier = 100; // default: 2 decimal places (BRL, USD, EUR, GBP, etc.)
  if (zeroDecimalCurrencies.indexOf(upperCurrency) !== -1) multiplier = 1;
  else if (threeDecimalCurrencies.indexOf(upperCurrency) !== -1) multiplier = 1000;

  return makeInteger(roundValue(value * multiplier));
}
