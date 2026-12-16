const secrets = require('./secrets');

const STORAGE_SCOPE = 'https://storage.azure.com/user_impersonation';
const SQL_SCOPE = 'https://database.windows.net/user_impersonation';
const SIGN_IN_SCOPES = [
  `openid profile offline_access ${STORAGE_SCOPE} ${SQL_SCOPE}`,
  `openid profile offline_access ${STORAGE_SCOPE}`,
];

const signInState = {
  ticket: 0,
  phase: 'idle',
  userCode: '',
  verificationUri: '',
  message: '',
  error: '',
};

const tokenCache = new Map();

function resetSignInState() {
  signInState.ticket += 1;
  signInState.phase = 'idle';
  signInState.userCode = '';
  signInState.verificationUri = '';
  signInState.message = '';
  signInState.error = '';
  tokenCache.clear();
}

function publicError(text) {
  return String(text || 'Azure request failed')
    .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[token]')
    .replace(/Bearer\s+\S+/gi, 'Bearer [token]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 400);
}

function httpFetch(fetchImpl) {
  const impl = fetchImpl || global.fetch;
  if (typeof impl !== 'function') throw new Error('This Versa build cannot reach Azure.');
  return impl;
}

function normalizeTenant(value) {
  const text = String(value ?? '').trim();
  if (!text) return '';
  if (!/^[A-Za-z0-9._-]+$/.test(text)) throw new Error('Enter a tenant ID from your Azure directory.');
  const guid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const domain = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;
  const alias = /^(common|organizations|consumers)$/i;
  if (!guid.test(text) && !domain.test(text) && !alias.test(text)) {
    throw new Error('Enter a tenant ID from your Azure directory.');
  }
  return text;
}

function normalizeClientId(value) {
  const text = String(value ?? '').trim();
  if (!text) return '';
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(text)) {
    throw new Error('Application (client) ID should be the GUID from your Azure app registration.');
  }
  return text;
}

function normalizeStorageAccount(value) {
  const text = String(value ?? '').trim().toLowerCase();
  if (!text) return '';
  if (!/^[a-z0-9]{3,24}$/.test(text)) throw new Error('Storage account names are 3 to 24 letters and numbers.');
  return text;
}

function normalizeContainer(value) {
  const text = String(value ?? '').trim().toLowerCase();
  if (!text) return '';
  if (text.length < 3 || text.length > 63 || text.includes('--') || !/^[a-z0-9][a-z0-9-]*[a-z0-9]$/.test(text)) {
    throw new Error('Blob container names are 3 to 63 lowercase letters, numbers, and hyphens.');
  }
  return text;
}

function sqlHost(url) {
  let host = String(url ?? '').trim();
  host = host.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
  host = host.split('/')[0].split('?')[0].split('\\')[0];
  host = host.replace(/:\d+$/, '');
  return host;
}

function isAzureSqlHost(host) {
  return /^[a-z0-9][a-z0-9.-]*\.database\.windows\.net$/i.test(String(host || ''));
}

function parseConnector(connector) {
  const text = String(connector ?? '').trim();
  if (!text) throw new Error('Enter a connector');
  let driver = '';
  let database = '';
  text.split(';').map((part) => part.trim()).filter(Boolean).forEach((part) => {
    const eq = part.indexOf('=');
    if (eq === -1) {
      if (!driver) driver = part.replace(/^\{|\}$/g, '').trim();
      return;
    }
    const key = part.slice(0, eq).trim().toLowerCase();
    const raw = part.slice(eq + 1).trim().replace(/^\{|\}$/g, '').trim();
    if (key === 'driver') driver = raw;
    if (key === 'database' || key === 'initial catalog') database = raw;
  });
  if (!driver || !/odbc|sql server/i.test(driver)) {
    throw new Error('Connector needs a SQL Server ODBC driver and a database name. Example: ODBC Driver 18 for SQL Server;Database=books');
  }
  if (!database || database.length > 128 || /[;]/.test(database)) {
    throw new Error('Connector needs a database name. Example: ODBC Driver 18 for SQL Server;Database=books');
  }
  return { driver: driver.slice(0, 200), database };
}

function planSqlConnection(input = {}) {
  const host = sqlHost(input.url ?? input.db_url ?? '');
  const port = Number(input.port);
  const connector = String(input.connector ?? '').trim();
  if (!isAzureSqlHost(host)) return { azure: false, host, port, ledger: 'sqlite' };
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Enter a port from 1 to 65535');
  const parsed = parseConnector(connector);
  return {
    azure: true,
    host,
    port,
    driver: parsed.driver,
    database: parsed.database,
    ledger: 'sqlite',
  };
}

function assertLocalBooks(filePath) {
  const path = require('path');
  if (path.basename(String(filePath || '')).toLowerCase() !== 'ledger-local.sqlite') {
    throw new Error('The open books must stay in the local SQLite file.');
  }
}

function sqlConfig({ host, port, database, driver, token }) {
  if (!token || typeof token !== 'string') throw new Error('Sign in to Azure on Settings.');
  return {
    server: host,
    authentication: {
      type: 'azure-active-directory-access-token',
      options: { token },
    },
    options: {
      port: Number(port),
      database,
      encrypt: true,
      trustServerCertificate: false,
      connectTimeout: 20000,
      requestTimeout: 20000,
      appName: String(driver || 'Versa').slice(0, 128),
    },
  };
}

function defaultSqlConnect(config) {
  const { Connection, Request } = require('tedious');
  return new Promise((resolve, reject) => {
    const connection = new Connection(config);
    let settled = false;
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { connection.close(); } catch (_) {}
      if (error) reject(error instanceof Error ? error : new Error(publicError(error && error.message)));
      else resolve(result);
    };
    const timer = setTimeout(() => finish(new Error('Azure SQL connection timed out')), 25000);
    connection.on('connect', (err) => {
      if (err) return finish(new Error(publicError(err.message)));
      let databaseName = '';
      const request = new Request('SELECT DB_NAME() AS name', (requestErr) => {
        if (requestErr) finish(new Error(publicError(requestErr.message)));
        else finish(null, { database: databaseName });
      });
      request.on('row', (columns) => {
        const value = columns && columns[0] && columns[0].value;
        if (value) databaseName = String(value);
      });
      connection.execSql(request);
    });
    connection.on('error', (err) => {
      if (!settled && err) finish(new Error(publicError(err.message)));
    });
    try {
      connection.connect();
    } catch (error) {
      finish(error);
    }
  });
}

async function connectSql({ host, port, database, driver, token, connectImpl }) {
  const config = sqlConfig({ host, port, database, driver, token });
  const open = connectImpl || defaultSqlConnect;
  const info = await open(config);
  return { database: (info && info.database) || database, server: host };
}

function allowedVerificationUrl(value) {
  try {
    const url = new URL(String(value || ''));
    const host = url.hostname.toLowerCase();
    const ok = ['microsoft.com', 'www.microsoft.com', 'login.microsoft.com', 'login.microsoftonline.com', 'microsoftonline.com']
      .some((item) => host === item || host.endsWith(`.${item}`));
    if (url.protocol !== 'https:' || !ok) return '';
    return url.toString();
  } catch (_) {
    return '';
  }
}

async function readBody(response) {
  try {
    return await response.json();
  } catch (_) {
    return {};
  }
}

function oauthMessage(payload, fallback) {
  const text = payload && (payload.error_description || payload.error || payload.message);
  return publicError(text || fallback);
}

function scopeRejected(payload) {
  const text = `${payload && payload.error ? payload.error : ''} ${payload && payload.error_description ? payload.error_description : ''}`;
  return /AADSTS70011|AADSTS28003|multiple resource/i.test(text);
}

async function requestDeviceCode({ tenant, clientId, fetchImpl }) {
  const directory = normalizeTenant(tenant);
  const application = normalizeClientId(clientId);
  if (!directory || !application) throw new Error('Enter a tenant ID and an application (client) ID.');
  const fetchFn = httpFetch(fetchImpl);
  let lastPayload = {};
  for (const scope of SIGN_IN_SCOPES) {
    const body = new URLSearchParams({ client_id: application, scope });
    if (body.has('client_secret')) throw new Error('Azure sign-in must not send a client secret.');
    const response = await fetchFn(`https://login.microsoftonline.com/${encodeURIComponent(directory)}/oauth2/v2.0/devicecode`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body,
    });
    const payload = await readBody(response);
    if (response.ok && payload.user_code && payload.device_code) {
      const verificationUri = allowedVerificationUrl(payload.verification_uri || payload.verification_url);
      if (!verificationUri) throw new Error('Azure returned an unexpected sign-in page.');
      return {
        tenant: directory,
        clientId: application,
        userCode: String(payload.user_code),
        deviceCode: String(payload.device_code),
        verificationUri,
        message: publicError(payload.message || 'Enter the code in your browser to finish Azure sign-in.'),
        interval: Number(payload.interval) || 5,
      };
    }
    lastPayload = payload;
    if (!scopeRejected(payload)) break;
  }
  throw new Error(oauthMessage(lastPayload, 'Azure sign-in could not start.'));
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function pollDeviceCode({ tenant, clientId, deviceCode, interval = 5, fetchImpl, cancelled, minWaitMs }) {
  const fetchFn = httpFetch(fetchImpl);
  let wait = minWaitMs != null ? Number(minWaitMs) : Math.max(2000, Number(interval) * 1000);
  const deadline = Date.now() + 15 * 60 * 1000;
  while (Date.now() < deadline) {
    if (cancelled && cancelled()) {
      const error = new Error('Azure sign-in cancelled.');
      error.code = 'cancelled';
      throw error;
    }
    if (wait > 0) await delay(wait);
    const body = new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      client_id: clientId,
      device_code: deviceCode,
    });
    const response = await fetchFn(`https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body,
    });
    const payload = await readBody(response);
    if (response.ok && payload.refresh_token && payload.access_token) return payload;
    const code = payload.error || '';
    if (code === 'authorization_pending') continue;
    if (code === 'slow_down') {
      wait += 5000;
      continue;
    }
    throw new Error(oauthMessage(payload, 'Azure sign-in failed.'));
  }
  throw new Error('Azure sign-in expired. Start again.');
}

function accountFromIdToken(idToken) {
  const parts = String(idToken || '').split('.');
  if (parts.length < 2) return '';
  try {
    const json = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    return String(json.preferred_username || json.upn || json.email || json.name || '').slice(0, 200);
  } catch (_) {
    return '';
  }
}

function readSession(dir, safeStorage) {
  try {
    const secret = secrets.readSecret(dir, safeStorage);
    const session = secret && secret.azure;
    if (!session || typeof session !== 'object') return null;
    if (!session.refreshToken || !session.clientId || !session.tenant) return null;
    return {
      refreshToken: String(session.refreshToken),
      clientId: String(session.clientId),
      tenant: String(session.tenant),
      account: String(session.account || ''),
    };
  } catch (_) {
    return null;
  }
}

function writeSession(dir, safeStorage, session) {
  let current = {};
  try {
    current = secrets.readSecret(dir, safeStorage) || {};
  } catch (_) {
    throw new Error('Saved sign-in could not be updated on this computer.');
  }
  secrets.writeSecret(dir, {
    ...current,
    azure: {
      refreshToken: session.refreshToken,
      tenant: session.tenant,
      clientId: session.clientId,
      account: session.account || '',
      signedInAt: session.signedInAt || new Date().toISOString(),
    },
  }, safeStorage);
}

function publicStatus(dir, safeStorage) {
  const session = readSession(dir, safeStorage);
  let phase = signInState.phase;
  if (phase === 'idle' && session) phase = 'signed_in';
  if ((phase === 'signed_in' || phase === 'idle') && !session) phase = signInState.phase === 'error' ? 'error' : 'idle';
  return {
    phase,
    signedIn: !!session && phase !== 'pending',
    account: session && phase !== 'pending' ? session.account : '',
    userCode: phase === 'pending' ? signInState.userCode : '',
    verificationUri: phase === 'pending' ? signInState.verificationUri : '',
    message: phase === 'pending' ? signInState.message : '',
    error: phase === 'error' ? signInState.error : '',
  };
}

async function beginSignIn({ tenant, clientId, dir, safeStorage, fetchImpl, minWaitMs }) {
  if (signInState.phase === 'pending') return publicStatus(dir, safeStorage);
  const device = await requestDeviceCode({ tenant, clientId, fetchImpl });
  const ticket = signInState.ticket + 1;
  signInState.ticket = ticket;
  signInState.phase = 'pending';
  signInState.userCode = device.userCode;
  signInState.verificationUri = device.verificationUri;
  signInState.message = device.message;
  signInState.error = '';
  pollDeviceCode({
    tenant: device.tenant,
    clientId: device.clientId,
    deviceCode: device.deviceCode,
    interval: device.interval,
    fetchImpl,
    minWaitMs,
    cancelled: () => ticket !== signInState.ticket,
  }).then((payload) => {
    if (ticket !== signInState.ticket) return;
    writeSession(dir, safeStorage, {
      refreshToken: payload.refresh_token,
      tenant: device.tenant,
      clientId: device.clientId,
      account: accountFromIdToken(payload.id_token),
      signedInAt: new Date().toISOString(),
    });
    tokenCache.clear();
    signInState.phase = 'signed_in';
    signInState.userCode = '';
    signInState.verificationUri = '';
    signInState.message = '';
    signInState.error = '';
  }).catch((error) => {
    if (ticket !== signInState.ticket || error.code === 'cancelled') return;
    signInState.phase = 'error';
    signInState.userCode = '';
    signInState.verificationUri = '';
    signInState.message = '';
    signInState.error = publicError(error.message);
  });
  return publicStatus(dir, safeStorage);
}

function cancelSignIn() {
  resetSignInState();
}

function signOut(dir, safeStorage) {
  resetSignInState();
  let current = null;
  try {
    current = secrets.readSecret(dir, safeStorage);
  } catch (_) {
    return;
  }
  if (!current || !current.azure) return;
  const next = { ...current };
  delete next.azure;
  secrets.writeSecret(dir, next, safeStorage);
}

async function accessToken({ dir, safeStorage, scope, tenant, clientId, fetchImpl }) {
  const session = readSession(dir, safeStorage);
  if (!session) throw new Error('Sign in to Azure on Settings.');
  if (tenant && session.tenant.toLowerCase() !== String(tenant).toLowerCase()) {
    throw new Error('Sign in again. The tenant ID changed.');
  }
  if (clientId && session.clientId.toLowerCase() !== String(clientId).toLowerCase()) {
    throw new Error('Sign in again. The application ID changed.');
  }
  const hit = tokenCache.get(scope);
  if (hit && hit.clientId === session.clientId && hit.expiresAt > Date.now() + 60000) return hit.accessToken;
  const fetchFn = httpFetch(fetchImpl);
  const body = new URLSearchParams({
    client_id: session.clientId,
    grant_type: 'refresh_token',
    refresh_token: session.refreshToken,
    scope: `${scope} offline_access`,
  });
  const response = await fetchFn(`https://login.microsoftonline.com/${encodeURIComponent(session.tenant)}/oauth2/v2.0/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
  });
  const payload = await readBody(response);
  if (!response.ok || !payload.access_token) {
    throw new Error(oauthMessage(payload, 'Azure sign-in expired. Sign in again on Settings.'));
  }
  if (payload.refresh_token) {
    writeSession(dir, safeStorage, {
      refreshToken: payload.refresh_token,
      tenant: session.tenant,
      clientId: session.clientId,
      account: session.account || accountFromIdToken(payload.id_token),
    });
  }
  const expiresAt = Date.now() + (Number(payload.expires_in) || 3000) * 1000;
  tokenCache.set(scope, { accessToken: payload.access_token, expiresAt, clientId: session.clientId });
  return payload.access_token;
}

function blobError(status, payload, action) {
  const body = typeof payload === 'string' ? payload : '';
  const message = /<Message>([^<]+)<\/Message>/i.exec(body);
  if (status === 401 || status === 403) {
    return 'Azure Blob refused the sign-in. This account needs Storage Blob Data Contributor on the container.';
  }
  if (status === 404) return 'Azure Blob container was not found. Check the storage account and container on Settings.';
  const verb = action === 'download' ? 'download' : action === 'list' ? 'list' : 'upload';
  return publicError((message && message[1]) || `Azure Blob ${verb} failed (HTTP ${status}).`);
}

function blobBaseUrl(account, container) {
  const storageAccount = normalizeStorageAccount(account);
  const blobContainer = normalizeContainer(container);
  if (!storageAccount || !blobContainer) throw new Error('Enter a storage account and a blob container.');
  return { storageAccount, blobContainer, root: `https://${storageAccount}.blob.core.windows.net/${blobContainer}` };
}

function blobObjectUrl(account, container, blobName) {
  const { root } = blobBaseUrl(account, container);
  const name = String(blobName || '');
  if (!/^versa\/[A-Za-z0-9._-]+$/.test(name)) throw new Error('Backup file name cannot be used.');
  return `${root}/${name.split('/').map(encodeURIComponent).join('/')}`;
}

async function responseText(response) {
  if (typeof response.text === 'function') return response.text();
  if (typeof response.arrayBuffer === 'function') return Buffer.from(await response.arrayBuffer()).toString('utf8');
  return '';
}

async function responseBytes(response) {
  if (typeof response.arrayBuffer === 'function') return Buffer.from(await response.arrayBuffer());
  if (Buffer.isBuffer(response.body)) return response.body;
  return Buffer.from(await responseText(response));
}

async function uploadSqliteBlob({ account, container, blobName, bytes, token, fetchImpl }) {
  const storageAccount = normalizeStorageAccount(account);
  const blobContainer = normalizeContainer(container);
  if (!storageAccount || !blobContainer) throw new Error('Enter a storage account and a blob container.');
  if (!token) throw new Error('Sign in to Azure on Settings.');
  const name = String(blobName || '');
  if (!/^versa\/[A-Za-z0-9._-]+$/.test(name)) throw new Error('Backup file name cannot be uploaded.');
  const fetchFn = httpFetch(fetchImpl);
  const url = blobObjectUrl(storageAccount, blobContainer, name);
  const response = await fetchFn(url, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${token}`,
      'x-ms-version': '2023-11-03',
      'x-ms-blob-type': 'BlockBlob',
      'content-type': 'application/octet-stream',
      'x-ms-blob-content-type': 'application/x-sqlite3',
    },
    body: bytes,
  });
  if (!response.ok) {
    const text = await responseText(response);
    throw new Error(blobError(response.status, text, 'upload'));
  }
  return { account: storageAccount, container: blobContainer, blobName: name };
}

function newestBooksBlob(names) {
  const books = (names || []).filter((name) => /^versa\/ledger-local-[A-Za-z0-9._-]+\.sqlite$/i.test(name));
  books.sort();
  return books.length ? books[books.length - 1] : '';
}

async function listSqliteBlobs({ account, container, token, fetchImpl }) {
  if (!token) throw new Error('Sign in to Azure on Settings.');
  const { storageAccount, blobContainer, root } = blobBaseUrl(account, container);
  const fetchFn = httpFetch(fetchImpl);
  const url = `${root}?restype=container&comp=list&prefix=${encodeURIComponent('versa/')}`;
  const response = await fetchFn(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      'x-ms-version': '2023-11-03',
    },
  });
  const text = await responseText(response);
  if (!response.ok) throw new Error(blobError(response.status, text, 'list'));
  const names = [];
  const pattern = /<Name>([^<]+)<\/Name>/g;
  let match = pattern.exec(text);
  while (match) {
    names.push(match[1]);
    match = pattern.exec(text);
  }
  return { account: storageAccount, container: blobContainer, names, latest: newestBooksBlob(names) };
}

async function downloadSqliteBlob({ account, container, blobName, token, fetchImpl }) {
  if (!token) throw new Error('Sign in to Azure on Settings.');
  const url = blobObjectUrl(account, container, blobName);
  const fetchFn = httpFetch(fetchImpl);
  const response = await fetchFn(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      'x-ms-version': '2023-11-03',
    },
  });
  if (!response.ok) {
    const text = await responseText(response);
    throw new Error(blobError(response.status, text, 'download'));
  }
  const bytes = await responseBytes(response);
  if (bytes.subarray(0, 15).toString() !== 'SQLite format 3') {
    throw new Error('Azure Blob did not return a SQLite books file.');
  }
  return { blobName, bytes };
}

module.exports = {
  STORAGE_SCOPE,
  SQL_SCOPE,
  normalizeTenant,
  normalizeClientId,
  normalizeStorageAccount,
  normalizeContainer,
  sqlHost,
  isAzureSqlHost,
  parseConnector,
  planSqlConnection,
  assertLocalBooks,
  sqlConfig,
  connectSql,
  allowedVerificationUrl,
  requestDeviceCode,
  pollDeviceCode,
  beginSignIn,
  cancelSignIn,
  signOut,
  publicStatus,
  accessToken,
  uploadSqliteBlob,
  listSqliteBlobs,
  downloadSqliteBlob,
  newestBooksBlob,
  resetSignInState,
  accountFromIdToken,
};
