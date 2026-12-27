// GET /api/health: uptime check. Reports which services are configured (never the values).
const { pinelabsConfigured } = require('./_lib/pinelabs');
const { mailConfigured } = require('./_lib/mail');

module.exports = function handler(req, res) {
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify({
    ok: true,
    email: mailConfigured(),
    payments: pinelabsConfigured() ? 'pinelabs-live' : false,
    time: new Date().toISOString(),
  }));
};
