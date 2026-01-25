const Lot = require('../models/lot');
const User = require('../models/user');
const express = require('express');
const router = express.Router();
const path = require('path');
const ejs = require('ejs');
const puppeteer = require('puppeteer');
const Invoice = require('../models/invoice');
const cookie = require('cookie');
const { URL } = require('url');


// 🔸 Показ усіх інвойсів користувача
// 🔸 Показ усіх інвойсів користувача (з пагінацією)
router.get('/', async (req, res) => {
  if (!req.user) return res.redirect('/login');

  try {
    const userId = req.user._id;

    // Параметри пагінації
    const limit = 50;
    const pageRaw = parseInt(req.query.page, 10) || 1;
    const page = Math.max(pageRaw, 1);

    // Фільтр інвойсів поточного користувача
    const filter = { user: userId };

    // Загальна кількість для пагінації
    const total = await Invoice.countDocuments(filter);
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const safePage = Math.min(page, totalPages);

    // Вибірка інвойсів з populate і сортуванням (новіші зверху)
    const invoices = await Invoice.find(filter)
      .populate({
        path: 'lot',
        select: 'title images deliveryDetails deliveryMethod currentPrice condition'
      })
      .populate({
        path: 'lots',
        select: 'title images deliveryDetails deliveryMethod currentPrice condition'
      })
      .sort({ paymentDate: -1, _id: -1 }) // якщо paymentDate порожній — стабілізує _id
      .skip((safePage - 1) * limit)
      .limit(limit)
      .lean();

    return res.render('invoices/list', {
      user: req.user,
      invoices,
      page: safePage,
      totalPages,
      total,
      limit
    });
  } catch (err) {
    console.error('❌ Błąd ładowania faktur:', err);
    return res.status(500).send('Błąd serwera');
  }
});


// 🔸 Перегляд конкретного інвойсу
router.get('/:id', async (req, res) => {
  if (!req.user) return res.redirect('/');

  try {
    const invoice = await Invoice.findById(req.params.id)
      .populate({ path: 'lot',  select: 'title images deliveryDetails deliveryMethod currentPrice condition' })
      .populate({ path: 'lots', select: 'title images deliveryDetails deliveryMethod currentPrice condition' })
      .populate('user paidDebts');

    if (!invoice || String(invoice.user._id) !== String(req.user._id)) {
      return res.status(403).send('⛔ Доступ заборонено');
    }

    return res.render('invoices/detail', {
      invoice,
      lot: invoice.lot,
      user: invoice.user,
      paidDebts: invoice.paidDebts,
      isPdf: req.query.asPdf === '1' // 🔹 додали
    });
  } catch (err) {
    console.error('❌ Błąd ładowania faktury:', err);
    res.status(500).send('Błąd serwera');
  }
});




// 🔸 Завантаження PDF-фактури (1:1 з UI; підтримка admin/user, без колонтитулів)
router.get('/:id/download', async (req, res) => {
  try {
    if (!req.user) return res.status(401).send('⛔ Unauthorized');

    const invoice = await Invoice.findById(req.params.id)
      .populate({ path: 'lot',  select: 'title images deliveryDetails deliveryMethod currentPrice condition' })
      .populate({ path: 'lots', select: 'title images deliveryDetails deliveryMethod currentPrice condition' })
      .populate('user paidDebts');

    if (!invoice) return res.status(404).send('❌ Nie znaleziono faktury');

    // 👮‍♂️ Доступ: власник або адмін
    const isAdmin = Boolean(
      req.user?.isAdmin ||
      req.user?.role === 'admin' ||
      (Array.isArray(req.user?.roles) && req.user.roles.includes('admin'))
    );
    const isOwner = Boolean(invoice.user && String(invoice.user._id) === String(req.user._id));

    if (!isOwner && !isAdmin) {
      return res.status(403).send('⛔ Brak dostępu');
    }

    // 🌐 Базовий origin
    const origin = process.env.APP_ORIGIN || `${req.protocol}://${req.get('host')}`;

    // 🧭 Визначаємо, яку сторінку друкувати: адмінську чи звичайну
    // Пріоритет: query ?context=admin | referer містить /admin/
    const preferAdmin = (req.query.context === 'admin') || /\/admin\//i.test(req.get('referer') || '');
    // Налаштуй ці шляхи під свої реальні роут-и перегляду інвойсу:
    const viewPath = preferAdmin
      ? `/admin/invoices/${invoice._id}`
      : `/invoices/${invoice._id}`;

    const viewUrl = `${origin}${viewPath}?asPdf=1`;

    // 🧭 Puppeteer
    const browser = await puppeteer.launch({
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox'],
    });
    const page = await browser.newPage();

    // 🍪 Проброс куків поточної сесії в контекст браузера Puppeteer
    if (req.headers.cookie) {
      const parsed = cookie.parse(req.headers.cookie);
      const u = new URL(origin);
      const cookies = Object.entries(parsed).map(([name, value]) => ({
        name,
        value,
        domain: u.hostname,
        path: '/',
        httpOnly: false,
        secure: u.protocol === 'https:',
      }));
      if (cookies.length) await page.setCookie(...cookies);
    }

    // Екранні стилі + повне завантаження ресурсів
    await page.emulateMediaType('screen');
    await page.goto(viewUrl, { waitUntil: 'networkidle0', timeout: 120000 });

    // 🧹 Підстраховка: приховати кнопки/панелі, які не треба в PDF (навіть якщо верстка їх не вимкнула)
    await page.addStyleTag({
      content: `
        .no-print, .print-hide, .download-pdf-btn, .admin-toolbar, .admin-actions,
        a[href$="/download"], a[href*="/invoices/"][href$="/download"] {
          display: none !important;
        }
      `
    });

    // 🖨️ PDF без колонтитулів
    const pdfBuffer = await page.pdf({
      printBackground: true,
      preferCSSPageSize: true,
      displayHeaderFooter: false, // без верх/низ колонтитулів браузера
      margin: { top: '0', right: '0', bottom: '0', left: '0' },
      // format: 'A4', // якщо не керуєте через @page
    });

    await page.close();
    await browser.close();

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename=faktura-${invoice.invoiceId || invoice._id}.pdf`);
    return res.send(pdfBuffer);
  } catch (err) {
    console.error('❌ Błąd przy generowaniu PDF:', err);
    return res.status(500).send('Błąd generowania faktury PDF');
  }
});

module.exports = router;