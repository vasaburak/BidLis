const express = require('express');
const router = express.Router();
const multer = require('multer');
const path = require('path');
const Lot = require('../models/lot');
const Invoice = require('../models/invoice');
const mongoose = require('mongoose');
const ensureRole = require('./middleware/ensureRole');
const Receipt = require('../models/Receipt'); // якщо ще не доданий
const PDFDocument = require('pdfkit');
const fs = require('fs');
const User = require('../models/user');
const { sendEmail } = require('../utils/mail/mailer');


const {
  sendOrderShippedNotification,
  sendReadyForPickupNotification
} = require('../utils/mail/events');



// safe Inventory attach (працює і коли модель уже скомпільована)
let Inventory;
try { Inventory = mongoose.model('Inventory'); }
catch (_) {
  try { Inventory = require('../models/Inventory'); }  // слідкуй за регістром назви файлу
  catch (e) { Inventory = null; }
}

// При POST – якщо немає lastSection, беремо з referer (query.section) як fallback
router.use((req, res, next) => {
  if (req.method === 'POST' && !req.session.lastSection) {
    try {
      const ref = new URL(req.headers.referer);
      const sectionFromRef = ref.searchParams.get('section');
      if (sectionFromRef) {
        req.session.lastSection = sectionFromRef;
      }
    } catch(_) {}
  }
  next();
});

function stampSectionDate(lot, key, { overwrite = false } = {}) {
  if (!lot || !key) return;
  lot.sectionDates = lot.sectionDates || {};
  if (overwrite || !lot.sectionDates[key]) {
    lot.sectionDates[key] = new Date();
    lot.markModified('sectionDates');
  }
}
const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, 'public/uploads/');
  },
  filename: function (req, file, cb) {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
    cb(null, uniqueSuffix + path.extname(file.originalname));
  }
});
const upload = multer({ storage });

function isLoggedIn(req, res, next) {
  if (req.user) return next();

  const isAjax =
    req.xhr ||
    req.get('X-Requested-With') === 'XMLHttpRequest' ||
    (req.headers.accept && req.headers.accept.includes('text/html'));

  if (isAjax) {
    return res.status(401).send('Unauthorized');
  }
  return res.redirect('/login');
}

function isAdmin(req, res, next) {
  if (req.user && req.user.isAdmin) return next();

  const isAjax =
    req.xhr ||
    req.get('X-Requested-With') === 'XMLHttpRequest' ||
    (req.headers.accept && req.headers.accept.includes('text/html') && req.headers['sec-fetch-mode'] === 'cors');

  if (isAjax) {
    return res.status(401).send('Unauthorized');
  }

  if (req.headers.accept && req.headers.accept.includes('application/json')) {
    return res.status(403).json({ error: 'Brak dostępu' });
  }

  return res.redirect('/unauthorized');
}

// ==== BULK DELETE (safe for debts) ====
// ⚠️ Переконайся, що назва файлу моделі боргів співпадає по регістру:
// якщо файл ../models/debt.js — зміни на require('../models/debt')
const Debt = require('../models/Debt');

async function bulkDeleteHandler(req, res) {
  try {
    // 1) Розбір списку id
    let ids = [];
    if (typeof req.body.lotIds === 'string' && req.body.lotIds.trim()) {
      try { ids = JSON.parse(req.body.lotIds); }
      catch { ids = req.body.lotIds.split(',').map(s => s.trim()).filter(Boolean); }
    }
    ids = Array.isArray(ids) ? ids : [];
    ids = ids.filter(id => mongoose.Types.ObjectId.isValid(id));

    if (ids.length === 0) {
      req.session.error = 'Nie wybrano licytacji do usunięcia.';
      return res.redirect('/admin/lots?section=' + (req.session.lastSection || 'published'));  
      }

    // 2) Визначаємо, які лоти заблоковані активними боргами
    const debtLotIds = await Debt.distinct('lotId', {
      lotId: { $in: ids.map(id => new mongoose.Types.ObjectId(id)) },
      status: { $in: ['unpaid', 'open', 'pending'] }
    });
    const hasDebt = new Set(debtLotIds.map(String));

    const deletableIds = ids.filter(id => !hasDebt.has(id));   // ✅ було відсутнє — причина падіння
    const blockedIds   = ids.filter(id =>  hasDebt.has(id));
    if (deletableIds.length === 0) {
      req.session.error = 'Wybrane licytacje mają aktywne zobowiązania — usuwanie wstrzymane.';
      return res.redirect('/admin/lots?section=' + (req.session.lastSection || 'published'));
        }

    // 3) Видаляємо без транзакцій (працює і на single-node MongoDB)
    await Lot.deleteMany({ _id: { $in: deletableIds } });
    await Invoice.deleteMany({ lot: { $in: deletableIds } });
    // Борги НЕ чіпаємо — зберігаємо інтегриті

    // 4) Фідбек
    let msg = `Usunięto ${deletableIds.length} licytacji.`;
    if (blockedIds.length > 0) {
      msg +=  `Pominięto ${blockedIds.length} z aktywnymi zobowiązaniami.`;
      req.session.error = 'Część pozycji nie usunięto z powodu aktywnych długów.';
    }
    req.session.success = msg;
    return res.redirect('/admin/lots?section=' + (req.session.lastSection || 'published'));

} catch (err) {
  console.error('Błąd przy masowym usuwaniu:', err);
  req.session.error = 'Wystąpił błąd podczas masowego usuwania.';
 return res.redirect('/admin/lots?section=' + (req.session.lastSection || 'published'));
}
}

// Реєструємо обидва шляхи — покриває будь-який mounting
router.post('/lots/bulk-delete', isLoggedIn, isAdmin, bulkDeleteHandler);
router.post('/admin/lots/bulk-delete', isLoggedIn, isAdmin, bulkDeleteHandler);

async function handleMarkCollected(req, res) {
  try {
    const lot = await Lot.findById(req.params.id);
    if (!lot) 
    return res.redirect('/admin/lots?section=' + (req.session.lastSection || 'picked_up'));

    // Позначаємо як забраний (pickup flow)
    lot.isCollected = true;
    lot.orderStatus = 'collected';
    stampSectionDate(lot, 'picked_up');
    await lot.save();

    req.session.success = '📦 Лот позначено як забраний.';
    // Перенаправляємо у секцію "Забрані"
    return res.redirect('/admin/lots?section=' + (req.session.lastSection || 'picked_up'));
  } catch (e) {
    console.error('mark-collected error:', e);
    req.session.error = 'Błąd przy oznaczaniu odbioru.';
    return res.redirect('/admin/lots?section=' + (req.session.lastSection || 'picked_up'));
  }
}


router.post('/admin/mark-collected/:id', isLoggedIn, isAdmin, handleMarkCollected);
router.post('/mark-collected/:id', isLoggedIn, isAdmin, handleMarkCollected); // якщо треба окремо


async function handleAddTracking(req, res) {
  console.log('🔥 handleAddTracking HIT', {
    url: req.originalUrl,
    body: req.body,
    params: req.params
  });

try {
    const { trackingNumber } = req.body;
const lot = await Lot.findById(req.params.id)
  .populate({ path: 'winner', select: 'email name phone' });

    if (!lot) 
    return res.redirect('/admin/lots?section=' + (req.session.lastSection || 'awaiting_courier'));
    if (!trackingNumber || !trackingNumber.trim()) {
      req.session.error = 'Podaj numer przesyłki.';
    return res.redirect('/admin/lots?section=' + (req.session.lastSection || 'awaiting_courier'));
    }

 // /admin/add-tracking/:id
lot.deliveryMethod = lot.deliveryMethod && lot.deliveryMethod !== 'pickup' ? lot.deliveryMethod : 'courier';
lot.deliveryDetails = lot.deliveryDetails || {};
lot.deliveryDetails.trackingNumber = trackingNumber.trim();
lot.orderStatus = 'in_transit';
stampSectionDate(lot, 'in_transit');              // ✅

await lot.save();

console.log('🧨 BEFORE sendOrderShippedNotification');

console.log('DEBUG EMAIL SHIPPED', {
  lotId: lot._id,
  winner: lot.winner,
  email: lot.winner?.email,
  deliveryMethod: lot.deliveryMethod,
  tracking: lot.deliveryDetails?.trackingNumber
});


console.log('📧 SENDING SHIPPED EMAIL TO:', lot.winner?.email);

// 📧 EMAIL: замовлення відправлено
sendOrderShippedNotification({ lot }).catch(console.error);


req.session.success = '🚚 Numer przesyłki dodany. Status: w drodze.';
return res.redirect('/admin/lots?section=' + (req.session.lastSection || 'awaiting_courier'));

  } catch (e) {
    console.error('add-tracking error:', e);
    req.session.error = 'Błąd przy dodawaniu numeru przesyłki.';
    return res.redirect('/admin/lots?section=' + (req.session.lastSection || 'awaiting_courier'));
  }
}


router.post('/add-tracking/:id', isLoggedIn, isAdmin, handleAddTracking);
router.post('/admin/add-tracking/:id', isLoggedIn, isAdmin, handleAddTracking);



async function handleMarkDelivered(req, res) {
  try {
    const lot = await Lot.findById(req.params.id);
    if (!lot) return res.redirect('/admin/lots?section=' + (req.session.lastSection || 'delivered'));
    lot.orderStatus = 'delivered';
    stampSectionDate(lot, 'delivered');

    await lot.save();
    req.session.success = '✅ Лот позначено як доставлений.';
    return res.redirect('/admin/lots?section=' + (req.session.lastSection || 'delivered'));
  } catch (e) {
    console.error('mark-delivered error:', e);
    req.session.error = 'Błąd przy oznaczaniu dostarczenia.';
    return res.redirect('/admin/lots?section=' + (req.session.lastSection || 'delivered'));
  }
}

router.post('/admin/mark-delivered/:id', isLoggedIn, isAdmin, handleMarkDelivered);
router.post('/mark-delivered/:id', isLoggedIn, isAdmin, handleMarkDelivered); // якщо треба окремо

// === RETURNS FLOW ===
// 1) Старт повернення: ставимо returnInfo.state='unprocessed' і штамп секції
async function handleReturnStart(req, res) {
  try {
    const lot = await Lot.findById(req.params.id);
    if (!lot) {
      req.session.error = 'Lot nie znaleziony.';
      return res.redirect('/admin/lots?section=' + (req.session.lastSection || 'picked_up'));
    }

    // показуємо кнопку тільки якщо зараз він у "Забрано" або "Доставлено"
    const eligible =
      lot.isCollected === true ||
      lot.orderStatus === 'collected' ||
      lot.orderStatus === 'delivered';

    if (!eligible) {
      req.session.error = 'Ten lot nie kwalifikuje się do zwrotu.';
      return res.redirect('/admin/lots?section=' + (req.session.lastSection || 'picked_up'));
    }

    lot.returnInfo = lot.returnInfo || {};
    lot.returnInfo.state = 'unprocessed';
    lot.returnInfo.startedAt = new Date();
    if (req.user) lot.returnInfo.startedBy = req.user._id;

    // штамп дати входу в секцію
    stampSectionDate(lot, 'return_unprocessed');
    await lot.save();

    req.session.success = '↩️ Лот переміщено в "Повернуті — не оброблені".';
    return res.redirect('/admin/lots?section=return_unprocessed');
  } catch (e) {
    console.error('return-start error:', e);
    req.session.error = 'Błąd przy rozpoczęciu zwrotu.';
    return res.redirect('/admin/lots?section=' + (req.session.lastSection || 'picked_up'));
  }
}

// 2) Завершення повернення: state='processed' і другий штамп
async function handleReturnComplete(req, res) {
  try {
    const lot = await Lot.findById(req.params.id);
    if (!lot) {
      req.session.error = 'Lot nie znaleziony.';
      return res.redirect('/admin/lots?section=' + (req.session.lastSection || 'return_unprocessed'));
    }

    if (!lot.returnInfo || lot.returnInfo.state !== 'unprocessed') {
      req.session.error = 'Ten lot nie jest w sekcji "Pовернуті — не оброблені".';
      return res.redirect('/admin/lots?section=' + (req.session.lastSection || 'return_unprocessed'));
    }

    lot.returnInfo.state = 'processed';
    lot.returnInfo.processedAt = new Date();
    if (req.user) lot.returnInfo.processedBy = req.user._id;

    stampSectionDate(lot, 'return_processed');
    await lot.save();

    req.session.success = '✅ Повернення позначено як успішне.';
    return res.redirect('/admin/lots?section=return_processed');
  } catch (e) {
    console.error('return-complete error:', e);
    req.session.error = 'Błąd przy oznaczaniu zwrotu.';
    return res.redirect('/admin/lots?section=' + (req.session.lastSection || 'return_unprocessed'));
  }
}

// Реєстрація маршрутів (обидва варіанти з /admin і без, як у вас)
router.post('/admin/return-start/:id',   isLoggedIn, isAdmin, handleReturnStart);
router.post('/return-start/:id',         isLoggedIn, isAdmin, handleReturnStart);
router.post('/admin/return-complete/:id',isLoggedIn, isAdmin, handleReturnComplete);
router.post('/return-complete/:id',      isLoggedIn, isAdmin, handleReturnComplete);


function isAdmin(req, res, next) {
  if (req.user && req.user.isAdmin) return next();

  // AJAX / fetch — віддаємо код, а не редірект
  const isAjax =
    req.xhr ||
    req.get('X-Requested-With') === 'XMLHttpRequest' ||
    (req.headers.accept && req.headers.accept.includes('text/html') && req.headers['sec-fetch-mode'] === 'cors');

  if (isAjax) {
    return res.status(401).send('Unauthorized');
  }

  // JSON-клієнти
  if (req.headers.accept && req.headers.accept.includes('application/json')) {
    return res.status(403).json({ error: 'Brak dostępu' });
  }

  // Звичайний перехід у браузері
  return res.redirect('/unauthorized');
}

  router.post('/admin/green/publish/:id', ensureRole('admin','manager'), async (req, res) => {
    const { id } = req.params;
  
    // Заберемо поля з форми
    const {
      title,
      shortDescription,
      fullDescription,
      category,
      condition,
      group,               // можна перезаписати у щось інше, або ігнорувати
      startingPrice,
      minBidStep,
      retailPrice,
      startTime,
      endTime,
      sourceLink
    } = req.body;
  
    const lot = await Lot.findById(id);
    if (!lot) return res.status(404).send('Lot nie znaleziony');
  
    // Переконайся, що це зелений лот (без дат і не опублік.)
    if (lot.group !== 'green' || lot.isPublished === true) {
      return res.status(400).send('Ten lot nie jest w sekcji zielonej');
    }
  
    // Оновлення основних полів
    lot.title = title || lot.title || '';
    lot.shortDescription = shortDescription || '';
    lot.fullDescription = fullDescription || '';
    lot.category = category || lot.category || 'Inne';
    lot.condition = condition || lot.condition || 'Jak nowy';
    lot.group = (group && group !== 'green') ? group : 'none'; // знімаємо "green" після публікації
    lot.startingPrice = parseFloat(startingPrice) || 0;
    lot.currentPrice = parseFloat(startingPrice) || 0;
    lot.minBidStep = parseFloat(minBidStep) || 1;
    lot.retailPrice = retailPrice ? parseFloat(retailPrice) : null;
  
    // Дати
    lot.startTime = startTime ? new Date(startTime) : new Date();
    lot.endTime = endTime ? new Date(endTime) : new Date(Date.now() + 3*24*60*60*1000);
  
    // якщо старт у майбутньому — лот попадає в "scheduled_publication", інакше — "published"
if (lot.startTime && lot.startTime > new Date()) {
  stampSectionDate(lot, 'scheduled_publication');
} else {
  stampSectionDate(lot, 'published');
}

    // Публікація
    lot.isPublished = true;
  
    // Акуратно додамо/оновимо джерело у fullDescription
    if (sourceLink && /^https?:\/\//i.test(sourceLink)) {
      const srcTag = `[Źródło produktu]:`;
      const hasTag = (lot.fullDescription || '').includes(srcTag);
      if (hasTag) {
        lot.fullDescription = lot.fullDescription.replace(
          /\[Źródło produktu\]:\s*\S+/i,
          `${srcTag} ${sourceLink.trim()}`
        );
      } else {
        lot.fullDescription = (lot.fullDescription || '') + `\n${srcTag} ${sourceLink.trim()}`;
      }
    }
  
    await lot.save();
  
    req.session.success = '✅ Lot opublikowany.';
    return res.redirect('/admin/lots?section=' + (req.session.lastSection || 'published'));
  });

  
// ✔️ Позначити "ГОТОВО ДО ЗАБОРУ" (fallback-роут, якщо знадобиться окремо)
router.post('/mark-ready-pickup/:id', isLoggedIn, isAdmin, async (req, res) => {
  try {
    const lot = await Lot.findById(req.params.id);
    if (!lot) 
      return res.redirect('/admin/lots?section=' + (req.session.lastSection || 'ready_for_pickup_list'));

   // /admin/mark-ready-pickup/:id
lot.orderStatus = 'ready_for_pickup';
stampSectionDate(lot, 'ready_for_pickup_list');   // ✅ ДАТА ВХОДУ В СЕКЦІЮ

await lot.save();

// 📧 EMAIL: готово до самовивозу
sendReadyForPickupNotification({ lot }).catch(console.error);

req.session.success = '✅ Лot gotowy do odbioru.';
res.redirect('/admin/lots?section=' + (req.session.lastSection || 'ready_for_pickup_list'));

  } catch (e) {
    console.error('mark-ready-pickup error:', e);
    req.session.error = 'Błąd przy oznaczaniu gotowości do odbioru.';
    res.redirect('/admin/lots');
  }
});



// === GET – Показати форму зміни дат ===
router.get('/change-dates/:id', async (req, res) => {
  try {
    const lot = await Lot.findById(req.params.id);
    if (!lot) return res.status(404).send('Nie znaleziono licytacji.');
    res.render('admin/change-dates', { lot });
  } catch (err) {
    console.error('❌ Błąd przy ładowaniu formularza dat:', err);
    res.status(500).send('Wystąpił błąd serwera.');
  }
});

// === POST – Обробити зміну дат ===
router.post('/change-dates/:id', async (req, res) => {
  try {
    const { startTime, endTime } = req.body;
    const lot = await Lot.findById(req.params.id);
    if (!lot) return res.status(404).send('Nie znaleziono licytacji.');
    
    lot.startTime = new Date(startTime);
    lot.endTime = new Date(endTime);
    await lot.save();
    res.redirect('/admin/lots?section=' + (req.session.lastSection || 'published'));
  } catch (err) {
    console.error('❌ Błąd przy zapisie nowych dat:', err);
    res.status(500).send('Wystąpił błąd serwera.');
  }
});

router.post('/admin/mark-awaiting-confirm/:id', isLoggedIn, isAdmin, async (req, res) => {
  try {
    const lot = await Lot.findById(req.params.id);
    if (!lot) 
    return res.redirect('/admin/lots?section=' + (req.session.lastSection || 'awaiting_payment_confirm'));

  // /admin/mark-awaiting-confirm/:id
lot.paymentStatus = (lot.paymentStatus === 'pending') ? 'awaiting_admin_confirmation' : lot.paymentStatus;
lot.orderStatus = 'awaiting_payment_confirmation';
stampSectionDate(lot, 'awaiting_payment_confirm'); // ✅
await lot.save();


    req.session.success = '✅ Лот переведено в "Очікує підтвердження оплати".';
    return res.redirect('/admin/lots?section=' + (req.session.lastSection || 'awaiting_payment_confirm'));
  } catch (e) {
    console.error('mark-awaiting-confirm error:', e);
    req.session.error = 'Błąd przy zmianie statusu.';
    return res.redirect('/admin/lots');
  }
});



router.get('/lots', isAdmin, async (req, res) => {
  const { title, lotNumber, city, status, dateFrom, dateTo, section } = req.query;
  // запам'ятовуємо останню відвідану секцію
  if (section) {
    req.session.lastSection = section;
  }
// Поле дати, по якому фільтруємо в залежності від секції
const SECTION_DATE_FIELD = {
  green: 'sectionDates.green',
  unsold: 'sectionDates.unsold',
  scheduled_publication: 'sectionDates.scheduled_publication',
  published: 'sectionDates.published',

  won_awaiting_customer: 'sectionDates.won_awaiting_customer',
  awaiting_payment_confirm: 'sectionDates.awaiting_payment_confirm',
  overdue_checkout: null, // для прострочки краще по дедлайнах, тож не фільтруємо тут

  awaiting_pickup_ready: 'sectionDates.awaiting_pickup_ready',
  ready_for_pickup_list: 'sectionDates.ready_for_pickup_list',
  picked_up: 'sectionDates.picked_up',

  awaiting_courier: 'sectionDates.awaiting_courier',
  in_transit: 'sectionDates.in_transit',
  delivered: 'sectionDates.delivered',
  return_unprocessed: 'sectionDates.return_unprocessed',
  return_processed: 'sectionDates.return_processed'
};

  const baseQuery = {};
  if (title) baseQuery.title = { $regex: title, $options: 'i' };
  if (lotNumber) baseQuery.lotNumber = { $regex: lotNumber, $options: 'i' };
  if (city) baseQuery['location.city'] = { $regex: city, $options: 'i' };
  if (status === 'active') baseQuery.winner = null;
  if (status === 'unpaid') baseQuery.paymentStatus = 'unpaid';
  if (status === 'ready_for_pickup') baseQuery.orderStatus = 'ready_for_pickup';
  if (status === 'shipped') baseQuery.orderStatus = 'shipped';
  if (status === 'ended') baseQuery.winner = { $ne: null };
  // РАНІШЕ в тебе було: if (dateFrom || dateTo) baseQuery.endTime = {...}
// ТЕПЕР — якщо обрана секція і є її дата — фільтруємо по ній, інакше — як раніше по endTime
if (dateFrom || dateTo) {
  const dateField = section ? SECTION_DATE_FIELD[section] : null;
  const targetField = dateField || 'endTime';

  baseQuery[targetField] = {};
  if (dateFrom) baseQuery[targetField].$gte = new Date(dateFrom);
  if (dateTo)   baseQuery[targetField].$lte = new Date(dateTo + 'T23:59:59');
}


  const now = new Date();
  const FIVE_DAYS_MS = 5 * 24 * 60 * 60 * 1000;
// 🔧 Нормалізація: pending -> awaiting_payment_confirmation + дата входу в секцію (один раз)
await Lot.updateMany(
  {
    winner: { $ne: null },
    paymentStatus: 'pending',
     $or: [
      { orderStatus: { $exists: false } },
      { orderStatus: null },
      { orderStatus: '' },
      { orderStatus: 'payment_required' }
    ],
    'sectionDates.awaiting_payment_confirm': { $exists: false } // щоб не перезаписувати
  },
  {
    $set: {
      orderStatus: 'awaiting_payment_confirmation',
      'sectionDates.awaiting_payment_confirm': new Date()
    }
  }
);

// 🔧 Нормалізація unpaid -> payment_required + дата входу в "виграні — очікують дії"
await Lot.updateMany(
  {
    winner: { $ne: null },
    paymentStatus: 'unpaid',
    $or: [
      { orderStatus: { $exists: false } },
      { orderStatus: null },
      { orderStatus: '' }
    ],
    'sectionDates.won_awaiting_customer': { $exists: false }
  },
  {
    $set: {
      'sectionDates.won_awaiting_customer': new Date()
    }
  }
);

// === Додаткові одноразові штампи дат входу в секції ===
const nowTs = new Date();

// 1) Опубліковані активні — 'published'
await Lot.updateMany(
  {
    isPublished: true,
    $or: [{ startTime: { $lte: nowTs } }, { startTime: null }, { startTime: { $exists: false } }],
    endTime: { $gte: nowTs },
    $or: [{ winner: null }, { winner: { $exists: false } }],
    'sectionDates.published': { $exists: false }
  },
  { $set: { 'sectionDates.published': nowTs } }
);

// 2) Заплановані до публікації — 'scheduled_publication'
await Lot.updateMany(
  {
    isPublished: true,
    startTime: { $gt: nowTs },
    endTime: { $gt: nowTs },
    $or: [{ winner: null }, { winner: { $exists: false } }],
    'sectionDates.scheduled_publication': { $exists: false }
  },
  { $set: { 'sectionDates.scheduled_publication': nowTs } }
);

// 3) Зелені — 'green' (страховка, якщо хук не спрацював історично)
await Lot.updateMany(
  {
    group: 'green',
    'sectionDates.green': { $exists: false }
  },
  { $set: { 'sectionDates.green': nowTs } }
);

// 4) Невиграні — 'unsold'
await Lot.updateMany(
  {
    endTime: { $lt: nowTs },
    $or: [{ winner: null }, { winner: { $exists: false } }],
    'sectionDates.unsold': { $exists: false }
  },
  { $set: { 'sectionDates.unsold': nowTs } }
);

// 5) Очікують підтвердження "готово до самовивозу" — 'awaiting_pickup_ready'
await Lot.updateMany(
  {
    paymentStatus: 'paid',
    deliveryMethod: 'pickup',
    orderStatus: 'paid_waiting_pickup',
    'sectionDates.awaiting_pickup_ready': { $exists: false }
  },
  { $set: { 'sectionDates.awaiting_pickup_ready': nowTs } }
);

// 6) Очікують на відправку курʼєром — 'awaiting_courier'
await Lot.updateMany(
  {
    paymentStatus: 'paid',
    deliveryMethod: { $ne: 'pickup' },
    orderStatus: 'paid_waiting_shipment',
    'sectionDates.awaiting_courier': { $exists: false }
  },
  { $set: { 'sectionDates.awaiting_courier': nowTs } }
);

// 7) Готові до забору — 'ready_for_pickup_list'
await Lot.updateMany(
  {
    orderStatus: 'ready_for_pickup',
    deliveryMethod: 'pickup',
    'sectionDates.ready_for_pickup_list': { $exists: false }
  },
  { $set: { 'sectionDates.ready_for_pickup_list': nowTs } }
);

// 8) В дорозі — 'in_transit'
await Lot.updateMany(
  {
    deliveryMethod: { $ne: 'pickup' },
    $or: [{ orderStatus: 'in_transit' }, { orderStatus: 'shipped' }],
    'deliveryDetails.trackingNumber': { $exists: true, $ne: '' },
    'sectionDates.in_transit': { $exists: false }
  },
  { $set: { 'sectionDates.in_transit': nowTs } }
);

// 9) Доставлено — 'delivered' (страховка)
await Lot.updateMany(
  {
    orderStatus: 'delivered',
    'sectionDates.delivered': { $exists: false }
  },
  { $set: { 'sectionDates.delivered': nowTs } }
);

// 10) Забрані — 'picked_up' (страховка)
await Lot.updateMany(
  {
    $or: [{ isCollected: true }, { orderStatus: 'collected' }],
    'sectionDates.picked_up': { $exists: false }
  },
  { $set: { 'sectionDates.picked_up': nowTs } }
);


 // === Зелені лоти: спеціальна "буферна" секція
 const GREEN_Q = {
   $and: [
     { group: 'green' },
     { $or: [{ isPublished: false }, { isPublished: { $exists: false } }] },
     { $or: [{ startTime: null }, { startTime: { $exists: false } }] },
     { $or: [{ endTime: null }, { endTime: { $exists: false } }] }
   ]
 };


// 🛑 Новий фільтр для секції "Невиграні"
const UNSOLD_Q = {
  $and: [
    { endTime: { $lt: now } },             // торги завершились
    { $or: [ { winner: null }, { winner: { $exists: false } } ] } // без переможця
  ]
};

// ⏳ Заплановані до публікації (isPublished=true, але старт у майбутньому)
const SCHEDULED_Q = {
  $and: [
    { $or: [{ isPublished: { $ne: false } }, { isPublished: { $exists: false } }] },
    { startTime: { $gt: now } },          // старт у майбутньому
    { endTime: { $gt: now } },            // щоб не потрапляли биті діапазони
    { $or: [{ winner: null }, { winner: { $exists: false } }] }
  ]
};

// === Останній paymentDeadline по ставках
const LAST_DEADLINE_EXPR = {
  $reduce: {
    input: "$bids",
    initialValue: null,
    in: {
      $cond: [
        { $gt: ["$$this.paymentDeadline", "$$value"] },
        "$$this.paymentDeadline",
        "$$value"
      ]
    }
  }
};

const MS_IN_DAY = 24 * 60 * 60 * 1000;
const RETRY_WINDOW_DAYS = 2;

// === Дедлайн за повторним вікном (якщо увімкнено reset-payment)
const PAYMENT_WINDOW_DEADLINE_EXPR = {
  $cond: [
    {
      $and: [
        { $ne: ["$paymentWindowStartedAt", null] },
        { $ne: ["$paymentWindowStartedAt", undefined] }
      ]
    },
    {
      $add: [
        "$paymentWindowStartedAt",
        {
          $multiply: [
            { $ifNull: ["$paymentWindowDays", RETRY_WINDOW_DAYS] },
            MS_IN_DAY
          ]
        }
      ]
    },
    null
  ]
};

// === ЕФЕКТИВНИЙ дедлайн:
// 1) retry-вікно; 2) max(bids.paymentDeadline); 3) endTime + 5 днів
const EFFECTIVE_DEADLINE_EXPR = {
  $let: {
    vars: {
      retryDeadline: PAYMENT_WINDOW_DEADLINE_EXPR,
      lastDeadline: LAST_DEADLINE_EXPR
    },
    in: {
      $cond: [
        { $ne: ["$$retryDeadline", null] },
        "$$retryDeadline",
        {
          $cond: [
            {
              $and: [
                { $ne: ["$$lastDeadline", null] },
                { $ne: ["$$lastDeadline", undefined] }
              ]
            },
            "$$lastDeadline",
            { $add: ["$endTime", FIVE_DAYS_MS] }
          ]
        }
      ]
    }
  }
};

  // ✅ Опубліковані (актуальні торги)
  const PUBLISHED_Q = {
    $and: [
      { $or: [{ isPublished: { $ne: false } }, { isPublished: { $exists: false } }] },
      { $or: [{ startTime: { $lte: now } }, { startTime: null }, { startTime: { $exists: false } }] },
      { endTime: { $gte: now } },
      { $or: [{ winner: null }, { winner: { $exists: false } }] }
    ]
  };
  
// 🏁 Виграні — очікують дії клієнта (неоплачені з активним дедлайном)
// Включає кейси, де orderStatus ще не виставлений або порожній.
const WON_AWAITING_Q = {
  $and: [
    { winner: { $ne: null } },
    { paymentStatus: 'unpaid' },
    {
      $or: [
        { orderStatus: 'payment_required' },
        { orderStatus: { $exists: false } },
        { orderStatus: null },
        { orderStatus: '' }
      ]
    },
    { $expr: { $gte: [ EFFECTIVE_DEADLINE_EXPR, now ] } }
  ]
};



// Стани, які my-wins може виставити під час очікування підтвердження
const AWAITING_CONFIRM_OS = [
  'awaiting_payment_confirmation',
  'awaiting_admin_confirmation',
  'pending'
];

// 💳 Очікують підтвердження оплати (під my-wins)
const AWAITING_PAYMENT_CONFIRM_Q = {
  $and: [
    { winner: { $ne: null } },
    { paymentStatus: { $in: ['pending', 'awaiting_admin_confirmation'] } },
    { orderStatus: { $in: AWAITING_CONFIRM_OS } },
    { $expr: { $gte: [ EFFECTIVE_DEADLINE_EXPR, now ] } },
  ]
};


// ⏰ Просрочене оформлення — тільки ті, що так і не оплатили
const OVERDUE_Q = {
  $and: [
    { winner: { $ne: null } },
    { paymentStatus: 'unpaid' },
    { $expr: { $lt: [ EFFECTIVE_DEADLINE_EXPR, now ] } }
  ]
};


  // === Нові секції доставки (просто додаємо, решту не чіпаємо) ===
const READY_FOR_PICKUP_Q = {
  $and: [
    { orderStatus: 'ready_for_pickup' },
    { deliveryMethod: 'pickup' }
  ]
};

const PICKED_UP_Q = {
  $and: [
    { $or: [ { isCollected: true }, { orderStatus: 'collected' } ] },
    { $or: [ { 'returnInfo.state': { $exists: false } }, { 'returnInfo.state': null } ] }
  ]
};



const IN_TRANSIT_Q = {
  $and: [
    { deliveryMethod: { $ne: 'pickup' } },
    { $or: [ { orderStatus: 'in_transit' }, { orderStatus: 'shipped' } ] },
    { 'deliveryDetails.trackingNumber': { $exists: true, $ne: '' } }
  ]
};

const DELIVERED_Q = {
  $and: [
    { orderStatus: 'delivered' },
    { $or: [ { 'returnInfo.state': { $exists: false } }, { 'returnInfo.state': null } ] }
  ]
};


// === Повернуті секції ===
const RETURN_UNPROCESSED_Q = { 'returnInfo.state': 'unprocessed' };
const RETURN_PROCESSED_Q   = { 'returnInfo.state': 'processed' };



  let sectionQuery = {};
  switch (section) {
    case 'green': sectionQuery = GREEN_Q; break;  // 👈 нова секція
    case 'unsold': sectionQuery = UNSOLD_Q; break;
    case 'scheduled_publication':
  sectionQuery = SCHEDULED_Q;
  break;
    case 'published': sectionQuery = PUBLISHED_Q; break;
    case 'won_awaiting_customer': sectionQuery = WON_AWAITING_Q; break;
    case 'overdue_checkout': sectionQuery = OVERDUE_Q; break;
    case 'awaiting_payment_confirm':
  sectionQuery = AWAITING_PAYMENT_CONFIRM_Q;
  break;
    case 'awaiting_pickup_ready':
      sectionQuery = { paymentStatus: 'paid', deliveryMethod: 'pickup', orderStatus: 'paid_waiting_pickup' }; break;
    case 'awaiting_courier':
      sectionQuery = { paymentStatus: 'paid', deliveryMethod: { $ne: 'pickup' }, orderStatus: 'paid_waiting_shipment' }; break;
    default: break;
    case 'ready_for_pickup_list':
  sectionQuery = READY_FOR_PICKUP_Q;
  break;

case 'picked_up':
  sectionQuery = PICKED_UP_Q;
  break;

case 'in_transit':
  sectionQuery = IN_TRANSIT_Q;
  break;

case 'delivered':
  sectionQuery = DELIVERED_Q;
  break;
  case 'return_unprocessed':
    sectionQuery = RETURN_UNPROCESSED_Q; break;
  case 'return_processed':
    sectionQuery = RETURN_PROCESSED_Q; break;

  }
// Після switch(section) { ... } і перед const query = ...
if (section === 'green') {
  // знімаємо фільтри, які відсікають зелені чернетки
  delete baseQuery.endTime;        // прибрати dateFrom/dateTo діапазон
  delete baseQuery.winner;         // прибрати status=active/ended
  delete baseQuery.paymentStatus;  // прибрати status=unpaid та ін.
  delete baseQuery.orderStatus;    // прибрати ready_for_pickup/shipped тощо
}

  const query = { ...baseQuery, ...sectionQuery };

  try {
// Стало:
const sortObj =
  (section === 'green') ? { createdAt: -1 } :
  (section === 'scheduled_publication') ? { startTime: 1 } :
  (section === 'return_unprocessed') ? { 'sectionDates.return_unprocessed': -1 } :
  (section === 'return_processed')   ? { 'sectionDates.return_processed': -1 } :
  { endTime: -1 };

  const lots = await Lot.find(query).sort(sortObj);

const receipts = await Receipt.find({}).lean();

const receiptMap = {};
receipts.forEach(r => {
  receiptMap[String(r.lot)] = r.receiptSent;
});

lots.forEach(lot => {
  lot.receiptSent = receiptMap[String(lot._id)] || false;
});


// Після const lots = await Lot.find(query).sort(sortObj);

if (section === 'won_awaiting_customer') {
  lots.forEach(l => {
    if (!l.orderStatus && l.paymentStatus === 'unpaid') {
      // 👉 псевдо-статус тільки для відображення
      l.orderStatus = 'payment_required';
    }
  });
}
   const [
  cntGreen,        // new
  cntUnsold,
  cntScheduled,
  cntPublished,
  cntWonAwaitingCustomer,
  cntOverdueCheckout,
  cntAwaitPayConfirm,
  cntAwaitPickupReady,
  cntAwaitCourier,
  cntReadyForPickup,   // new
  cntPickedUp,         // new
  cntInTransit,
  cntDelivered,
  cntReturnUnprocessed,
  cntReturnProcessed         // new
] = await Promise.all([
  Lot.countDocuments(GREEN_Q),
  Lot.countDocuments(UNSOLD_Q),
  Lot.countDocuments(SCHEDULED_Q),
  Lot.countDocuments(PUBLISHED_Q),
  Lot.countDocuments(WON_AWAITING_Q),
  Lot.countDocuments(OVERDUE_Q),
  Lot.countDocuments(AWAITING_PAYMENT_CONFIRM_Q),  
  Lot.countDocuments({ paymentStatus: 'paid', deliveryMethod: 'pickup', orderStatus: 'paid_waiting_pickup' }),
  Lot.countDocuments({ paymentStatus: 'paid', deliveryMethod: { $ne: 'pickup' }, orderStatus: 'paid_waiting_shipment' }),
  Lot.countDocuments(READY_FOR_PICKUP_Q),
  Lot.countDocuments(PICKED_UP_Q),
  Lot.countDocuments(IN_TRANSIT_Q),
  Lot.countDocuments(DELIVERED_Q),
  Lot.countDocuments(RETURN_UNPROCESSED_Q),
  Lot.countDocuments(RETURN_PROCESSED_Q)
]);



const sectionSafe = typeof section === 'string' ? section : '';

res.render('admin/lots-listadmin', {
  lots,
  query: req.query,

  // старе ім'я (для сумісності зі старим шаблоном)
  section: sectionSafe,
  sectionCounters: {                // <-- виправлено: sectionCounters
    green: cntGreen,
    unsold: cntUnsold,
    scheduled_publication: cntScheduled,
    published: cntPublished,
    won_awaiting_customer: cntWonAwaitingCustomer,
    overdue_checkout: cntOverdueCheckout,
    awaiting_payment_confirm: cntAwaitPayConfirm,
    awaiting_pickup_ready: cntAwaitPickupReady,
    awaiting_courier: cntAwaitCourier,
    ready_for_pickup_list: cntReadyForPickup,
    picked_up: cntPickedUp,
    in_transit: cntInTransit,
    delivered: cntDelivered,
    return_unprocessed: cntReturnUnprocessed,
    return_processed: cntReturnProcessed
  },

  // нові зручні аліаси (можеш використовувати в EJS)
  activeSection: sectionSafe,
  counters: {
    green: cntGreen,
    unsold: cntUnsold,
    scheduled_publication: cntScheduled,
    published: cntPublished,
    won_awaiting_customer: cntWonAwaitingCustomer,
    overdue_checkout: cntOverdueCheckout,
    awaiting_payment_confirm: cntAwaitPayConfirm,
    awaiting_pickup_ready: cntAwaitPickupReady,
    awaiting_courier: cntAwaitCourier,
    ready_for_pickup_list: cntReadyForPickup,
    picked_up: cntPickedUp,
    in_transit: cntInTransit,
    delivered: cntDelivered,
    return_unprocessed: cntReturnUnprocessed,
return_processed: cntReturnProcessed
  }
});

  } catch (err) {
    console.error('Błąd filtrowania licytacji:', err);
    res.status(500).send('Błąd серwera');
  }
});


router.get('/add-lot', (req, res) => {
  res.render('admin/add-lot', { error: null });
});

router.post('/add-lot', upload.array('images', 5), async (req, res) => {
  try {
    const {
      title,
      shortDescription,
      fullDescription,
      category,
      condition,
      startingPrice,
      minBidStep,
      startTime,
      endTime,
      city,
      pickup,
      delivery,
      group,
      isPublished,   // 'true' | 'false'
      draft          // 'true' | undefined
    } = req.body;

    const parsedStarting = parseFloat(startingPrice);
    const parsedStep     = parseFloat(minBidStep);
    const parsedRetail   = parseFloat(req.body.retailPrice);

    const groupSafe = (group || 'none');
    const isGreen   = groupSafe === 'green';

    // Чернетка, якщо явно позначено, або якщо адміністратор увімкнув "не публікувати",
    // або якщо це зелений лот.
    const draftMode = (draft === 'true') || (isPublished === 'false') || isGreen;

    // Публікуємо тільки якщо це НЕ чернетка і НЕ зелений лот
    const willPublish = !draftMode;

    const newLot = new Lot({
      title: title || '',
      shortDescription: shortDescription || '',
      fullDescription: fullDescription || '',
      category: category || '',
      condition: condition || '',
      group: groupSafe,                        // 'green' залишаємо як є — модель/страховка оброблять
      startingPrice: Number.isFinite(parsedStarting) ? parsedStarting : 0,
      currentPrice:  Number.isFinite(parsedStarting) ? parsedStarting : 0,
      minBidStep:    Number.isFinite(parsedStep)     ? parsedStep     : 1,
      retailPrice:   Number.isFinite(parsedRetail)   ? parsedRetail   : null,

      isPublished: willPublish,
      startTime:   willPublish ? (startTime ? new Date(startTime) : new Date()) : null,
      endTime:     willPublish ? (endTime   ? new Date(endTime)   : new Date(Date.now() + 3*24*60*60*1000)) : null,

      location: {
        city: city || '',
        pickup: !!pickup,
        delivery: !!delivery
      },

      images: (req.files || []).map(f => `/uploads/${f.filename}`),
      bids: []
    });

    // Проставимо дату входу одразу при створенні опублікованого лота
if (willPublish) {
  const now = new Date();
  if (newLot.startTime && newLot.startTime > now) {
    newLot.sectionDates = newLot.sectionDates || {};
    if (!newLot.sectionDates.scheduled_publication) {
      newLot.sectionDates.scheduled_publication = now;
    }
  } else {
    newLot.sectionDates = newLot.sectionDates || {};
    if (!newLot.sectionDates.published) {
      newLot.sectionDates.published = now;
    }
  }
  newLot.markModified && newLot.markModified('sectionDates');
}

    await newLot.save();

    // 🔒 Додаткова страховка: якщо це зелений лот — забезпечити чернетку без дат.
    if (isGreen) {
      await Lot.updateOne(
        { _id: newLot._id },
        { $set: { group: 'green', isPublished: false }, $unset: { startTime: "", endTime: "" } }
      );
    }

    // Фідбек та редірект
    if (isGreen) {
      req.session.success = '🌿 Лот збережено в секції "Зелені лоти".';
    return res.redirect('/admin/lots?section=' + (req.session.lastSection || 'published'));
    }

    req.session.success = willPublish
      ? '✅ Лот опубліковано.'
      : '📝 Лот збережено як НЕОПУБЛІКОВАНИЙ.';

      return res.redirect(
          '/admin/lots?section=' + (req.session.lastSection || 'published')
         );
  } catch (err) {
    console.error('Błąd przy dodawaniu licytacji:', err);
    return res.render('admin/add-lot', { error: 'Wystąpił błąd przy dodawaniu.' });
  }
});

// === Редагувати лот (форма) ===
router.get('/edit-lot/:id', async (req, res) => {
  try {
    const lot = await Lot.findById(req.params.id);
    if (!lot) return res.status(404).send('Lot nie znaleziony.');

    if (!lot.location) {
      lot.location = { city: '', pickup: false, delivery: false };
    }

    res.render('admin/edit-lot', { lot, error: null });
  } catch (err) {
    console.error('❌ Błąd przy otwieraniu edycji:', err);
    res.status(500).send('Wystąpił błąd serwera.');
  }
});


router.post('/edit-lot/:id', upload.array('images'), async (req, res) => {
  try {
    const lot = await Lot.findById(req.params.id);
    if (!lot) return res.status(404).send('Lot nie znaleziony.');

    // Змінюємо ТІЛЬКИ ТІ поля, які може змінити адмін у формі
    if (req.body.title && req.body.title !== lot.title) {
      lot.title = req.body.title;
    }

    if (req.body.description && req.body.description !== lot.description) {
      lot.description = req.body.description;
    }

    if (req.body.category && req.body.category !== lot.category) {
      lot.category = req.body.category;
    }

    if (req.body.condition && req.body.condition !== lot.condition) {
      lot.condition = req.body.condition;
    }

    if (req.body.group && req.body.group !== lot.group) {
      lot.group = req.body.group;
    }

    if (req.body.startPrice && Number(req.body.startPrice) !== lot.startPrice) {
      lot.startPrice = Number(req.body.startPrice);
    }

    if (req.body.minBidStep && Number(req.body.minBidStep) !== lot.minBidStep) {
      lot.minBidStep = Number(req.body.minBidStep);
    }

    if (req.body.startTime && !isNaN(Date.parse(req.body.startTime))) {
      lot.startTime = new Date(req.body.startTime);
    }

    if (req.body.endTime && !isNaN(Date.parse(req.body.endTime))) {
      lot.endTime = new Date(req.body.endTime);
    }

    lot.location = {
      city: req.body['location.city'] || lot.location.city || '',
      pickup: !!req.body['location.pickup'],
      delivery: !!req.body['location.delivery']
    };

    if (req.files && req.files.length > 0) {
      lot.images = req.files.map(f => `/uploads/${f.filename}`);
    }

    // ❗️НЕ ЧІПАЄМО: bids, winner, proxyBids, agreedRules, currentPrice, status, createdAt, etc.

    await lot.save();

    req.session.success = '🔧 Zmieniono dane licytacji.';
    res.redirect('/admin/lots?section=' + (req.session.lastSection || 'published'));
    } catch (err) {
    console.error('❌ Błąd przy edycji:', err);
    res.render('admin/edit-lot', { lot: {}, error: 'Wystąpił błąd podczas edycji.' });
  }
});

router.post('/delete/:id', async (req, res) => {
  try {
    const lotId = req.params.id;

    const hasActiveDebt = await Debt.exists({
      lotId,
      status: { $in: ['unpaid', 'open', 'pending'] }
    });
    if (hasActiveDebt) {
      req.session.error = 'Nie można usunąć: aktywne zobowiązania dla tej licytacji.';
      return res.redirect('/admin/lots?section=' + (req.session.lastSection || 'published'));
    }

    await Lot.findByIdAndDelete(lotId);
    await Invoice.deleteMany({ lot: lotId });

    // ❗️Борги НЕ видаляємо — історія та інтегриті залишаються
    req.session.success = 'Licytacja została usunięta.';
    res.redirect('/admin/lots?section=' + (req.session.lastSection || 'published'));
  } catch (err) {
    console.error('Błąd przy usuwaniu:', err);
    res.status(500).send('Błąd przy usuwaniu licytacji.');
  }
});




router.post('/lots/:id/duplicate', isAdmin, async (req, res) => {
  try {

const oldLot = await Lot.findById(req.params.id);
console.log('PACKAGE SIZE:', oldLot.packageSize);

    if (!oldLot) {
      req.session.error = 'Nie znaleziono licytacji.';
      return res.redirect('/admin/lots');
    }

const startTime = new Date(req.body.startTime);
const now = new Date();

    // 🧼 Створюємо чистий лот з новими значеннями від адміна
    const duplicatedFields = {
      title: req.body.title,
      shortDescription: req.body.shortDescription,
      fullDescription: req.body.fullDescription,
      category: req.body.category,
      condition: req.body.condition,
group: 'green',
isPublished: false,
packageSize: {
  lengthCm: oldLot.length || oldLot.packageSize?.lengthCm || null,
  widthCm: oldLot.width || oldLot.packageSize?.widthCm || null,
  heightCm: oldLot.height || oldLot.packageSize?.heightCm || null
},

length: oldLot.length,
width: oldLot.width,
height: oldLot.height,
      startingPrice: Number(req.body.startingPrice),
      minBidStep: Number(req.body.minBidStep),
      currentPrice: Number(req.body.startingPrice),
      retailPrice: oldLot.retailPrice,
      images: oldLot.images,
      location: {
        city: req.body['location.city'] || '',
        pickup: !!req.body['location.pickup'],
        delivery: !!req.body['location.delivery']
      },
      deliveryMethod: oldLot.deliveryMethod,
startTime: null,
endTime: null,

      status: 'active',
      createdAt: new Date(),
      updatedAt: new Date(),
      returnType: 'reposted',
      restoredFrom: oldLot._id
    };

    // 🎲 Генерація нового lotNumber
    const randomSuffix = Math.random().toString(36).substring(2, 7).toUpperCase();
    duplicatedFields.lotNumber = `LOT-${randomSuffix}`;

    // 🔁 Створюємо новий лот

const newLot = await Lot.create(duplicatedFields);
// 📦 ПЕРЕПРИВ’ЯЗКА INVENTORY (ВАЖЛИВО)

// 🔧 ПРИМУСОВО ПЕРЕНОСИМО РОЗМІРИ
newLot.length = oldLot.length;
newLot.width = oldLot.width;
newLot.height = oldLot.height;

newLot.packageSize = {
  lengthCm: oldLot.length,
  widthCm: oldLot.width,
  heightCm: oldLot.height
};

// важливо для mongoose
newLot.markModified('packageSize');

await newLot.save();



const oldInventory = await Inventory.findOne({ lot: oldLot._id });

if (oldInventory && req.body.deleteOriginal === 'true') {
  oldInventory.lot = newLot._id;
  await oldInventory.save();
}


// ✅ Визначаємо, куди піде лот (scheduled чи published)


    // 🗑 Якщо обрано видалити попередній лот
    if (req.body.deleteOriginal === 'true') {
      const originalLotId = oldLot._id;

      // 1. Видалення самого лота
      await Lot.findByIdAndDelete(originalLotId);

      // 2. Видалення з улюблених
      await User.updateMany(
        { favorites: originalLotId },
        { $pull: { favorites: originalLotId } }
      );

      // 3. Видалення інвойсів, пов'язаних з лотом
      await Invoice.deleteMany({ lot: originalLotId });

      // ❗ 4. Борги НЕ видаляємо, вони зберігаються
    }

    req.session.success = `📦 Stworzono nową licytację z ${oldLot.lotNumber}.`;
    res.redirect('/admin/lots');
  } catch (err) {
    console.error('❌ Błąd przy tworzeniu nowej licytacji:', err);
    req.session.error = 'Wystąpił błąd.';
    res.redirect('/admin/lots');
  }
});

// POST – Обробити обнулення і публікацію
router.post('/reset-lot/:id', async (req, res) => {
  try {
    const lot = await Lot.findById(req.params.id);
    if (!lot) {
      req.session.error = 'Nie znaleziono licytacji.';
      return res.redirect('/admin/lots');
    }

    console.log('Invoice є?', typeof Invoice);
    await Invoice.deleteMany({ lot: lot._id }); // ✅ очищаємо інвойси

    // 🔧 оновлення полів
    lot.title = req.body.title;
    lot.description = req.body.description;
    lot.category = req.body.category;
    lot.condition = req.body.condition;
    lot.startingPrice = req.body.startingPrice;
    lot.currentPrice = req.body.startingPrice;
    lot.city = req.body.city;
    lot.endTime = new Date(req.body.endTime);

    lot.bids = [];
    lot.proxyBids = [];
    lot.winner = null;
    lot.paymentConfirmed = false;
    lot.paymentRequested = false;
    lot.shippingOption = null;
    lot.shippingConfirmed = false;
    lot.deliveryAddress = null;

    lot.paymentStatus = 'unpaid';
    lot.orderStatus = '';
    lot.deliveryMethod = undefined;
    lot.shippingSelected = false;

    lot.returnType = 'admin_reset'; // ✅ додаємо мітку про скидання

    await lot.save();

    req.session.success = 'Licytacja została przywrócona i opublikowana ponownie.';
    res.redirect('/admin/lots');

  } catch (err) {
    console.error('Błąd:', err);
    req.session.error = 'Wystąpił błąd podczas przywracania.';
    res.redirect('/admin/lots');
  }
});
router.get('/lots/:id/duplicate-form', isAdmin, async (req, res) => {
  console.log('🔵 ROUTE HIT: /admin/lots/:id/duplicate-form');

  try {
    const lot = await Lot.findById(req.params.id);
    if (!lot) {
      console.warn('⚠️ Лот не знайдено по id:', req.params.id);
      req.session.error = 'Nie znaleziono licytacji.';
      return res.redirect('/admin/lots');
    }

    console.log('✅ Лот знайдено:', lot.title);

    res.render('admin/duplicate-lot-form', { lot });
  } catch (err) {
    console.error('❌ Błąd przy ładowaniu formularza duplikacji:', err);
    res.status(500).send('Wystąpił błąd serwera.');
  }
});
router.get('/test', (req, res) => {
  console.log('🟢 TEST ROUTE WORKING');
  res.send('✅ AdminLots router is connected');
});


// === LOT DETAILS (for inline panel under each row) ===
const pickNonEmpty = (...vals) => vals.find(v => typeof v === 'string' && v.trim()) || null;
function _norm(v) {
  return (typeof v === 'string' || typeof v === 'number') ? String(v).trim() : '';
}

function buildWarehouseSection(inv) {
  if (!inv) return null;

  // 1) Буквена секція
  const section =
    _norm(inv.warehouseSection) ||
    _norm(inv.section) ||
    _norm(inv.zone) ||
    _norm(inv.area) ||
    _norm(inv.aisle);

  // 2) Підсекція/комірка (цифра/код)
  const subCandidates = [
    inv.bin, inv.slot, inv.shelf, inv.rack, inv.locationCode, inv.location, inv.subsection
  ].map(_norm).filter(Boolean);

  const cell = subCandidates[0] || '';

  if (section && cell) {
    const s = section.toUpperCase();
    const c = cell.toUpperCase();

    // Якщо підсекція вже містить секцію (наприклад "A3") — показуємо її
    if (c.startsWith(s)) return c;

    // Якщо підсекція починається з цифри — склеюємо без пробілу: "A" + "1" => "A1"
    if (/^\d/.test(c)) return s + c;

    // Інакше — просто разом
    return `${s} ${c}`;
  }

  return section || cell || null;
}

// 👉 читаємо розміри з різних можливих полів та нормалізуємо до 1 знака
function _readPackageDims(lot) {
  if (!lot) return null;

  const src =
    lot.packageSize ||
    lot.package_size ||
    lot.boxSize ||
    lot.box_size ||
    lot.dimensions ||
    null;

  if (!src || typeof src !== 'object') return null;

  const pick = (...keys) => {
    for (const k of keys) {
      if (src[k] !== undefined && src[k] !== null && String(src[k]).trim() !== '') return src[k];
    }
    return null;
  };

  const _num = (v) => {
    if (v === undefined || v === null || v === '') return null;
    const n = Number(String(v).replace(',', '.'));
    if (!Number.isFinite(n) || n <= 0) return null;
    return Math.round(n * 10) / 10; // 1 знак після коми
  };

  const L = _num(pick('lengthCm','length','L','l','dlugosc','długość'));
  const W = _num(pick('widthCm','width','W','w','szerokosc','szerokość'));
  const H = _num(pick('heightCm','height','H','h','wysokosc','wysokość'));

  if (!L && !W && !H) return null;

  const parts = [];
  if (L) parts.push(L);
  if (W) parts.push(W);
  if (H) parts.push(H);

  return {
    L, W, H,
    pretty: parts.join(' × ') + ' cm'
  };
}

function firstNonEmpty() {
  for (let i = 0; i < arguments.length; i++) {
    const v = arguments[i];
    if (typeof v === 'number') return String(v);
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return null;
}

async function lotDetailsHandler(req, res) {
  try {
    const id = req.params.id;
    const lot = await Lot.findById(id)
      .populate({ path: 'winner', select: '_id name fullName email phone' })
      .lean();

    if (!lot) return res.status(404).send('Lot not found');

    // Inventory safe
    let inv = null;
    try {
      if (Inventory && Inventory.findOne) {
        inv = await Inventory.findOne({ lot: lot._id }).lean();
      }
    } catch (_) {}

    const barcode = inv
      ? (inv.barcode || inv.barCode || inv.BARCODE || inv.upc || inv.sku || null)
      : null;

      const warehouseSection = buildWarehouseSection(inv);
      const dims = _readPackageDims(lot);

    const winner = lot.winner ? {
      id: lot.winner._id,
      name: lot.winner.name || lot.winner.fullName || null,
      email: lot.winner.email || null,
      phone: lot.winner.phone || null
    } : null;


    const dd = lot.deliveryDetails || {};
    const delivery = {
      method: lot.deliveryMethod || 'pickup',
      fullName: pickNonEmpty(dd.fullName, winner && winner.name),
      address: dd.address || null,
    
      // Апартаменти / квартира (багатоканальний мапінг)
      apt: firstNonEmpty(
        dd.apt, dd.apartment, dd.apartament, dd.flat, dd.unit, dd.apartments, dd.room, dd.local
      ),
    
      // ✅ Код домофону (врахували різні назви)
      doorCode: firstNonEmpty(
        dd.doorCode, dd.doorcode, dd['door-code'], dd['door_code'],
        dd.intercom, dd.intercomCode, dd.intercom_code,
        dd.domofon, dd.domofonCode, dd.domofon_code,
        dd.kodDomofonu, dd.kod_domofonu, dd.entryCode, dd.entry_code, dd.code
      ),
    
      // ✅ Коментарі/примітки до доставки (різні назви)
      comments: firstNonEmpty(
        dd.comments, dd.comment, dd.note, dd.notes,
        dd.deliveryComment, dd.deliveryComments, dd.deliveryNotes,
        dd.shippingComment, dd.shippingComments, dd.shippingNotes,
        dd.remark, dd.remarks, dd.uwagi
      ),
    
      postalCode: dd.postalCode || null,
      service: dd.service || null,
      price: (typeof dd.price === 'number') ? dd.price : null,
      trackingNumber: dd.trackingNumber || null,
city: firstNonEmpty(
  dd.city,
  dd.town,
  dd.miejscowosc,
  lot.deliveryDetails?.city,
  lot.city,
  lot.location?.city
)
   };

console.log('📦 DELIVERY DEBUG', {
  dd_city: dd.city,
  lot_delivery_city: lot.deliveryDetails?.city,
  lot_city: lot.city,
  location_city: lot.location?.city,
  final_city: delivery.city
});

    const timeline = lot.sectionDates || {};



// 💰 PAYMENT BREAKDOWN (admin view)
let payment = null;

const serviceFeeDefault = 2;

if (lot.paymentBreakdown && typeof lot.paymentBreakdown === 'object') {

  const price = Number(lot.paymentBreakdown.price || lot.currentPrice || 0);
  const serviceFee = Number(
    lot.paymentBreakdown.serviceFee !== undefined
      ? lot.paymentBreakdown.serviceFee
      : serviceFeeDefault
  );

  const deliveryCost = Number(lot.paymentBreakdown.delivery || 0);
  const debt = Number(lot.paymentBreakdown.debt || 0);

  const baseAmount = price + deliveryCost + serviceFee;
  const vat = Math.round(baseAmount * 0.23 * 100) / 100;

  payment = {
    price,
    vat,
    serviceFee,
    delivery: deliveryCost,
    debt,
    total: Math.round((baseAmount + vat + debt) * 100) / 100
  };

} else {

  // Fallback для старих лотів (щоб нічого не ламалось)

  const price = Number(lot.currentPrice || 0);
  const serviceFee = serviceFeeDefault;
  const deliveryCost =
    (delivery && typeof delivery.price === 'number')
      ? delivery.price
      : 0;

  const baseAmount = price + deliveryCost + serviceFee;
  const vat = Math.round(baseAmount * 0.23 * 100) / 100;

  payment = {
    price,
    vat,
    serviceFee,
    delivery: deliveryCost,
    debt: 0,
    total: Math.round((baseAmount + vat) * 100) / 100
  };
}

const receipt = await Receipt.findOne({ lot: lot._id }).lean();

    res.set('Content-Type', 'text/html; charset=utf-8');
    return res.render(
  'admin/partials/lot-details',
  {
    lot,
    inv,
computed: {
  barcode,
  warehouseSection,
  winner,
  delivery,
  timeline,
  packageDims: dims ? dims.pretty : null,
  payment,
  receiptSent: receipt?.receiptSent || false
}

  },
      (err, html) => {
        if (err) {
          console.error('[lot-details] render error:', err);
          return res.status(500).send('<div style="color:#c00;">Rendering error.</div>');
        }
        res.send(html);
      }
    );
  } catch (e) {
    console.error('[lot-details] error:', e);
    return res.status(500).send('<div style="color:#c00;">Server error.</div>');
  }
}
router.get('/admin/lots/:id/details', isLoggedIn, isAdmin, lotDetailsHandler);
router.get('/lots/:id/details',       isLoggedIn, isAdmin, lotDetailsHandler);

router.post('/test/add-tracking/:id', isLoggedIn, isAdmin, handleAddTracking);


router.post('/send-receipt/:id', isLoggedIn, isAdmin, async (req, res) => {
  try {
    const lot = await Lot.findById(req.params.id)
      .populate('winner')
      .lean();

    if (!lot) return res.status(404).send('Lot not found');
    if (!lot.winner) return res.status(400).send('No buyer');

    const pb = lot.paymentBreakdown || {};

    const price = Number(pb.price || lot.currentPrice || 0);
    const serviceFee = Number(pb.serviceFee || 2);
    const delivery = Number(pb.delivery || 0);
    const debt = Number(pb.debt || 0);

    // ===== VAT ROZBICIE =====
    const lotNet = price;
    const lotVat = +(lotNet * 0.23).toFixed(2);
    const lotGross = +(lotNet + lotVat).toFixed(2);

    const serviceNet = serviceFee;
    const serviceVat = +(serviceNet * 0.23).toFixed(2);
    const serviceGross = +(serviceNet + serviceVat).toFixed(2);

    const deliveryNet = delivery;
    const deliveryVat = +(deliveryNet * 0.23).toFixed(2);
    const deliveryGross = +(deliveryNet + deliveryVat).toFixed(2);

    const totalNet = lotNet + serviceNet + deliveryNet;
    const totalVat = lotVat + serviceVat + deliveryVat;
    const totalGross = totalNet + totalVat + debt;

    const receiptNumber = 'PAR-' + Date.now();

    const receipt = await Receipt.create({
      lot: lot._id,
      buyerName: lot.winner?.name || lot.winner?.fullName || '',
      buyerEmail: lot.winner.email || '',
      buyerPhone: lot.winner.phone || '',
      lotNumber: lot.lotNumber || '',
      lotTitle: lot.title || '',
price: lotNet,
vat: lotVat,
serviceFee: serviceNet,
delivery: deliveryNet,
debt: debt,
total: totalGross,
      receiptNumber,
      issuedAt: new Date()
    });

    // ===== PDF =====
    const fileName = `${receiptNumber}.pdf`;
    const filePath = path.join(__dirname, '../public/receipts', fileName);

    const doc = new PDFDocument({ margin: 40 });
    doc.pipe(fs.createWriteStream(filePath));

    const fontPath = path.join(__dirname, '../assets/fonts/NotoSans-Regular.ttf');
    doc.registerFont('NotoSans', fontPath);
    doc.font('NotoSans');

    const logoPath = path.join(__dirname, '../public/img/logo.png');

    const left = 50;
    const right = 550;
    let y = 50;

// ===== HEADER =====
const logoWidth = 110;
const logoX = 400;

doc.image(logoPath, logoX, y, { width: logoWidth });

// висота логотипу рахується автоматично
const logoHeight = doc.currentLineHeight() + 60;

// текст зліва
doc.fontSize(11);
doc.text(`Paragon numer: ${receiptNumber}`, left, y);
doc.text(`Data wystawienia: ${new Date().toLocaleDateString('pl-PL')}`, left);
doc.text(`Data sprzedaży: ${new Date().toLocaleDateString('pl-PL')}`, left);

// беремо максимальну висоту між логотипом і текстом
y += 100;

// ЛІНІЯ тепер гарантовано нижче
doc.moveTo(left, y).lineTo(right, y).stroke();

y += 20;


    // ===== SELLER =====
    doc.fontSize(12).text('Sprzedawca', left, y, { underline: true });
    doc.fontSize(10);
    doc.text('Vasyl Buriachynskyi', left, y + 15);
    doc.text('ul. Marcina Kasprzaka 31/119');
    doc.text('01-234 Warszawa, Polska');
    doc.text('NIP 5214149239');
    doc.text('kontakt@bidlis.pl');
    doc.text('+48 572 570 566');

    // ===== BUYER =====
    const buyerX = 320;

    doc.fontSize(12).text('Nabywca', buyerX, y, { underline: true });
    doc.fontSize(10);
    doc.text(receipt.buyerName, buyerX, y + 15);
    doc.text(receipt.buyerEmail);
    doc.text(receipt.buyerPhone || '-');
    doc.text(`Nr lotu: ${receipt.lotNumber}`);

    y += 140;

    doc.moveTo(left, y).lineTo(right, y).stroke();
    y += 20;

    // ===== TABLE HEADER =====
    doc.fontSize(10);
    doc.text('LP', 50, y);
    doc.text('Nazwa towaru / usługi', 80, y);
    doc.text('Netto', 350, y);
    doc.text('VAT 23%', 420, y);
    doc.text('Brutto', 480, y);

    y += 15;
    doc.moveTo(left, y).lineTo(right, y).stroke();
    y += 10;

    let lp = 1;

    // ===== LOT =====
    doc.text(lp++, 50, y);
    doc.text(receipt.lotTitle, 80, y, { width: 240 });
    doc.text(lotNet.toFixed(2), 350, y);
    doc.text(lotVat.toFixed(2), 420, y);
    doc.text(lotGross.toFixed(2), 480, y);

    y += doc.heightOfString(receipt.lotTitle, { width: 240 }) + 10;

    // ===== SERVICE =====
    doc.text(lp++, 50, y);
    doc.text('Opłata serwisowa', 80, y);
    doc.text(serviceNet.toFixed(2), 350, y);
    doc.text(serviceVat.toFixed(2), 420, y);
    doc.text(serviceGross.toFixed(2), 480, y);

    y += 20;

    // ===== DELIVERY =====
    if (deliveryNet > 0) {
      doc.text(lp++, 50, y);
      doc.text('Dostawa', 80, y);
      doc.text(deliveryNet.toFixed(2), 350, y);
      doc.text(deliveryVat.toFixed(2), 420, y);
      doc.text(deliveryGross.toFixed(2), 480, y);
      y += 20;
    }

    // ===== DEBT =====
    if (debt > 0) {
      doc.text(lp++, 50, y);
      doc.text('Poprzednie zadłużenie', 80, y);
      doc.text('-', 350, y);
      doc.text('-', 420, y);
      doc.text(debt.toFixed(2), 480, y);
      y += 20;
    }

    // ===== PODSUMOWANIE =====
    y += 10;
    doc.moveTo(300, y).lineTo(right, y).stroke();
    y += 10;

    doc.fontSize(11);
    doc.text('Suma netto:', 350, y);
    doc.text(totalNet.toFixed(2), 480, y);

    y += 15;
    doc.text('VAT 23%:', 350, y);
    doc.text(totalVat.toFixed(2), 480, y);

    y += 15;
    doc.fontSize(13);
    doc.text('RAZEM DO ZAPŁATY:', 350, y);
    doc.text(totalGross.toFixed(2) + ' zł', 480, y);

    y += 40;

    doc.fontSize(9)
      .fillColor('gray')
      .text(
        'Dokument wygenerowany automatycznie przez platformę BidLis.',
        50,
        y,
        { align: 'center', width: 500 }
      );

    doc.end();

    await Receipt.findByIdAndUpdate(receipt._id, {
      pdfPath: `/receipts/${fileName}`
    });
console.log('📧 TRY SEND RECEIPT EMAIL', receipt.buyerEmail);

await sendEmail({
  to: receipt.buyerEmail,
  subject: `Potwierdzenie zakupu ${receipt.receiptNumber}`,
html: `
<div style="font-family: Arial, sans-serif; line-height:1.6; color:#222; max-width:600px; margin:auto">

  <h2 style="color:#111">Potwierdzenie zakupu – BidLis</h2>

  <p>
    Dziękujemy za dokonanie zakupu na platformie <strong>BidLis</strong>.
  </p>

  <p>
    Dokument potwierdzający transakcję został wygenerowany i dołączony do tej wiadomości.
  </p>

  <p>
    <strong>Numer dokumentu:</strong> ${receipt.receiptNumber}
  </p>

  <p>
    W przypadku pytań dotyczących zamówienia prosimy o kontakt z naszym zespołem wsparcia.
  </p>

  <p style="margin-top:30px">
    Z poważaniem,<br>
    <strong>Zespół BidLis</strong>
  </p>

  <hr style="margin-top:40px">

  <p style="font-size:12px; color:#666">
    Ta wiadomość została wygenerowana automatycznie przez system BidLis.
  </p>

</div>
`,

  attachments: [
    {
      filename: fileName,
      path: `https://bidlis.pl/receipts/${fileName}`
    }
  ]
});

await Receipt.findByIdAndUpdate(receipt._id, {
  receiptSent: true
});

    return res.redirect('/admin/lots?section=' + (req.body.section || 'awaiting_payment_confirm'));

  } catch (err) {
    console.error('Receipt error:', err);
    return res.status(500).send('Server error');
  }
});


router.post('/send-receipt-group/:id', isLoggedIn, isAdmin, async (req, res) => {
  try {

    const lot = await Lot.findById(req.params.id)
      .populate('winner')
      .lean();

    if (!lot) return res.status(404).send('Lot not found');

    // якщо лот без групи → використовуємо стандартний чек
    if (!lot.groupToken) {
      return res.redirect('/admin/send-receipt/' + lot._id);
    }

    // знайти всі лоти групи
    const groupLots = await Lot.find({
      groupToken: lot.groupToken
    }).populate('winner').lean();

    if (!groupLots.length) {
      return res.status(404).send('Group lots not found');
    }

    const buyer = groupLots[0].winner;

    // ===== РАХУЄМО СУМИ =====

    let lotNet = 0;

    groupLots.forEach(l => {
      lotNet += Number(l.currentPrice || 0);
    });

    const serviceNet = 2; // одна комісія
    const deliveryNet = Number(groupLots[0]?.paymentBreakdown?.delivery || 0);
    const debt = Number(groupLots[0]?.paymentBreakdown?.debt || 0);

    const lotVat = +(lotNet * 0.23).toFixed(2);
    const serviceVat = +(serviceNet * 0.23).toFixed(2);
    const deliveryVat = +(deliveryNet * 0.23).toFixed(2);

    const lotGross = lotNet + lotVat;
    const serviceGross = serviceNet + serviceVat;
    const deliveryGross = deliveryNet + deliveryVat;

    const totalNet = lotNet + serviceNet + deliveryNet;
    const totalVat = lotVat + serviceVat + deliveryVat;
    const totalGross = totalNet + totalVat + debt;

    const receiptNumber = 'PAR-GRP-' + Date.now();

    const receipt = await Receipt.create({
      lot: lot._id,
      buyerName: buyer?.name || buyer?.fullName || '',
      buyerEmail: buyer?.email || '',
      buyerPhone: buyer?.phone || '',
      lotNumber: 'GROUP',
      lotTitle: 'Zakup grupowy',
price: lotNet,
vat: lotVat,
serviceFee: serviceNet,
delivery: deliveryNet,
debt: debt,
total: totalGross,
      receiptNumber,
      issuedAt: new Date()
    });

    // ===== PDF =====

    const fileName = `${receiptNumber}.pdf`;
    const filePath = path.join(__dirname, '../public/receipts', fileName);

    const doc = new PDFDocument({ margin: 40 });
    doc.pipe(fs.createWriteStream(filePath));

    const fontPath = path.join(__dirname, '../assets/fonts/NotoSans-Regular.ttf');
    doc.registerFont('NotoSans', fontPath);
    doc.font('NotoSans');

    const logoPath = path.join(__dirname, '../public/img/logo.png');

    const left = 50;
    const right = 550;
    let y = 50;

    const logoWidth = 110;
    const logoX = 400;

    doc.image(logoPath, logoX, y, { width: logoWidth });

    doc.fontSize(11);
    doc.text(`Paragon numer: ${receiptNumber}`, left, y);
    doc.text(`Data wystawienia: ${new Date().toLocaleDateString('pl-PL')}`, left);

    y += 100;
    doc.moveTo(left, y).lineTo(right, y).stroke();
    y += 20;

   // ===== SELLER =====
    doc.fontSize(12).text('Sprzedawca', left, y, { underline: true });
    doc.fontSize(10);
    doc.text('Vasyl Buriachynskyi', left, y + 15);
    doc.text('ul. Marcina Kasprzaka 31/119');
    doc.text('01-234 Warszawa, Polska');
    doc.text('NIP 5214149239');
    doc.text('kontakt@bidlis.pl');
    doc.text('+48 572 570 566');

    // ===== BUYER =====
    const buyerX = 320;

    doc.fontSize(12).text('Nabywca', buyerX, y, { underline: true });
    doc.fontSize(10);
    doc.text(receipt.buyerName, buyerX, y + 15);
    doc.text(receipt.buyerEmail);
    doc.text(receipt.buyerPhone || '-');
    doc.text(`Nr lotu: ${receipt.lotNumber}`);

    y += 140;

    doc.moveTo(left, y).lineTo(right, y).stroke();
    y += 20;



    doc.fontSize(10);

    doc.text('LP', 50, y);
    doc.text('Lot', 80, y);
    doc.text('Netto', 350, y);
    doc.text('VAT', 420, y);
    doc.text('Brutto', 480, y);

    y += 15;
    doc.moveTo(left, y).lineTo(right, y).stroke();
    y += 10;

    let lp = 1;


for (const l of groupLots) {

  const net = Number(l.currentPrice || 0);
  const vat = +(net * 0.23).toFixed(2);
  const gross = net + vat;

  const title = `${l.lotNumber} – ${l.title}`;

  doc.text(lp++, 50, y);

  const titleHeight = doc.heightOfString(title, { width: 240 });

  doc.text(title, 80, y, { width: 240 });

  doc.text(net.toFixed(2), 350, y);
  doc.text(vat.toFixed(2), 420, y);
  doc.text(gross.toFixed(2), 480, y);

  y += titleHeight + 10;
}

// ===== SERVICE =====
doc.text(lp++, 50, y);
doc.text('Opłata serwisowa', 80, y);

doc.text(serviceNet.toFixed(2), 350, y);
doc.text(serviceVat.toFixed(2), 420, y);
doc.text(serviceGross.toFixed(2), 480, y);

y += 20;


// ===== DELIVERY =====
if (deliveryNet > 0) {

  doc.text(lp++, 50, y);
  doc.text('Dostawa', 80, y);

  doc.text(deliveryNet.toFixed(2), 350, y);
  doc.text(deliveryVat.toFixed(2), 420, y);
  doc.text(deliveryGross.toFixed(2), 480, y);

  y += 20;
}


// ===== DEBT =====
if (debt > 0) {

  doc.text(lp++, 50, y);
  doc.text('Poprzednie zadłużenie', 80, y);

  doc.text('-', 350, y);
  doc.text('-', 420, y);
  doc.text(debt.toFixed(2), 480, y);

  y += 20;
}

// ===== PODSUMOWANIE =====

y += 10;
doc.moveTo(300, y).lineTo(right, y).stroke();
y += 10;

doc.fontSize(11);

doc.text('Suma netto:', 350, y);
doc.text(totalNet.toFixed(2), 480, y);

y += 15;

doc.text('VAT 23%:', 350, y);
doc.text(totalVat.toFixed(2), 480, y);

y += 15;

doc.fontSize(13);

doc.text('RAZEM DO ZAPŁATY:', 350, y);
doc.text(totalGross.toFixed(2) + ' zł', 480, y);

y += 40;

doc.fontSize(9)
  .fillColor('gray')
  .text(
    'Dokument wygenerowany automatycznie przez platformę BidLis.',
    50,
    y,
    { align: 'center', width: 500 }
  );


    doc.end();

    await Receipt.findByIdAndUpdate(receipt._id, {
      pdfPath: `/receipts/${fileName}`
    });


await sendEmail({
  to: receipt.buyerEmail,
  subject: `Potwierdzenie zakupu ${receipt.receiptNumber}`,
html: `
<div style="font-family: Arial, sans-serif; line-height:1.6; color:#222; max-width:600px; margin:auto">

  <h2 style="color:#111">Potwierdzenie zakupu – BidLis</h2>

  <p>
    Dziękujemy za dokonanie zakupu na platformie <strong>BidLis</strong>.
  </p>

  <p>
    Dokument potwierdzający transakcję został wygenerowany i dołączony do tej wiadomości.
  </p>

  <p>
    <strong>Numer dokumentu:</strong> ${receipt.receiptNumber}
  </p>

  <p>
    W przypadku pytań dotyczących zamówienia prosimy o kontakt z naszym zespołem wsparcia.
  </p>

  <p style="margin-top:30px">
    Z poważaniem,<br>
    <strong>Zespół BidLis</strong>
  </p>

  <hr style="margin-top:40px">

  <p style="font-size:12px; color:#666">
    Ta wiadomość została wygenerowana automatycznie przez system BidLis.
  </p>

</div>
`,

      attachments: [
 
       {
          filename: fileName,
          path: `https://bidlis.pl/receipts/${fileName}`
        }
      ]
    });

// позначити чек як відправлений
await Receipt.findByIdAndUpdate(receipt._id, {
  receiptSent: true
});

// позначити всі лоти групи
await Lot.updateMany(
  { groupToken: lot.groupToken },
  { $set: { receiptSent: true } }
);

    return res.redirect('/admin/lots');

  } catch (err) {

    console.error('Group receipt error:', err);
    res.status(500).send('Server error');

  }
});
router.post('/group-delivery/create-checkout', isLoggedIn, async (req, res) => {
  try {

    const {
      lotIds,
      finalAmount
    } = req.body;

    if (!Array.isArray(lotIds) || !lotIds.length) {
      return res.status(400).send("Brak licytacji do opłaty.");
    }

    const lots = await Lot.find({
      _id: { $in: lotIds },
      winner: req.user._id
    });

    if (!lots.length) {
      return res.status(404).send("Nie znaleziono licytacji.");
    }

    const amountInCents = Math.round(Number(finalAmount) * 100);

    const session = await stripe.checkout.sessions.create({
      payment_method_types: ['card', 'blik'],
      mode: 'payment',

      line_items: [
        {
          price_data: {
            currency: 'pln',
            product_data: {
              name: `BidLis — płatność za ${lots.length} licytacji`
            },
            unit_amount: amountInCents
          },
          quantity: 1
        }
      ],

      success_url: `${process.env.BASE_URL}/payment-success`,
      cancel_url: `${process.env.BASE_URL}/payment-cancel`,

      metadata: {
        userId: req.user._id.toString(),
        type: "group_delivery",
        lotIds: JSON.stringify(lotIds)
      }
    });

    res.json({ url: session.url });

  } catch (err) {
    console.error("❌ GROUP STRIPE ERROR:", err);
    res.status(500).send("Stripe error");
  }
});


router.get('/receipts', isLoggedIn, isAdmin, async (req, res) => {
  try {

    const { month } = req.query;

    let filter = {};

    if (month) {
      const start = new Date(month + '-01');
      const end = new Date(start);
      end.setMonth(end.getMonth() + 1);

      filter.issuedAt = {
        $gte: start,
        $lt: end
      };
    }

    const receipts = await Receipt.find(filter)
      .sort({ issuedAt: -1 })
      .lean();

    res.render('admin/receipts', { receipts, month });

  } catch (err) {
    console.error(err);
    res.status(500).send('Server error');
  }
});



router.get('/receipts/export', isLoggedIn, isAdmin, async (req, res) => {
  try {
    const { month } = req.query;

    if (!month) {
      return res.status(400).send('Month is required');
    }

    const PDFDocument = require('pdfkit');
    const path = require('path');

    // ===== ДАТИ =====
    const start = new Date(month + '-01');
    const end = new Date(start);
    end.setMonth(end.getMonth() + 1);

    // ===== ДАНІ =====
    const receipts = await Receipt.find({
      issuedAt: {
        $gte: start,
        $lt: end
      }
    }).sort({ issuedAt: 1 }).lean();

    if (!receipts.length) {
      return res.status(404).send('No receipts for this month');
    }

    // ===== PDF =====
    const doc = new PDFDocument({ margin: 40 });

    const fontPath = path.join(__dirname, '../assets/fonts/NotoSans-Regular.ttf');
    doc.registerFont('NotoSans', fontPath);
    doc.font('NotoSans');

    // STREAM в браузер
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename=report-${month}.pdf`);
    doc.pipe(res);

    const formatDate = (d) => new Date(d).toLocaleDateString('pl-PL');

    // ===== HEADER =====
    doc.fontSize(16).text('Zestawienie sprzedaży', { align: 'center' });
    doc.moveDown(0.5);

    doc.fontSize(11).text(
      `Okres: ${formatDate(start)} - ${formatDate(end)}`,
      { align: 'center' }
    );

    doc.moveDown(2);

    // ===== SELLER =====
    doc.fontSize(10);
    doc.text('Sprzedawca: Vasyl Buriachynskyi');
    doc.text('NIP: 5214149239');

    let totalSum = 0;

    // ===== LISTA =====
    receipts.forEach((r) => {

      doc.moveDown(2);
      doc.moveTo(50, doc.y).lineTo(550, doc.y).stroke();
      doc.moveDown(1);

      // HEADER
      doc.fontSize(11).text(`Paragon: ${r.receiptNumber}`);
      doc.text(`Data: ${formatDate(r.issuedAt)}`);

      doc.moveDown(0.5);

      // BUYER
      doc.fontSize(10);
      doc.text(`Nabywca: ${r.buyerName || '-'}`);

      doc.moveDown(0.5);

      // ===== ДАНІ =====
      const net = r.price || 0;
      const vat = r.vat || 0;
      const gross = net + vat;

      const service = r.serviceFee || 0;
      const delivery = r.delivery || 0;
      const debt = r.debt || 0;

      const total = r.total || (net + vat + service + delivery + debt);

      totalSum += total;

      // ===== ОДИН РЯДОК =====
      doc.fontSize(10).text(
        `Towar: ${r.lotTitle || '-'} | Netto: ${net.toFixed(2)} zł | VAT 23%: ${vat.toFixed(2)} zł | Brutto: ${gross.toFixed(2)} zł`
      );

      doc.moveDown(0.3);

      doc.text(
        `Serwis: ${service.toFixed(2)} zł | Dostawa: ${delivery.toFixed(2)} zł` +
        (debt > 0 ? ` | Dług: ${debt.toFixed(2)} zł` : '')
      );

      doc.moveDown(0.3);

      doc.fontSize(11).text(
        `RAZEM: ${total.toFixed(2)} zł`,
        { align: 'right' }
      );

    });

    // ===== SUMA =====
    doc.moveDown(2);

    doc.fontSize(12).text(
      `Łączna kwota: ${totalSum.toFixed(2)} zł`,
      { align: 'right' }
    );

    doc.end();

  } catch (err) {
    console.error(err);
    res.status(500).send('Server error');
  }
});



module.exports = router;

