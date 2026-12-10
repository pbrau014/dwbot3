const DEV_IDENTITY = Object.freeze({
  name: 'DWBOT.DevTest',
  publisher: 'CN=DWBOT-DevTest',
  publisherDisplayName: 'DWBOT Development',
});

// Exact publisher-approved Partner Center identity. Development identity remains independent.
export const STORE_IDENTITY = Object.freeze({
  name: 'dwbot.dwbot',
  publisher: 'CN=05B2F5E6-AC45-4AD0-A80F-D968736A980A',
  publisherDisplayName: 'dwbot',
});
export const STORE_PRODUCT = Object.freeze({
  packageFamilyName: 'dwbot.dwbot_nm40pedy35taa',
  packageSid: 'S-1-15-2-1077123309-1296792368-1690371048-1546293788-3733080368-1882219091-3175514164',
  storeId: '9NSSNWPV16DV',
  storeUrl: 'https://apps.microsoft.com/detail/9NSSNWPV16DV',
});

export const STORE_IDENTITY_ENV = Object.freeze({
  name: 'DWBOT_MSIX_IDENTITY_NAME',
  publisher: 'DWBOT_MSIX_IDENTITY_PUBLISHER',
  publisherDisplayName: 'DWBOT_MSIX_PUBLISHER_DISPLAY_NAME',
});

const UNRESOLVED_INPUT = /\[USER-SUPPLIED:/iu;
const NON_XML_CHAR = /[^\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u;
const CONTROL_CHAR = /[\u007F-\u009F]/u;
const RESERVED_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const GUID_PUBLISHER = /^CN=[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/u;

export function assertNoUnresolvedInputs(text, label = 'Production MSIX text') {
  if (typeof text !== 'string') throw new TypeError('MSIX text must be a string.');
  if (UNRESOLVED_INPUT.test(text)) throw new Error(`${label} contains an unresolved user-supplied value.`);
}

function requireLiteral(value, field, maximumLength) {
  if (typeof value !== 'string' || value.length < 1 || value.length > maximumLength ||
      value.trim() !== value || NON_XML_CHAR.test(value) || CONTROL_CHAR.test(value)) {
    throw new Error(`${field} must be a nonempty, exact XML-safe value without surrounding whitespace.`);
  }
  assertNoUnresolvedInputs(value, field);
  return value;
}

export function resolveMsixIdentity({ mode, env = process.env } = {}) {
  if (mode === 'dev') return DEV_IDENTITY;
  if (mode !== 'prod') throw new Error('MSIX mode must be explicitly dev or prod.');
  if (!env || typeof env !== 'object' || Array.isArray(env)) throw new TypeError('MSIX environment must be an object.');
  for (const [field, variable] of Object.entries(STORE_IDENTITY_ENV)) {
    if (Object.hasOwn(env, variable) && env[variable] !== STORE_IDENTITY[field]) {
      throw new Error(variable + ' does not exactly match the locked Partner Center identity.');
    }
  }
  const name = requireLiteral(STORE_IDENTITY.name, STORE_IDENTITY_ENV.name, 50);
  const publisher = requireLiteral(STORE_IDENTITY.publisher, STORE_IDENTITY_ENV.publisher, 8192);
  const publisherDisplayName = requireLiteral(STORE_IDENTITY.publisherDisplayName, STORE_IDENTITY_ENV.publisherDisplayName, 256);
  if (!/^[A-Za-z0-9.-]{3,50}$/u.test(name) || /^\.+$/u.test(name) || RESERVED_NAME.test(name) ||
      name.toLowerCase() === DEV_IDENTITY.name.toLowerCase()) {
    throw new Error(`${STORE_IDENTITY_ENV.name} is not an eligible production package name.`);
  }
  if (!GUID_PUBLISHER.test(publisher) || publisher === 'CN=00000000-0000-0000-0000-000000000000') {
    throw new Error(`${STORE_IDENTITY_ENV.publisher} must be the exact Partner Center CN=GUID value.`);
  }
  if (/^ms-resource:/iu.test(publisherDisplayName) || publisherDisplayName === DEV_IDENTITY.publisherDisplayName) {
    throw new Error(`${STORE_IDENTITY_ENV.publisherDisplayName} must be the literal public Partner Center publisher name.`);
  }
  return Object.freeze({ name, publisher, publisherDisplayName });
}

// Keep the application's semantic version unchanged. Offset the major component
// consistently so even a 0.x.y release has a nonzero Store package major number.
export function resolveMsixPackageVersion(applicationVersion) {
  if (typeof applicationVersion !== 'string' || !/^(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})$/u.test(applicationVersion)) {
    throw new Error('MSIX requires a stable three-component application version.');
  }
  const [major, minor, patch] = applicationVersion.split('.').map(Number);
  if (major >= 65535 || minor > 65535 || patch > 65535) throw new Error('Application version exceeds the Store package version range.');
  return `${major + 1}.${minor}.${patch}.0`;
}

function escapeXml(value) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&apos;');
}

// These fragments are generated, not parsed from arbitrary XML. The final
// package still requires Windows SDK schema validation and Partner Center review.
export function renderMsixIdentity({ mode, env = process.env, applicationVersion } = {}) {
  const identity = resolveMsixIdentity({ mode, env });
  const packageVersion = resolveMsixPackageVersion(applicationVersion);
  const identityXml = `<Identity Name="${escapeXml(identity.name)}" Publisher="${escapeXml(identity.publisher)}" Version="${packageVersion}" ProcessorArchitecture="x64" />`;
  const publisherDisplayNameXml = `<PublisherDisplayName>${escapeXml(identity.publisherDisplayName)}</PublisherDisplayName>`;
  if (mode === 'prod') {
    assertNoUnresolvedInputs(identityXml, 'MSIX Identity');
    assertNoUnresolvedInputs(publisherDisplayNameXml, 'MSIX PublisherDisplayName');
  }
  return Object.freeze({ identity, packageVersion, identityXml, publisherDisplayNameXml });
}
