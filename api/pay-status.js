// GET /api/pay-status?id=<pine labs order id>&t=<token>
// Returns pending / paid / failed, read from Pine Labs, never from the browser.
// Only orders issued by this site (valid token) can be checked.
//
// Limits (per warm instance):
//  - per IP: high ceiling so several customers on one network are fine.
//  - per order: enough for one customer polling every 4s, counted only after the
//    token is verified so nobody can use up another customer's allowance.
// A short cache means repeated polls don't all hit Pine Labs.
const { send, clientIp, rateLimiter } = require('./_lib/http');
const { pl, pinelabsConfigured, statusToken, safeEqual, ORDER_ID_RE, orderStatus } = require('./_lib/pinelabs');
const { notifyPaid } = require('./_lib/notify');

const ipLimited = rateLimiter(900, 10 * 60 * 1000);
const idLimited = rateLimiter(400, 30 * 60 * 1000);
const PENDING_TTL_MS = 3000;
const cache = new Map(); // id -> { status, at }

function cached(id) {
  const c = cache.get(id);
  if (!c) return null;
  if (c.status !== 'pending') return c.status;
  return Date.now() - c.at < PENDING_TTL_MS ? c.status : null;
}
function remember(id, status) {
  if (cache.size > 5000) cache.clear();
  cache.set(id, { status, at: Date.now() });
}

module.exports = async function handler(req, res) {
  if (req.method !== 'GET') { res.setHeader('Allow', 'GET'); return send(res, 405, { error: 'Method not allowed' }); }
  if (ipLimited(clientIp(req))) { res.setHeader('Retry-After', '15'); return send(res, 429, { error: 'Too many requests' }); }

  const q = new URL(req.url, 'http://local').searchParams;
  const id = q.get('id') || '';
  const token = q.get('t') || '';
  if (!ORDER_ID_RE.test(id) || !/^[a-f0-9]{32}$/.test(token)) return send(res, 400, { error: 'Invalid request' });
  if (!pinelabsConfigured()) return send(res, 503, { error: 'Not configured' });
  if (!safeEqual(statusToken(id), token)) return send(res, 403, { error: 'Forbidden' });

  const hit = cached(id);
  if (hit) return send(res, 200, { status: hit });
  if (idLimited(id)) { res.setHeader('Retry-After', '15'); return send(res, 429, { error: 'Too many requests' }); }

  try {
    const order = (await pl('GET', `/api/pay/v1/orders/${id}`))?.data;
    const { status, payment } = orderStatus(order);
    remember(id, status);
    if (status === 'paid') await notifyPaid(order, payment);
    return send(res, 200, { status });
  } catch (err) {
    console.error('[pay-status] lookup failed:', err.status || '', err.message);
    return send(res, 502, { error: 'Could not check payment status' });
  }
};
