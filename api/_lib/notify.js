// "Advance received" emails, sent once a payment has been confirmed with Pine Labs.
const { html } = require('./http');
const { sendMail, mailConfigured, INBOX } = require('./mail');

const sent = new Set(); // best-effort de-duplication per warm instance
const rupees = (paise) => `₹${(Number(paise) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`;

async function notifyPaid(order, payment) {
  if (!mailConfigured() || !order?.order_id || sent.has(order.order_id)) return;
  sent.add(order.order_id);
  if (sent.size > 2000) sent.clear();

  const m = order.purchase_details?.merchant_metadata || {};
  const amount = order.order_amount?.value;
  const rows = [
    ['Amount', rupees(amount)], ['Pine Labs Order ID', order.order_id], ['Payment ID', payment?.id],
    ['UPI RRN', payment?.acquirer_data?.rrn], ['Paid at', payment?.updated_at ? new Date(payment.updated_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : ''],
    ['Customer', m.customer_name], ['Mobile', m.customer_phone], ['Email', m.customer_email],
    ['Product', m.product], ['Reference', m.reference],
  ].filter(([, v]) => v);
  const table = `<table style="font-family:Arial,sans-serif;font-size:14px;border-collapse:collapse">${rows.map(([k, v]) => `<tr><td style="padding:5px 14px 5px 0;color:#555"><b>${html(k)}</b></td><td>${html(v)}</td></tr>`).join('')}</table>`;

  try {
    await sendMail({
      to: process.env.PAYMENT_NOTIFY_TO || INBOX,
      subject: `Advance received ${rupees(amount)} - ${m.customer_name || ''} (${m.product || 'website'})`,
      text: `Advance payment received (confirmed with Pine Labs).\n\n${rows.map(([k, v]) => `${k}: ${v}`).join('\n')}`,
      html: `<h2 style="font-family:Arial,sans-serif;color:#15803d">Advance payment received</h2><p style="font-family:Arial,sans-serif;font-size:13px;color:#555">Confirmed with Pine Labs by the server.</p>${table}`,
    });
    if (m.customer_email && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(m.customer_email)) {
      await sendMail({
        to: m.customer_email,
        subject: `Payment received - Deep Enterprises (${rupees(amount)})`,
        text: `Dear ${m.customer_name || 'Customer'},\n\nWe have received your advance payment of ${rupees(amount)} for ${m.product || 'your order'}.\nReference: ${order.order_id}\n\nOur team will contact you shortly to coordinate the order.\n\nDeep Enterprises\n+91 74590 25437`,
      }).catch((e) => console.error('[notify] customer email failed:', e.message));
    }
  } catch (err) {
    sent.delete(order.order_id); // allow a retry on the next confirmation
    console.error('[notify] email failed:', err.message);
  }
}

module.exports = { notifyPaid };
