// POST /api/pinelabs-webhook
// Pine Labs calls this when an order changes. The body is NOT trusted: we only take the
// order id from it, then fetch that order from Pine Labs with our own credentials and
// act only if Pine Labs itself reports it paid. A forged webhook therefore can't mark
// anything as paid; at most it triggers a harmless status lookup (rate-limited).
const { send, readRaw, clientIp, rateLimiter } = require('./_lib/http');
const { pl, pinelabsConfigured, ORDER_ID_RE, orderStatus } = require('./_lib/pinelabs');
const { notifyPaid } = require('./_lib/notify');

const limited = rateLimiter(120, 10 * 60 * 1000);

function findOrderId(evt) {
  const candidates = [evt?.data?.order_id, evt?.order_id, evt?.data?.order?.order_id, evt?.payload?.order_id];
  return candidates.find((v) => typeof v === 'string' && ORDER_ID_RE.test(v)) || null;
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return send(res, 405, { error: 'Method not allowed' }); }
  if (limited(clientIp(req))) return send(res, 429, { error: 'Too many requests' });

  let evt;
  try { evt = JSON.parse(await readRaw(req, 200000) || '{}'); } catch { return send(res, 400, { error: 'Invalid body' }); }
  const id = findOrderId(evt);
  if (!id) return send(res, 200, { ok: true, ignored: 'no-order-id' });
  if (!pinelabsConfigured()) return send(res, 503, { error: 'Not configured' });

  try {
    const order = (await pl('GET', `/api/pay/v1/orders/${id}`))?.data;
    if ((order?.purchase_details?.merchant_metadata || {}).source !== 'website') return send(res, 200, { ok: true, ignored: 'not-website-order' });
    const { status, payment } = orderStatus(order);
    console.log('[webhook] order', id, status);
    if (status === 'paid') await notifyPaid(order, payment);
    return send(res, 200, { ok: true });
  } catch (err) {
    console.error('[webhook] lookup failed:', err.status || '', err.message);
    return send(res, 502, { error: 'Lookup failed' });
  }
};
