// POST /api/pay-upi
// Creates a Pine Labs order for the advance and a UPI Intent payment against it.
// Returns the gateway-issued upi:// link (app buttons on phones) and a QR image of the
// same link (computers). The amount is fixed here on the server and checked against
// the link Pine Labs returns.
const crypto = require('crypto');
const QRCode = require('qrcode');
const { send, readJson, sameOrigin, clientIp, rateLimiter } = require('./_lib/http');
const { pl, pinelabsConfigured, statusToken } = require('./_lib/pinelabs');
const { parsePayment, paymentNotes } = require('./_lib/validate');

const ipLimited = rateLimiter(20, 10 * 60 * 1000);
const phoneLimited = rateLimiter(5, 10 * 60 * 1000);
const WINDOW_MIN = Math.max(5, Number(process.env.PAY_QR_EXPIRY_MIN || 15));
const SITE_URL = process.env.SITE_URL || 'https://www.deepenterprises.world';

// Same payment, opened directly in a specific app.
function appLinks(upi) {
  const q = upi.slice('upi://pay?'.length);
  return {
    upi,
    gpay: `tez://upi/pay?${q}`,
    phonepe: `phonepe://pay?${q}`,
    paytm: `paytmmp://pay?${q}`,
  };
}

// The link must be a UPI pay link for exactly our amount, in INR, to a payee.
function checkLink(link, paise) {
  if (typeof link !== 'string' || !link.startsWith('upi://pay?')) return false;
  const p = new URLSearchParams(link.slice('upi://pay?'.length));
  return Boolean(p.get('pa')) && p.get('cu') === 'INR' && p.get('am') === (paise / 100).toFixed(2) && Boolean(p.get('tr'));
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return send(res, 405, { error: 'Method not allowed' }); }
  if (!sameOrigin(req)) return send(res, 403, { error: 'Forbidden' });

  let b;
  try { b = await readJson(req); } catch { return send(res, 400, { error: 'Invalid request' }); }
  const { error, data: d } = parsePayment(b);
  if (error) return send(res, 400, { error });

  if (!pinelabsConfigured()) {
    console.error('[pay-upi] PINELABS_CLIENT_ID / PINELABS_CLIENT_SECRET not configured');
    return send(res, 503, { error: 'Online payment is not available right now. Please call us.' });
  }
  if (ipLimited(clientIp(req)) || phoneLimited(d.phone)) {
    res.setHeader('Retry-After', '120');
    return send(res, 429, { error: 'Too many payment attempts. Please wait a few minutes or call us.' });
  }

  const [first, ...rest] = d.name.split(/\s+/);
  const customer = { first_name: first.slice(0, 50), last_name: (rest.join(' ') || '-').slice(0, 50), mobile_number: d.phone, country_code: '91' };
  if (d.email && d.email.length <= 50) customer.email_id = d.email;
  const metadata = Object.fromEntries(Object.entries(paymentNotes(d)).map(([k, v]) => [k, String(v || '').slice(0, 256)]));

  try {
    const created = await pl('POST', '/api/pay/v1/orders', {
      merchant_order_reference: `web-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`,
      order_amount: { value: d.paise, currency: 'INR' },
      pre_auth: false,
      allowed_payment_methods: ['UPI'],
      notes: 'Advance payment',
      callback_url: `${SITE_URL}/products.html`,
      purchase_details: { customer, merchant_metadata: metadata },
    });
    const orderId = created?.data?.order_id;
    if (!orderId || Number(created.data.order_amount?.value) !== d.paise) throw new Error('Unexpected order response');

    const paid = await pl('POST', `/api/pay/v1/orders/${orderId}/payments`, {
      payments: [{
        merchant_payment_reference: crypto.randomUUID(),
        payment_method: 'UPI',
        payment_amount: { value: d.paise, currency: 'INR' },
        payment_option: { upi_details: { txn_mode: 'INTENT' } },
      }],
    });
    const link = paid?.data?.challenge_url;
    if (!checkLink(link, d.paise)) {
      console.error('[pay-upi] unexpected challenge_url for', orderId);
      throw new Error('Unexpected payment response');
    }

    const qr = await QRCode.toDataURL(link, { errorCorrectionLevel: 'M', margin: 1, width: 360 });
    return send(res, 201, {
      id: orderId,
      token: statusToken(orderId),
      amount: d.paise,
      links: appLinks(link),
      qr,
      closeBy: Math.floor(Date.now() / 1000) + WINDOW_MIN * 60,
    });
  } catch (err) {
    console.error('[pay-upi] failed:', err.status || '', err.code || '', err.message);
    return send(res, 502, { error: 'Could not start the payment right now. Please try again or call us.' });
  }
};
