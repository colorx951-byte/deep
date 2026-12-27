// Server-side Pine Labs Online client. Client ID / Secret are read from environment
// variables only and never leave the server.
const crypto = require('crypto');

// Production (live) only.
const BASE = 'https://api.pluralpay.in';
const base = () => BASE;
const clientId = () => process.env.PINELABS_CLIENT_ID || '';
const clientSecret = () => process.env.PINELABS_CLIENT_SECRET || '';

const pinelabsConfigured = () => Boolean(clientId() && clientSecret());

const headers = (token) => ({
  'Content-Type': 'application/json',
  accept: 'application/json',
  'Request-ID': crypto.randomUUID(),
  'Request-Timestamp': new Date().toISOString(),
  ...(token ? { Authorization: `Bearer ${token}` } : {}),
});

async function request(method, path, body, token) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  try {
    const res = await fetch(base() + path, {
      method, headers: headers(token), body: body ? JSON.stringify(body) : undefined, signal: ctrl.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data?.message || `Pine Labs HTTP ${res.status}`);
      err.status = res.status;
      err.code = data?.code;
      throw err;
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

// Access token cached per warm instance; refreshed 2 minutes before it expires.
let cached = null; // { token, expiresAt }
async function accessToken(force = false) {
  if (!force && cached && cached.expiresAt - Date.now() > 2 * 60 * 1000) return cached.token;
  const d = await request('POST', '/api/auth/v1/token', {
    client_id: clientId(), client_secret: clientSecret(), grant_type: 'client_credentials',
  });
  if (!d.access_token) throw new Error('Pine Labs token missing');
  const exp = Date.parse(d.expires_at || '') || Date.now() + (Number(d.expires_in) || 3600) * 1000;
  cached = { token: d.access_token, expiresAt: exp };
  return cached.token;
}

// Authenticated call; on 401 the token is refreshed once and the call retried.
async function pl(method, path, body) {
  try {
    return await request(method, path, body, await accessToken());
  } catch (err) {
    if (err.status !== 401) throw err;
    return request(method, path, body, await accessToken(true));
  }
}

// Proof that an order id was issued by this site to this browser, so the status
// endpoint can't be used to look up arbitrary orders.
function statusToken(id) {
  return crypto.createHmac('sha256', `pl-status:${clientSecret()}`).update(id).digest('hex').slice(0, 32);
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

const ORDER_ID_RE = /^v1-\d{6,20}-[a-z]{2}-[A-Za-z0-9]{4,24}$/;

// Paid only when Pine Labs reports the order PROCESSED with a PROCESSED payment
// for exactly the order amount.
function orderStatus(order) {
  const amount = Number(order?.order_amount?.value || 0);
  const payments = Array.isArray(order?.payments) ? order.payments : [];
  const ok = payments.find((p) => p.status === 'PROCESSED' && Number(p.payment_amount?.value) === amount);
  if (order?.status === 'PROCESSED' && ok && amount > 0) return { status: 'paid', payment: ok };
  if (['FAILED', 'CANCELLED'].includes(order?.status)) return { status: 'failed' };
  const last = payments[payments.length - 1];
  if (last && last.status === 'FAILED') return { status: 'failed' };
  return { status: 'pending' };
}

module.exports = { pl, pinelabsConfigured, statusToken, safeEqual, ORDER_ID_RE, orderStatus };
