// routes/queue.js
const express = require('express');
const router = express.Router();
const QRCode = require('qrcode');
const { todayStr, signDaily, verifyDaily, buildDailyUrl } = require('../services/dailyQr');

const pickup = require('../services/pickup'); // ← єдиний імпорт сервісу pickup
const Invoice = require('../models/invoice');
require('../models/pickup.addons');
const { emitToDay } = require('../realtime/pickup.io'); // ⬅️ на початку файлу імпорт


function resolveQRBases(req) {
  const env = (process.env.QR_BASES || '').split(',')
    .map(s => s.trim())
    .filter(Boolean);
  if (env.length) return env;

  // fallback — як і було
  const one = process.env.PUBLIC_BASE_URL || `${req.protocol}://${req.get('host')}`;
  return [one];
}

router.get('/qr/daily', async (req, res) => {
  const bases = resolveQRBases(req);
  const d = todayStr();
  const t = signDaily(d, process.env.DAILY_QR_SECRET || 'change-me');

  const variants = [];
  for (const base of bases) {
    const url = buildDailyUrl(base, d, t);
    const dataUrl = await QRCode.toDataURL(url);
    variants.push({ base, url, dataUrl });
  }

  // зворотня сумісність: кладемо перший варіант у корінь
  const first = variants[0] || {};
  res.json({
    ok: true,
    date: d,
    url: first.url,
    dataUrl: first.dataUrl,
    variants
  });
});

router.get('/qr/daily/view', async (req, res) => {
  const bases = resolveQRBases(req);
  const d = todayStr();
  const t = signDaily(d, process.env.DAILY_QR_SECRET || 'change-me');

  const blocks = [];
  for (const base of bases) {
    const url = buildDailyUrl(base, d, t);
    const dataUrl = await QRCode.toDataURL(url);
    blocks.push({ base, url, dataUrl });
  }

  const items = blocks.map(b => `
    <div style="border:1px solid #eee;padding:12px;border-radius:8px">
      <div><strong>BASE:</strong> ${b.base}</div>
      <div style="margin:6px 0"><a href="${b.url}">${b.url}</a></div>
      <img src="${b.dataUrl}" alt="QR" style="max-width:280px;width:100%;height:auto">
    </div>
  `).join('');

  res.send(`
    <!doctype html><html><head>
      <meta charset="utf-8">
      <title>QR na dziś (multi)</title>
      <meta name="viewport" content="width=device-width,initial-scale=1">
      <style>body{font-family:sans-serif;padding:16px} .grid{display:grid;grid-template-columns:1fr 1fr;gap:12px} @media(max-width:800px){.grid{grid-template-columns:1fr}}</style>
    </head><body>
      <h1>Dzisiejsze QR (wiele adresów)</h1>
      <p>Data: <strong>${d}</strong></p>
      <div class="grid">${items}</div>
    </body></html>
  `);
});


// GET /queue/enter?d=YYYY-MM-DD&t=SIGN
router.get('/queue/enter', async (req, res) => {
  const d = String(req.query.d || '');
  const t = String(req.query.t || '');

  if (!d || !t) {
    return res.status(400).render('error', {
      title: 'Nieprawidłowe żądanie',
      message: 'Otworzyłeś stronę bez parametrów. Zeskanuj dzisiejszy kod lub użyj /qr/daily/view.'
    });
  }

  const ok = (d === todayStr()) && verifyDaily(d, t, process.env.DAILY_QR_SECRET || 'change-me');
  if (!ok) {
    return res.status(400).render('error', {
      title: 'Nieprawidłowy kod',
      message: 'Kod wygasł lub jest uszkodzony. Zeskanuj dzisiejszy kod przy wejściu.'
    });
  }

  if (!req.user) {
    req.session.returnTo = req.originalUrl;
    return res.redirect('/login');
  }
  const created = await pickup.createTicketsForUser(req.user._id);
  await pickup.logAudit('QUEUE_JOIN', { user: req.user._id, meta: { created }, req });
  
  // 🔔 оновлюємо всім активний день (щоб людям після — оновилося "Przed Tobą czeka")
  emitToDay(pickup.dayKey(), 'queue.updated', { userId: String(req.user._id), created });
  
  return res.redirect('/queue/my');

});

router.get('/queue/my', async (req, res) => {
  if (!req.user) return res.redirect('/login');

  const summary = await pickup.userQueueSummary(req.user._id); // ❌ без createTicketsForUser
  let qrDataUrl = null;
  if (summary && summary.code) {
    qrDataUrl = await QRCode.toDataURL(summary.code);
  }

  return res.render('pickup/my-queue', {
    user: req.user,
    summary,
    qrDataUrl
  });
});
// routes/queue.js
router.get('/queue/success', (req, res) => {
  const kind = (req.query.kind === 'full') ? 'full' : 'partial';
  const delivered = Number(req.query.delivered || 0);
  const total = Number(req.query.total || 0);

  return res.render('pickup/success', {
    kind, delivered, total
  });
});


// GET /queue/my.json — JSON зведення (для живих оновлень)
router.get('/queue/my.json', async (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'UNAUTHORIZED' });

  const summary = await pickup.userQueueSummary(req.user._id);
  return res.json({ summary });
});

// GET /orders/:invoiceId/pickup-code — показати клієнтський код + QR
router.get('/orders/:invoiceId/pickup-code', async (req, res) => {
  if (!req.user) return res.redirect('/login');
  const invoice = await Invoice.findOne({ _id: req.params.invoiceId, user: req.user._id });
  if (!invoice) return res.status(404).render('error', { title: 'Nie znaleziono', message: 'Zamówienie nie istnieje.' });

  const code = pickup.ensurePickupCode(invoice);
  await invoice.save();
  const dataUrl = await QRCode.toDataURL(code);

  return res.render('pickup/pickup-code', {
    code,
    dataUrl
  });
});

module.exports = router;