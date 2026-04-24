const express = require('express');
const router = express.Router();
const Lot = require('../models/lot');
const User = require('../models/user');
const bcrypt = require('bcrypt'); // для зміни пароля
const Invoice = require('../models/invoice');
const sendInvoiceToWinner = require('../utils/invoiceMailer'); // не забудь підключити
const Debt = require('../models/Debt');
const mongoose = require('mongoose');
const { mapDeliveryMethodToName } = require('../utils/deliveryUtils');
const { getDeliveryPrice } = require('../utils/deliveryUtils');
const { generateInvoiceId } = require('../utils/generateInvoiceId');


function normalizeObjectIds(input) {
  if (!input) return [];

  const arr = Array.isArray(input) ? input : [input];

  return arr.map(item => {
    try {
      // Якщо це вже ObjectId
      if (item instanceof mongoose.Types.ObjectId) {
        return item;
      }

      // Якщо це об'єкт з _id або id
      if (typeof item === 'object' && item !== null) {
        const id = item._id || item.id;
        if (typeof id === 'string' && /^[a-fA-F0-9]{24}$/.test(id)) {
          return new mongoose.Types.ObjectId(id);
        }
      }

      // Якщо це щось інше — привести до рядка
      const strId = item?.toString?.();
      if (typeof strId === 'string' && /^[a-fA-F0-9]{24}$/.test(strId)) {
        return new mongoose.Types.ObjectId(strId);
      }

      throw new Error(`❌ Невалідний ObjectId: ${JSON.stringify(item)}`);
    } catch (err) {
      throw new Error(`❌ Помилка при обробці ObjectId: ${JSON.stringify(item)} (${err.message})`);
    }
  });
}

// Middleware перевірки авторизації
function isLoggedIn(req, res, next) {
  if (!req.user) {
    return res.redirect('/login');
  }
  next();
}

// GET /my-account – показ профілю
router.get('/my-account', isLoggedIn, async (req, res) => {
  try {
    const user = await User.findById(req.user._id);
    res.render('user/profile', { user, error: null, success: null });
  } catch (err) {
    console.error("Помилка завантаження профілю:", err);
    res.status(500).send("Błąd serwera");
  }
});


// PUT оновлення профілю
router.post('/my-account', isLoggedIn, async (req, res) => {
  const { name, email, phone, address } = req.body;
  try {
    await User.findByIdAndUpdate(req.user._id, {
      name,
      email,
      phone,
      address
    });
    res.redirect('/my-account');
  } catch (err) {
    console.error('Помилка оновлення профілю:', err);
    res.status(500).send('Błąd serwera');
  }
});

// PUT зміна пароля
router.post('/change-password', isLoggedIn, async (req, res) => {
  const { currentPassword, newPassword } = req.body;

  const user = await User.findById(req.user._id);
  const match = await bcrypt.compare(currentPassword, user.password);
  if (!match) {
    return res.render('user/profile', { user, error: 'Błędne aktualne hasło' });
  }

  const hashed = await bcrypt.hash(newPassword, 10);
  user.password = hashed;
  await user.save();

  res.render('user/profile', { user, success: 'Hasło zostało zmienione' });
});



router.get('/my-bids', async (req, res) => {
  if (!req.user) return res.redirect('/login');

  const { sort } = req.query;
  const page = parseInt(req.query.page) || 1;
  const ITEMS_PER_PAGE = 50;

  try {
    const now = new Date();
    const hideBefore = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const userId = req.user._id;

    // Відразу фільтруємо на рівні Mongo: тільки мої лоти і тільки активні або завершені ≤24 год тому
    const lots = await Lot.find({
      'bids.user._id': userId,
      $or: [
        { endTime: { $exists: false } },
        { endTime: { $gt: now } },
        { $and: [{ endTime: { $lte: now } }, { endTime: { $gt: hideBefore } }] }
      ]
    }).lean();

    // Збагачуємо прапорцями
    const withFlags = lots.map(lot => {
      const endTime = lot.endTime ? new Date(lot.endTime) : null;
      const isActive = !endTime || endTime > now;
      const endedRecently = !!endTime && endTime <= now && endTime > hideBefore;

      const highestBid = (lot.bids && lot.bids.length) ? lot.bids[lot.bids.length - 1] : null;
      const userLeading = !!(highestBid && highestBid.user && highestBid.user._id
        && highestBid.user._id.toString() === userId.toString());

      return { ...lot, _flags: { isActive, endedRecently, userLeading }, endTimeObj: endTime };
    });

    // Сортування під фільтри з випадайки зберігаємо, але дефолт змінюємо на: програю → виграю → завершені
    let sorted;
    if (sort === 'userLeading') {
      // Тільки активні, де я веду
      sorted = withFlags
        .filter(x => x._flags.isActive && x._flags.userLeading)
        .sort((a, b) => new Date(a.endTimeObj || 0) - new Date(b.endTimeObj || 0));
    } else if (sort === 'userLosing') {
      // Тільки активні, де я програю
      sorted = withFlags
        .filter(x => x._flags.isActive && !x._flags.userLeading)
        .sort((a, b) => new Date(a.endTimeObj || 0) - new Date(b.endTimeObj || 0));
    } else if (sort === 'highestBid') {
      sorted = withFlags.sort((a, b) => (b.currentPrice || 0) - (a.currentPrice || 0));
    } else if (sort === 'lowestBid') {
      sorted = withFlags.sort((a, b) => (a.currentPrice || 0) - (b.currentPrice || 0));
    } else {
      // ДЕФОЛТ: Усі АКТИВНІ за endTime ↑ (без endTime — в кінці активних) → ЗАВЕРШЕНІ (≤24 год) внизу
      const active = withFlags
        .filter(x => x._flags.isActive)
        .sort((a, b) => {
          const aT = a.endTimeObj ? a.endTimeObj.getTime() : Number.MAX_SAFE_INTEGER;
          const bT = b.endTimeObj ? b.endTimeObj.getTime() : Number.MAX_SAFE_INTEGER;
          return aT - bT; // скоро закінчуються → пізніше
        });
    
      const ended = withFlags
        .filter(x => x._flags.endedRecently)
        .sort((a, b) => {
          // всередині завершених можна показувати найсвіжіші спочатку (але вони все одно внизу)
          const aT = a.endTimeObj ? a.endTimeObj.getTime() : 0;
          const bT = b.endTimeObj ? b.endTimeObj.getTime() : 0;
          return bT - aT; // новіше завершені вище серед завершених
        });
    
      sorted = [...active, ...ended];
    }

    // ПАГІНАЦІЯ
    const totalLots = sorted.length;
    const totalPages = Math.ceil(totalLots / ITEMS_PER_PAGE);
    const paginated = sorted.slice((page - 1) * ITEMS_PER_PAGE, page * ITEMS_PER_PAGE);

    // Рендер без змін розмітки/стилів
    res.render('user/my-bids', {
      user: req.user,
      lots: paginated,
      sort,
      currentPage: page,
      totalPages
    });
  } catch (err) {
    console.error('Błąd przy ładowaniu licytacji:', err);
    res.status(500).send('Błąd serwera');
  }
});


router.get('/my-wins', isLoggedIn, async (req, res) => {
  try {
    const userId = req.user._id;
    const now = new Date();
    const filter = (req.query.filter || 'all').toLowerCase();

    console.log('[/my-wins] userId=', String(userId), 'filter=', filter);

    // 1) Backfill winner
    const endedLots = await Lot.find({
      endTime: { $lt: now },
      $or: [{ winner: null }, { winner: { $exists: false } }],
      'bids.0': { $exists: true }
    }, { bids: 1 });

    console.log('[/my-wins] endedLots to fix winner count=', endedLots.length);

    const ops = [];
    for (const lot of endedLots) {
      const lastBid = lot.bids?.[lot.bids.length - 1];
      const winnerId = lastBid?.user?._id || lastBid?.user;
      if (winnerId) {
        ops.push({ updateOne: { filter: { _id: lot._id }, update: { $set: { winner: winnerId } } } });
      }
    }
    if (ops.length) {
      const bw = await Lot.bulkWrite(ops);
      console.log('[/my-wins] winners bulkWrite result:', bw.result || bw);
    }

    // 1.5) Нормалізація: якщо користувач виграв і позначив оплату (pending/awaiting_admin_confirmation),
// але orderStatus ще не переведений — переведемо в 'awaiting_payment_confirmation'
await Lot.updateMany(
  {
    winner: userId,
    paymentStatus: { $in: ['pending', 'awaiting_admin_confirmation'] },
    $or: [
      { orderStatus: { $exists: false } },
      { orderStatus: null },
      { orderStatus: '' },
      { orderStatus: 'payment_required' }
    ]
  },
  { $set: { orderStatus: 'awaiting_payment_confirmation' } }
);

    // 2) Ваші виграші
    const lots = await Lot.find({ winner: userId, endTime: { $lt: now } }).lean();
    console.log('[/my-wins] raw lots count=', lots.length);

    if (!lots.length) {
      return res.render('user/my-wins', { lots: [], user: req.user, filter });
    }

  // 3) Invoices 1 запитом (підтримка invoice.lot та invoice.lots)
const lotIds = lots.map(l => l._id);

const invoices = await Invoice.find(
  { $or: [{ lot: { $in: lotIds } }, { lots: { $in: lotIds } }] },
  { lot: 1, lots: 1, status: 1 }
).lean();

const paidLotIdSet = new Set();
for (const inv of invoices) {
  if (inv.status === 'paid') {
    if (inv.lot) paidLotIdSet.add(String(inv.lot));
    if (Array.isArray(inv.lots)) {
      for (const l of inv.lots) paidLotIdSet.add(String(l));
    }
  }
}
console.log('[/my-wins] invoices found=', invoices.length, 'paidLots=', paidLotIdSet.size);

// Глобальні дефолти для UI
const INITIAL_WINDOW_DAYS = 5;   // перше вікно (після виграшу)
const RETRY_WINDOW_DAYS   = 2;   // повторна оплата

const prepared = lots.map(lot => {
  let baseDate, windowDays;

  if (lot.paymentWindowStartedAt) {
    // Повторне вікно
    baseDate   = new Date(lot.paymentWindowStartedAt);
    windowDays = typeof lot.paymentWindowDays === 'number'
      ? lot.paymentWindowDays                   // явне значення з лота
      : RETRY_WINDOW_DAYS;                      // дефолт 1 день, якщо не заповнено
  } else if (lot.endTime) {
    // Перше вікно — від endTime
    baseDate   = new Date(lot.endTime);
    windowDays = INITIAL_WINDOW_DAYS;           // 5 днів
  } else {
    baseDate   = null;
    windowDays = INITIAL_WINDOW_DAYS;
  }

  const deadline = baseDate
    ? new Date(baseDate.getTime() + windowDays * 24 * 60 * 60 * 1000)
    : null;

  
  // решта вашого коду нижче без змін...
  // “Інвойс є” залишимо для сумісності з іншими перевірками інтерфейсу
const hasInvoice = paidLotIdSet.has(String(lot._id)); // тепер означає “є ОПЛАЧЕНИЙ інвойс”
const isPaid = (lot.paymentStatus === 'paid') || hasInvoice;

const orderStatus = lot.orderStatus || null;
const shippingSelected = (typeof lot.shippingSelected === 'string')
  ? (lot.shippingSelected.toLowerCase() === 'true')
  : Boolean(lot.shippingSelected);

const hasCourierNoTracking =
  (lot.deliveryMethod === 'courier') &&
  (!lot.deliveryDetails || !lot.deliveryDetails.trackingNumber);

  const hasUnpaidTimer =
  (lot.paymentStatus === 'unpaid') &&
  (deadline && deadline > now);

// ОФОРМЛЕНО — більш стримано (щоб “псевдо‑оформлені” не плуталися з таймерами)
const isArranged =
  ['paid', 'pending'].includes(lot.paymentStatus) &&
  typeof lot.deliveryMethod === 'string' &&   // ⬅️ додано &&
  lot.deliveryDetails &&
  typeof lot.deliveryDetails === 'object' &&
  (
    lot.deliveryDetails.fullName ||
    lot.deliveryDetails.address ||
    lot.deliveryDetails.service
  ) &&
  [
    'pending',
    'payment_required',
    'paid_waiting_pickup',
    'paid_waiting_shipment',
    'awaiting_tracking',
    'ready_for_pickup',
    'shipped',
    'awaiting_admin_confirmation',
    'awaiting_payment_confirmation'
  ].includes(orderStatus);


// Пояснення, ЧОМУ оформлено / ЧОМУ таймер
const arrangedReason = isArranged ? (
  lot.paymentStatus === 'pending' ? 'pending' :
  orderStatus === 'payment_required' ? 'payment_required' :
  orderStatus === 'awaiting_payment_confirmation' ? 'awaiting_payment_confirmation' : // ⬅️ ДОДАНО
  orderStatus === 'paid_waiting_pickup' ? 'paid_waiting_pickup' :
  orderStatus === 'awaiting_tracking' ? 'awaiting_tracking' :
  orderStatus === 'ready_for_pickup' ? 'ready_for_pickup' :
  orderStatus === 'shipped' ? 'shipped' :
  hasCourierNoTracking ? 'courier_no_tracking' : 'unknown'
) : null;

const timerReason = hasUnpaidTimer ? 'unpaid_and_active_deadline' : null;

// Для вкладки "Оформлені"
const awaitsAction =
  isArranged && (
    lot.paymentStatus === 'pending' ||
    orderStatus === 'payment_required' ||
    orderStatus === 'awaiting_payment_confirmation' ||
    orderStatus === 'paid_waiting_pickup' ||
    orderStatus === 'awaiting_tracking' ||
    orderStatus === 'ready_for_pickup' ||
    hasCourierNoTracking
  );

  const isExpiredUnpaid =
  lot.paymentStatus === 'unpaid' &&
  deadline && deadline < now;

const isReceived = lot.orderStatus === 'received_by_client';
const receivedAt = lot.updatedAt && isReceived ? new Date(lot.updatedAt) : null;
const receivedExpired = receivedAt && (now.getTime() - receivedAt.getTime()) > (24 * 60 * 60 * 1000);

return {
  ...lot,
  deadline,
  isPaid,
  isArranged,
  arrangedReason,
  hasUnpaidTimer,
  timerReason,
  awaitsAction,
  isExpiredUnpaid,
  isReceived,
  receivedAt,
  receivedExpired
};

    });

    console.log('=== DЕТАЛЬНА ПЕРЕВІРКА МОЇ ВИГРАШІ ===');
for (const lot of prepared) {
  if (
    typeof lot.title === 'string' &&
    (lot.title.toLowerCase().includes('new') || lot.title.toLowerCase().includes('e'))
  ) {
    console.log(`[CHECK] ${lot.title}`, {
      paymentStatus: lot.paymentStatus,
      orderStatus: lot.orderStatus,
      deliveryMethod: lot.deliveryMethod,
      deliveryDetails: lot.deliveryDetails,
      shippingSelected: lot.shippingSelected,
      isArranged: lot.isArranged,
      arrangedReason: lot.arrangedReason
    });
  }
}

    for (const lot of prepared) {
      if (lot.isArranged && !lot.hasUnpaidTimer) {
        console.log('✔️ Arranged lot:', {
          id: lot._id,
          title: lot.title,
          paymentStatus: lot.paymentStatus,
          orderStatus: lot.orderStatus,
          shippingSelected: lot.shippingSelected,
          deliveryMethod: lot.deliveryMethod,
          deliveryDetails: lot.deliveryDetails,
          isArranged: lot.isArranged,
          awaitsAction: lot.awaitsAction,
          arrangedReason: lot.arrangedReason
        });
      } else if (!lot.isArranged && lot.hasUnpaidTimer) {
        console.log('⏱️ Unpaid Timer lot:', {
          id: lot._id,
          title: lot.title,
          paymentStatus: lot.paymentStatus,
          orderStatus: lot.orderStatus,
          deadline: lot.deadline,
          timerReason: lot.timerReason
        });
      }
    }
    // 5) Фільтри/сортування
    let displayLots = [];

    if (filter === 'arranged') {
      displayLots = prepared.filter(l =>
        l.isArranged === true &&
        !l.isExpiredUnpaid &&
        !l.receivedExpired &&
        ['paid', 'pending'].includes(l.paymentStatus)
      );
    
      console.log('[/my-wins] arranged filter count=', displayLots.length, ' timersInside=', displayLots.filter(x => x.hasUnpaidTimer).length);

displayLots.sort((a, b) => {
const aD = a.deadline ? Number(a.deadline) : Infinity;
const bD = b.deadline ? Number(b.deadline) : Infinity;
if (aD !== bD) return aD - bD;
const aU = a.updatedAt ? Number(new Date(a.updatedAt)) : 0;
const bU = b.updatedAt ? Number(new Date(b.updatedAt)) : 0;
return bU - aU;
});

} else {
// Додаємо groupKey + ключі сорту на сервері
const withGroup = prepared
  .filter(l => !l.isExpiredUnpaid && !l.receivedExpired)
  .map(l => {

 let groupKey, groupReason;
// якщо є активний таймер — завжди у групу А (нагору), навіть якщо arranged
if (l.hasUnpaidTimer) { groupKey = 0; groupReason = 'timer_overrides'; }
else if (!l.isArranged) { groupKey = 1; groupReason = 'not_arranged_no_timer'; }
else { groupKey = 2; groupReason = 'arranged'; }
const deadlineTs = l.deadline ? Number(l.deadline) : Infinity;
const updatedTs  = l.updatedAt ? Number(new Date(l.updatedAt)) : 0;
const timeLeftMs = l.deadline ? (Number(l.deadline) - Number(new Date())) : null;
return { ...l, groupKey, groupReason, deadlineTs, updatedTs, timeLeftMs };
});


// Стабільне єдине сортування
withGroup.sort((a, b) => {
if (a.groupKey !== b.groupKey) return a.groupKey - b.groupKey; // A→B→C
if (a.deadlineTs !== b.deadlineTs) return a.deadlineTs - b.deadlineTs; // менший timeLeft — вище
return b.updatedTs - a.updatedTs; // свіжіші вище
});

const tail = withGroup.slice(-8).map(x => ({
id: String(x._id),
group: x.groupKey,
groupReason: x.groupReason,
hasUnpaidTimer: x.hasUnpaidTimer,
isArranged: x.isArranged,
arrangedReason: x.arrangedReason,
timeLeftMs: x.timeLeftMs
}));
console.log('[/my-wins] tail(8):', tail);

// Перевірка: чи послідовність груп не ламається?
let brokenAt = -1;
for (let i = 1; i < withGroup.length; i++) {
if (withGroup[i].groupKey < withGroup[i - 1].groupKey) { brokenAt = i; break; }
}
const A = withGroup.filter(x => x.groupKey === 0).length;
const B = withGroup.filter(x => x.groupKey === 1).length;
const C = withGroup.filter(x => x.groupKey === 2).length;

console.log('[/my-wins] all groups: A(withTimer)=', A, 'B(noTimer)=', B, 'C(arranged)=', C,
        ' brokenAtIndex=', brokenAt);

displayLots = withGroup;
}

// 6) Рендер
res.render('user/my-wins', { lots: displayLots, user: req.user, filter });

} catch (err) {
console.error('❌ Помилка в /my-wins:', err);
res.status(500).send('Błąd serwera');
}
});


const crypto = require('crypto'); // для генерації groupToken


router.get('/payment-success-group', isLoggedIn, async (req, res) => {
console.log('🚨 STEP 7 - PAYMENT SUCCESS GROUP');
console.log('query:', req.query);
console.log('user:', req.user._id);

const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);


const lotIdsParam = req.query.lots;
const paymentIntentId = req.query.payment_intent;

// 1. перевірка lotIds ПЕРШОЮ
if (!lotIdsParam) {
  console.log("❌ Stripe redirect without lotIds");
  return res.redirect('/my-wins');
}

// 2. перевірка paymentIntent
if (!paymentIntentId) {
  console.log('❌ No payment_intent');
  return res.redirect('/my-wins');
}

// 3. запит до Stripe
const paymentIntent = await stripe.paymentIntents.retrieve(paymentIntentId);

console.log('🧪 STRIPE STATUS:', paymentIntent.status);

// 4. головна перевірка
if (paymentIntent.status !== 'succeeded') {
  console.log('❌ Payment NOT completed');
  return res.redirect('/my-wins');
}

// 5. тільки тепер працюємо з лотами
const lotIds = lotIdsParam.split(',');

const lots = await Lot.find({
  _id: { $in: lotIds },
  winner: req.user._id
});

console.log('🧪 STEP 8 - LOTS FOUND');
console.log(lots.map(l => ({
  id: l._id,
  paymentStatus: l.paymentStatus
})));



  if (!lots.length) {
    return res.redirect('/my-wins');
  }

for (const lot of lots) {
  if (lot.paymentStatus === 'paid') continue;

  lot.paymentStatus = 'pending';
  lot.orderStatus = 'pending';
  lot.paidAt = new Date();

  await lot.save();
}

  res.render('user/payment-confirmation', {
    user: req.user,
    lots,
    paymentMethod: 'stripe'
  });

});

router.get('/payment-confirmation', isLoggedIn, async (req, res) => {

  const lots = await Lot.find({
    winner: req.user._id
  }).sort({ createdAt: -1 }).limit(10);

  res.render('user/payment-confirmation', {
    user: req.user,
    lots,
    paymentMethod: 'stripe'
  });

});

router.post('/payment-confirmation', isLoggedIn, async (req, res) => {
  try {
    const {
      selectedLots,
      paymentMethod,
      deliveryMethod,
      shippingService,
      fullName,
      address,
      city,
      postalCode,
      notes,
      deliveryPrice
    } = req.body;

    if (!selectedLots || (Array.isArray(selectedLots) && selectedLots.length === 0)) {
      return res.status(400).send("Brak wybranych licytacji.");
    }

if (!['blik','card','przelew','stripe'].includes(paymentMethod)) {
  return res.send("Nie wybrano poprawnej metody płatności.");
}

    const selectedLotIds = normalizeObjectIds(selectedLots);
    const lots = await Lot.find({ _id: { $in: selectedLotIds } });

    if (lots.length !== selectedLotIds.length) {
      return res.status(404).send("Niektóre licytacje nie zostały znalezione.");
    }

    const unauthorizedLots = lots.filter(lot => !lot.winner.equals(req.user._id));
    if (unauthorizedLots.length > 0) {
      return res.status(403).send("Nie masz dostępu do niektórych licytacji.");
    }

    // 🧾 Упевнюємось, що в кожного лота є метод доставки
    const lotsWithoutDelivery = lots.filter(lot => !lot.deliveryMethod && !deliveryMethod);
    if (lotsWithoutDelivery.length > 0) {
      return res.status(400).send("Niektóre licytacje nie mają wybranej metody dostawy.");
    }

    const token = lots.length > 1 ? crypto.randomBytes(6).toString('hex') : null;

    const deliveryPriceFloat = parseFloat(deliveryPrice);
const finalDeliveryPrice = isNaN(deliveryPriceFloat) ? 0 : deliveryPriceFloat;

    console.log('📦 DEBUG PAYMENT:');
console.log('💳 paymentMethod:', paymentMethod);
console.log('🚚 deliveryMethod:', deliveryMethod);
console.log('🚚 shippingService:', shippingService);
console.log('💸 deliveryPrice (as received):', deliveryPrice);

    for (const lot of lots) {
      lot.deliveryMethod = lot.deliveryMethod || deliveryMethod || 'pickup';
      lot.paymentMethodType = paymentMethod;
      lot.paymentStatus = 'pending';
      lot.orderStatus = 'pending';
      if (token) {
        lot.groupToken = token; // лише якщо кілька лотів
      }
      lot.shippingSelected = true;

      console.log('✅ Final parsed delivery price:', finalDeliveryPrice);

      lot.deliveryDetails = {
        fullName: fullName || req.user.name || 'Nieznane imię',
        address: address || 'Brak adresu',
city: city || lot.deliveryDetails?.city || '',
  postalCode: postalCode || '',
        notes: notes || '',
        service: shippingService || deliveryMethod || 'pickup',
        price: finalDeliveryPrice
      };
console.log('SAVE 1:', lot.deliveryDetails);

      await lot.save();
    }

    res.render('user/payment-confirmation', {
      user: req.user,
      lots,
      paymentMethod
    });

  } catch (err) {
    console.error('❌ Błąd przy potwierdzeniu płatności:', err);
    res.status(500).send('Błąd serwera');
  }
});





router.post('/finalize-delivery', isLoggedIn, async (req, res) => {
  const {
    selectedLots,
    deliveryMethod,
    pickupName,
    fullName,
    address,
    city,
    postalCode,
    notes,
    shippingService,
    paymentMethodType,
    deliveryPrice
  } = req.body;

console.log('🧪 STEP 9 - FINALIZE INPUT');
console.log({
  selectedLots,
  deliveryMethod,
  shippingService,
  deliveryPrice
});

  console.log('🚚 DEBUG DELIVERY INFO:');
console.log('📦 deliveryMethod:', deliveryMethod);
console.log('🏷 shippingService:', shippingService);
console.log('💸 deliveryPrice (raw):', deliveryPrice);
console.log('💸 deliveryPrice (as number):', Number(deliveryPrice));

  let normalizedDeliveryMethod = deliveryMethod;

  // Нормалізуємо значення доставки, щоб не було різних назв типу "Odbiór osobisty"
  if (deliveryMethod === 'Odbiór osobisty') {
    normalizedDeliveryMethod = 'pickup';
  } else if (!deliveryMethod || deliveryMethod === 'courier') {
    // Якщо це доставка, вказуємо точну назву з shippingService (наприклад, InPost, DHL)
    normalizedDeliveryMethod = shippingService?.trim() || 'courier';
    }
  try {
    console.log('================== DEBUG selectedLots ==================');
    console.log('🔍 typeof selectedLots:', typeof selectedLots);
    console.log('🔍 selectedLots instanceof Array:', selectedLots instanceof Array);
    console.log('🔍 selectedLots ===>', selectedLots);
    console.log('🔍 JSON.stringify(selectedLots):', JSON.stringify(selectedLots, null, 2));
    if (Array.isArray(selectedLots)) {
      selectedLots.forEach((el, i) => {
        console.log(`🔸 selectedLots[${i}] =`, el, '| typeof:', typeof el);
        if (typeof el === 'object') {
          console.log(`   └ 📌 Object.keys:`, Object.keys(el));
        }
      });
    }
    console.log('=========================================================');
    
    const selectedLotIds = normalizeObjectIds(selectedLots);
    console.log('🔍 selectedLots перед перетворенням:', selectedLots);

    const lots = await Lot.find({ _id: { $in: selectedLotIds } }).lean();

    // 🔒 Якщо не знайдено жодного лота
    if (!lots.length) {
      return res.status(404).send('Nie znaleziono licytacji.');
    }

    // 🔒 Перевірка: чи всі лоти належать поточному користувачу
    const unauthorizedLot = lots.find(lot => String(lot.winner) !== String(req.user._id));
    if (unauthorizedLot) {
      return res.status(403).send('Nie masz dostępu do jednej z licytacji.');
    }

    let totalPrice = 0;
    let commissionTotal = 0;
    lots.forEach(lot => {
      totalPrice += lot.currentPrice;
    });
    

    // ✅ Отримуємо борги
    const unpaidDebts = await Debt.find({ user: req.user._id, isPaid: false }).populate('lotId');
    
    const debtTotal = unpaidDebts.reduce((sum, d) => sum + d.amount, 0);
   
const deliveryCost = normalizedDeliveryMethod === 'pickup'
  ? 0
  : Number(deliveryPrice) || 0;


    const serviceFee = 2;

const baseAmount = totalPrice + deliveryCost + serviceFee;
const vatTotal = +(baseAmount * 0.23).toFixed(2);

const finalAmount = +(totalPrice + vatTotal + debtTotal + deliveryCost + serviceFee).toFixed(2);
console.log('🧪 STEP 10 - FINALIZE CALC');
console.log({
  totalPrice,
  deliveryCost,
  serviceFee,
  vatTotal,
  debtTotal,
  finalAmount
});

    
    res.render('user/finalize-delivery', {
      lots,
      delivery: {
        price: deliveryCost,
        service: shippingService || null
      },
      deliveryMethod: normalizedDeliveryMethod,
      pickupName,
      fullName,
      address,
      postalCode,
      city,
      notes,
      vatTotal,
      debtTotal,
      serviceFee,
      paymentMethodType,
      finalAmount,
      debts: unpaidDebts.map(d => ({
        title: d.lotId?.title || 'Nieznany tytuł',
        amount: d.amount,
        description: d.description,
        endTime: d.lotId?.endTime || null
      }))
    });

  } catch (err) {
    console.error('❌ finalize-delivery error:', err);
    res.status(500).send('Błąd serwera');
  }
});



router.post('/group-delivery/summary', isLoggedIn, async (req, res) => {
  try {
    const {
      selectedLots,
      deliveryMethod,
      pickupName,
      fullName,
      address,
      city,
      postalCode,
      notes,
      shippingService,
      deliveryPrice
    } = req.body;

console.log('🧪 STEP 1 - SUMMARY INPUT');
console.log('selectedLots:', selectedLots);
console.log('deliveryMethod:', deliveryMethod);
console.log('shippingService:', shippingService);
console.log('deliveryPrice:', deliveryPrice);
console.log('typeof deliveryPrice:', typeof deliveryPrice);

    let finalDeliveryMethod = deliveryMethod;

if (deliveryMethod === 'courier' && shippingService) {
  finalDeliveryMethod = shippingService;
} else if (deliveryMethod === 'pickup') {
  finalDeliveryMethod = 'pickup';
}

    const selectedLotIds = normalizeObjectIds(selectedLots);

    console.log('🔍 selectedLots перед перетворенням:', selectedLots);
    const lots = await Lot.find({ _id: { $in: selectedLotIds } }).lean();

    if (!lots.length) {
      return res.status(404).send('❌ Nie znaleziono licytacji.');
    }

    // 🔒 Перевірка: чи всі лоти виграні цим користувачем
    const unauthorizedLot = lots.find(lot => String(lot.winner) !== String(req.user._id));
    if (unauthorizedLot) {
      return res.status(403).send('⛔ Nie masz dostępu do jednej z licytacji.');
    }

    const lotTotal = lots.reduce((sum, lot) => sum + lot.currentPrice, 0);

 const deliveryCost = deliveryMethod === 'courier' ? Number(deliveryPrice) || 0 : 0;
console.log('🧪 SUMMARY DEBUG');
console.log({
  deliveryMethod,
  shippingService,
  deliveryPrice,
  deliveryCost
});

console.log('🧪 STEP 2 - DELIVERY CALC');
console.log('deliveryMethod:', deliveryMethod);
console.log('deliveryPrice:', deliveryPrice);
console.log('deliveryCost:', deliveryCost);
    // ⏳ Отримати активні борги
    const unpaidDebts = await Debt.find({ userId: req.user._id, isPaid: false }).populate('lotId');

    const debtTotal = unpaidDebts.reduce((sum, d) => sum + d.amount, 0);
    const finalAmount = +(lotTotal + deliveryCost + debtTotal).toFixed(2);
console.log('🧪 STEP 3 - FINAL AMOUNT');
console.log('lotTotal:', lotTotal);
console.log('deliveryCost:', deliveryCost);
console.log('debtTotal:', debtTotal);
console.log('finalAmount:', finalAmount);


    res.render('group-delivery-summary', {
      lots,
      deliveryMethod: finalDeliveryMethod,
      pickupName,
      fullName,
      address,
      city,
      postalCode,
      notes,
      shippingService,
      deliveryPrice: deliveryCost,
      debtTotal,
      finalAmount,
      debts: unpaidDebts.map(d => ({
        title: d.lotId?.title || 'Brak tytułu',
        lotId: d.lotId?._id,
        description: d.description,
        amount: d.amount,
        endTime: d.lotId?.endTime || null
      }))
    });

  } catch (err) {
    console.error('❌ group-delivery-summary error:', err);
    res.status(500).send('Błąd serwera');
  }
});

const { v4: uuidv4 } = require('uuid');
const { ObjectId } = require('mongodb');

router.post('/user/group-delivery', isLoggedIn, async (req, res) => {
  try {
    const selectedLots = req.body.selectedLots;

    // 🔒 Перевірка: чи це масив обраних вручну лотів
    if (!selectedLots || !Array.isArray(selectedLots) || selectedLots.length < 2) {
      return res.status(400).send('❌ Не вибрано щонайменше два лоти для групової оплати.');
    }

    const groupToken = uuidv4();

    // 🔄 Оновлюємо тільки ці лоти
    await Lot.updateMany(
      {
        _id: { $in: selectedLots.map(id => new ObjectId(id)) },
        winner: req.user._id
      },
      {
        $set: {
          groupToken: groupToken,
          deliveryStatus: 'selected'
        }
      }
    );

    console.log(`✅ Присвоєно groupToken ${groupToken} для ${selectedLots.length} лотів.`);

    res.redirect('/user');
  } catch (err) {
    console.error('❌ Помилка при встановленні групової доставки:', err);
    res.status(500).send('Błąd serwera');
  }
});


router.post('/group-delivery', isLoggedIn, async (req, res) => {
  try {
    const selectedLots = req.body.selectedLots;
    console.log('📥 Вибрані лоти для групової доставки:', selectedLots);

    // 🛑 Перевірка: щонайменше 2 лоти
    if (!selectedLots || !Array.isArray(selectedLots) || selectedLots.length < 2) {
      return res.status(400).send('❌ Для групової доставки потрібно вибрати щонайменше 2 лоти.');
    }

    const groupToken = uuidv4();

    // 🔄 Оновлення тільки обраних лотів користувача
    const result = await Lot.updateMany(
      {
        _id: { $in: selectedLots.map(id => new ObjectId(id)) },
        winner: req.user._id
      },
      {
        $set: {
          groupToken,
          deliveryStatus: 'selected' // можна прибрати, якщо не потрібно
        }
      }
    );

    console.log(`✅ Присвоєно groupToken: ${groupToken} для ${result.modifiedCount} лотів`);

    res.redirect('/user');
  } catch (err) {
    console.error('❌ Помилка під час встановлення групової доставки:', err);
    res.status(500).send('Błąd serwera');
  }
});

router.get('/group-delivery', isLoggedIn, async (req, res) => {
  try {
    const now = new Date();

    const wonLots = await Lot.find({
      winner: req.user._id,
      endTime: { $lt: now },
      paymentStatus: 'unpaid'
    }).lean();

    // 🔹 Фільтруємо лоти, що ще мають час на оплату (менше ніж 5 днів тому)
    const validLots = wonLots
      .filter(lot => new Date(lot.endTime).getTime() + 5 * 24 * 60 * 60 * 1000 >= now.getTime())
      .sort((a, b) => new Date(a.endTime) - new Date(b.endTime));

    if (!validLots.length) {
      return res.render('user/group-delivery', {
        lots: [],
        user: req.user,
        message: 'Nie masz żadnych licytacji do opłacenia grupowo.'
      });
    }

    // 🧾 Безпечне логування з fallback-ом для title
    const logLots = validLots.map(l => ({
      id: l._id,
      title: l.title || '[Brak tytułu]'
    }));

    console.log('✅ ROUTE HIT: /user/group-delivery');
    console.log('📦 Лоти:', logLots);
    console.log('👤 Користувач:', req.user?.name || req.user?.email || 'невідомий');

    // 🧠 Додаємо резервний title у випадку, якщо немає
    const safeLots = validLots.map(lot => ({
      ...lot,
      title: lot.title || '[Brak tytułu]'
    }));

    res.render('user/group-delivery', {
      lots: safeLots,
      user: req.user
    });

  } catch (err) {
    console.error('❌ Błąd podczas ładowania group-delivery:', err);
    res.status(500).send('Błąd serwera');
  }
});


router.post('/group-delivery/save', isLoggedIn, async (req, res) => {
  try {
    const {
      selectedLots,
      deliveryMethod,
      pickupName,
      fullName,
      address,
      city,
      postalCode,
      shippingService,
      deliveryPrice
    } = req.body;

console.log('🧪 STEP 4 - SAVE INPUT');
console.log('selectedLots:', selectedLots);
console.log('deliveryMethod:', deliveryMethod);
console.log('shippingService:', shippingService);
console.log('deliveryPrice:', deliveryPrice);

    const lotIds = normalizeObjectIds(selectedLots);

    console.log('🔍 selectedLots перед перетворенням:', selectedLots);
    
    const groupToken = `GRP-${Date.now()}-${Math.floor(Math.random() * 10000)}`;

    // ✅ Визначаємо фінальний метод доставки (pickup або назва служби)

    let finalDeliveryMethod = deliveryMethod;
console.log('🧪 STEP 5 - BEFORE NORMALIZATION');
console.log('deliveryMethod:', deliveryMethod);
console.log('shippingService:', shippingService);

if (deliveryMethod === 'courier' && shippingService) {
      finalDeliveryMethod = shippingService.trim();
    } else if (deliveryMethod === 'pickup') {
      finalDeliveryMethod = 'pickup';
    }

console.log('🧪 STEP 6 - FINAL DELIVERY METHOD');
console.log('finalDeliveryMethod:', finalDeliveryMethod);


    for (let i = 0; i < lotIds.length; i++) {
      const lotId = lotIds[i];
      const lot = await Lot.findById(lotId);
      if (!lot) {
        console.warn(`⚠️ Лот не знайдено: ${lotId}`);
        continue;
      }
    
      if (!lot.winner || !lot.winner.equals(req.user._id)) {
        console.warn(`⛔️ Спроба змінити доставку чужого лота: ${lotId}`);
        continue;
      }
    
      if (lot.paymentStatus === 'paid') {
        console.warn(`🚫 Доставка вже оплачена: ${lotId}`);
        continue;
      }
    
      const isPrimary = i === 0;

let fixedDeliveryPrice = Number(deliveryPrice);

// 🔥 головна перевірка — по service, а не method
const serviceLower = (shippingService || '').toLowerCase();

if (
  serviceLower.includes('odbiór') ||
  serviceLower.includes('osobisty') ||
  finalDeliveryMethod === 'pickup'
) {
  fixedDeliveryPrice = 0;
}

console.log('🧪 SAVE DELIVERY FIX:', {
  shippingService,
  finalDeliveryMethod,
  finalPrice: fixedDeliveryPrice
});




const fixedShippingService = shippingService?.trim() || finalDeliveryMethod;

console.log('🧪 deliveryPrice typeof:', typeof deliveryPrice, '| Значення:', deliveryPrice);
      // ✅ Зберігаємо доставку правильно, з окремим полем deliveryMethod
      await Lot.findByIdAndUpdate(lotId, {
        $set: {
          deliveryMethod: finalDeliveryMethod,
          paymentMethodType: req.body.paymentMethod || 'blik', // або інше
          deliveryStatus: 'selected',
          deliveryDetails: {
            fullName: fullName || pickupName || 'Brak danych',
  address: address || '',
city: city || '', 
            postalCode: postalCode || '',
            service: fixedShippingService,
            price: fixedDeliveryPrice,
            selectedAt: new Date()
          },
          groupToken,
          isPrimaryInGroup: isPrimary
        }
      });
console.log('SAVE 3:', lot.deliveryDetails);
      const updated = await Lot.findById(lotId);
      console.log('📦 Перевірка після оновлення: deliveryMethod =', updated.deliveryMethod);

      console.log(`💾 Збережено доставку для лота ${lotId}:`, {
        deliveryMethod: finalDeliveryMethod,
        service: shippingService,
        price: deliveryPrice
      });
    }
    res.redirect('/my-wins');
  } catch (err) {
    console.error('❌ Помилка при збереженні доставки:', err);
    res.status(500).send('Błąd serwera');
  }
});

router.post('/confirm-delivery/:id', isLoggedIn, async (req, res) => {
  try {

const {
  pickupOption,
  fullName,
  address,
  entryCode,
  apt,
  city,
  postalCode,
  notes,
  shippingService,
  shippingPrice,
  pickupName
} = req.body;

    const lot = await Lot.findById(req.params.id);
    if (!lot) return res.status(404).send("Nie znaleziono licytacji");

    // 🔐 Перевірка: чи цей користувач — переможець лота
    if (!lot.winner || !lot.winner.equals(req.user._id)) {
      return res.status(403).send('Nie masz dostępu do tej licytacji.');
    }

    if (!pickupOption) {
      return res.render('user/select-delivery', {
        lot,
        user: req.user,
        error: "Wybierz sposób odbioru.",
        pickupName
      });
    }

    // 🟢 Самовивіз
    if (pickupOption === 'pickup') {
      if (!pickupName?.trim()) {
        return res.render('user/select-delivery', {
          lot,
          user: req.user,
          error: "Imię i nazwisko są wymagane przy odbiorze osobistym.",
          pickupName
        });
      }

lot.deliveryMethod = shippingService.trim();
       lot.deliveryDetails = {
        fullName: pickupName.trim(),
        address: 'Warszawa, ul. Przykładowa 123',
        service: 'Odbiór osobisty',
        price: 0,
        selectedAt: new Date()
      };
    }

    // 🚚 Курʼєр
    else if (pickupOption === 'courier') {
      const courierErrors = {};
      if (!fullName?.trim()) courierErrors.fullName = true;
      if (!address?.trim()) courierErrors.address = true;
      if (!postalCode?.trim()) courierErrors.postalCode = true;
      if (!shippingService?.trim()) courierErrors.shippingService = true;

      if (Object.keys(courierErrors).length > 0) {
        return res.render('user/select-delivery', {
          lot,
          user: req.user,
          courierErrors,
          fullName,
          entryCode,
          address,
          city,
          apt,
          postalCode,
          notes,
          shippingService
        });
      }
console.log('CITY FROM FORM:', city);
      lot.deliveryMethod = 'courier';
console.log('CITY BEFORE SAVE:', city, typeof city);
      lot.deliveryDetails = {
        fullName: fullName.trim(),
        address: address.trim(),
city: city?.trim() || '',      
  entryCode: entryCode?.trim() || '',
        apt: apt?.trim() || '',
        postalCode: postalCode.trim(),
        notes: notes?.trim() || '',
        service: shippingService.trim(),
        price: parseFloat(shippingPrice) || 0,
        selectedAt: new Date()
      };
    }


    lot.deliveryStatus = 'selected';

console.log('SAVE 2 FULL:', JSON.stringify(lot.deliveryDetails, null, 2));

    await lot.save();

    res.redirect(`/confirm-order/${lot._id}`);

  } catch (err) {
    console.error("❌ Błąd dostawy:", err);
    res.status(500).send("Błąd serwera");
  }
});


router.post('/process-payment/:id', isLoggedIn, async (req, res) => {
  try {
    const lotId = req.params.id;
    const paymentMethod = req.body.paymentMethodType;

    // 🔍 Перевірка лота
    const lot = await Lot.findById(lotId);
    if (!lot) {
      console.warn(`❌ Lot not found: ${lotId}`);
      return res.redirect('/my-wins');
    }

    // 🔐 Перевірка, чи користувач — переможець
    if (!lot.winner || !lot.winner.equals(req.user._id)) {
      console.warn(`⛔ Недозволена спроба доступу до оплати лота: ${lotId}`);
      return res.redirect('/my-wins');
    }

    // ✅ Якщо вже оплачено — редирект
    if (lot.paymentStatus === 'paid' || lot.isPaid) {
      return res.redirect('/my-wins');
    }

    // 🧾 Валідація методу оплати
    const validMethods = ['card', 'blik', 'przelew'];
    if (!validMethods.includes(paymentMethod)) {
      return res.status(400).send('Nieprawidłowa metoda płatności.');
    }

    // 💾 Оновлення даних про оплату
    lot.paymentMethodType = paymentMethod;
    lot.paymentStatus = 'pending';
    await lot.save();

    // 🛠 Підключення до платіжної системи (у майбутньому)
    // if (paymentMethod === 'card') {
    //   const session = await stripe.checkout.sessions.create({ ... });
    //   return res.redirect(session.url);
    // }

    console.log(`✅ Оплата ініційована для лота ${lotId} методом ${paymentMethod}`);

    res.redirect(`/payment-success/${lot._id}`);

  } catch (err) {
    console.error("❌ Błąd w /process-payment:", err);
    res.status(500).send("Błąd serwera");
  }
});



  router.post('/admin/add-tracking/:id', isLoggedIn, isAdmin, async (req, res) => {
    const lot = await Lot.findById(req.params.id);
    if (!lot) 
      return res.redirect('/admin/lots?section=' + (req.session.lastSection || 'awaiting_courier'));
  
    lot.deliveryDetails.trackingNumber = req.body.trackingNumber;
    lot.orderStatus = 'shipped';
    await lot.save();
  
    return res.redirect('/admin/lots?section=' + (req.session.lastSection || 'awaiting_courier'));
  });


  // 🔒 Middleware для адміністратора (опціонально для інших роутів)
  function isAdmin(req, res, next) {
    if (req.user && req.user.isAdmin) {
      return next();
    }
    return res.status(403).send('Brak dostępu');
  }
  
  // 📦 Сторінка вибору доставки для конкретного лота
  router.get('/shipping/:id', isLoggedIn, async (req, res) => {
    try {
      const lot = await Lot.findById(req.params.id);
      if (!lot) return res.status(404).send('Lot nie znaleziony');
  
      // 🔐 Доступ лише переможцю
      if (!lot.winner || !lot.winner.equals(req.user._id)) {
        return res.status(403).send('Nie masz dostępu do tej licytacji');
      }
  
      res.render('user/select-delivery', {
        lot,
        user: req.user,
  
        // Значення за замовчуванням (можеш підставити з профілю, якщо є)
        pickupOption: '',
        pickupName: '',
        fullName: '',
        address: '',
        city: '',          // ← ДОДАНО
        entryCode: '',
        apt: '',
        postalCode: '',
        notes: '',
        shippingService: '',
        shippingPrice: '',
        error: ''
      });
    } catch (err) {
      console.error("❌ Błąd w GET /shipping/:id:", err);
      res.status(500).send('Błąd serwera');
    }
  });
  
 
  // 📄 Форматування способу оплати
  function formatPaymentMethod(type) {
    switch (type) {
      case 'blik': return 'BLIK';
      case 'card': return 'Karta płatnicza';
      case 'cash': return 'Gotówka';
      case 'przelew': return 'Przelew';
      default: return 'Inny sposób';
    }
  }


  // 📦 Сторінка підтвердження замовлення
router.get('/confirm-order/:id', isLoggedIn, async (req, res) => {
  try {
    const lot = await Lot.findById(req.params.id).populate('winner');
    if (!lot || !lot.winner || !lot.winner.equals(req.user._id)) {
      return res.redirect('/my-wins');
    }

    // 🔧 Фікс: правильне поле - user
    const debts = await Debt.find({ user: req.user._id, isPaid: false }).populate('lotId');
    const totalDebt = debts.reduce((sum, d) => sum + d.amount, 0);

    res.render('user/confirm-order', {
      lot,
      user: req.user,
      debts,
      totalDebt,
      formatPaymentMethod
    });

  } catch (err) {
    console.error("❌ Błąd ładowania strony potwierdzenia:", err);
    res.status(500).send("Błąd serwera");
  }
});
const { Types } = require('mongoose');

router.get('/admin/invoice/:id', isAdmin, async (req, res) => {
  try {
    const invoice = await Invoice.findById(req.params.id)
      .populate({
        path: 'lot',
        select: 'title images deliveryDetails deliveryMethod currentPrice condition lotNumber group endTime'
      })
      .populate({
        path: 'lots',
        select: 'title images deliveryDetails deliveryMethod currentPrice condition lotNumber group endTime'
      })
      .populate('user')
      .lean();

    if (!invoice) {
      return res.status(404).render('admin/not-found', { message: 'Invoice not found' });
    }

    // 1) Основні джерела лотів (за пріоритетом)
    const raw = req.session.updatedLots ?? invoice.lots ?? (invoice.lot ? [invoice.lot] : []);
    delete req.session.updatedLots;

    const items = Array.isArray(raw) ? raw : (raw ? [raw] : []);

    // Якщо populate вже дав готові об’єкти з title/images — просто віддаємо їх
    let lots = [];
    const looksLikeLot = (o) =>
      o && typeof o === 'object' && (o.title || o.images || o.currentPrice != null || o.condition || o.lotNumber);

    if (items.some(looksLikeLot)) {
      lots = items.filter(looksLikeLot);
    } else {
      // Якщо це масив ID/посилань — підтягнемо з БД
      const toId = (v) => {
        if (!v) return null;
        if (typeof v === 'string' && Types.ObjectId.isValid(v)) return new Types.ObjectId(v);
        if (Types.ObjectId.isValid(v)) return new Types.ObjectId(v);
        if (v._id && Types.ObjectId.isValid(v._id)) return new Types.ObjectId(v._id);
        if (v.lotId && Types.ObjectId.isValid(v.lotId)) return new Types.ObjectId(v.lotId);
        if (v.lot && Types.ObjectId.isValid(v.lot))   return new Types.ObjectId(v.lot);
        return null;
      };

      const ids = items.map(toId).filter(Boolean);
      if (ids.length) {
        const found = await Lot.find({ _id: { $in: ids } })
          .select('title images deliveryDetails deliveryMethod currentPrice condition lotNumber group endTime')
          .lean();
        const map = new Map(found.map(l => [String(l._id), l]));
        lots = ids.map(id => map.get(String(id))).filter(Boolean);
      }
    }

    // Бізнес-правило/дати як і було
    invoice.status = invoice.status || 'paid';
    invoice.paymentDate = invoice.paymentDate || invoice.paidAt || invoice.updatedAt || invoice.createdAt;

    const total =
      (invoice.totals && invoice.totals.totalAmount) ??
      invoice.total ??
      lots.reduce((s, l) => s + Number(l?.currentPrice || 0), 0);

    return res.render('admin/invoice', {
      invoice,
      lots,   // ← тепер точно заповнено (або з populate, або з БД, або “сніпшоти”)
      total
    });

  } catch (err) {
    console.error('❌ Помилка при перегляді інвойсу:', err);
    return res.redirect('/admin/lots');
  }
});


router.post('/admin/confirm-payment/:id', isLoggedIn, isAdmin, async (req, res) => {
  try {
    const lot = await Lot.findById(req.params.id).populate('winner');
    if (!lot) 
      return res.redirect('/admin/lots?section=' + (req.session.lastSection || 'awaiting_payment_confirm'));
    const winnerId = typeof lot.winner === 'object' ? lot.winner._id : lot.winner;
    
    lot.paymentStatus = 'paid';
    lot.paid = true;

    // ⬇️⬇️ НОВЕ: прибрати службові мітки повторної оплати
    lot.paymentWindowStartedAt = null;
    lot.paymentWindowDays = null; 
    lot.returnType = '';
    // (опційно) не чіпаємо лічильник спроб: він історичний
    // ⬆️⬆️ НОВЕ


    console.log('💳 Payment method type:', lot.paymentMethodType);
    
    if (!lot.deliveryMethod || lot.deliveryMethod.trim() === '') {
      lot.deliveryMethod = lot.deliveryDetails?.service?.toLowerCase().includes('odbiór')
        ? 'pickup'
        : 'courier';
    }
    lot.shippingSelected = true;
    const courierMethods = ['courier', 'dpd', 'gls', 'inpost', 'bidlisexpress'];
const method = lot.deliveryMethod?.toLowerCase?.() || '';

lot.orderStatus = courierMethods.includes(method)
? 'paid_waiting_shipment'
: 'paid_waiting_pickup';

      
     await lot.save(); // 💥 Зберігаємо ДО ПЕРЕВІРКИ!
    // 🔁 Очистка старих інвойсів
    const oldInvoices = await Invoice.find({
    $or: [{ lot: lot._id }, { lots: lot._id }]
    });

    for (const inv of oldInvoices) {
     if (inv.status !== 'paid') {
     await inv.deleteOne();
     console.log(`🗑️ Видалено старий інвойс: ${inv.invoiceId}`);
     } else {
      console.log(`⚠️ Інвойс вже оплачений (${inv.invoiceId}) — не видаляємо`);
     }
    }

// 🧹 Обнуляємо посилання на інвойс в лоті
lot.invoice = undefined;
lot.invoiceId = undefined;
await lot.save();

// 🔁 Всі інвойси до цього лоту ми вже видалили, тож не перевіряємо existingInvoice
const existingInvoice = null;
let invoice = null;

// Очистка groupToken якщо порожній
if (!lot.groupToken) {
delete lot.groupToken;
}

    if (!existingInvoice) {
      
      const isPartOfGroup = !!lot.groupToken;
    
      if (!isPartOfGroup) {

        const unpaidDebts = await Debt.find({
          user: winnerId,
          isPaid: false
        });
        
        // 💰 Позначити тільки ці як сплачені
        await Debt.updateMany(
          { _id: { $in: unpaidDebts.map(d => d._id) } },
          { $set: { isPaid: true } }
        );
        
        // ✅ Передаємо лише "свіжі" борги
        const paidDebts = unpaidDebts;



        invoice = await createSingleInvoice(lot, paidDebts);
        await invoice.populate('user lot paidDebts');
        await invoice.save();
    
        lot.invoiceId = invoice.invoiceId;
        lot.invoice = invoice._id;
        await lot.save();
    
        sendInvoiceToWinner(invoice).catch(e => console.error('sendInvoiceToWinner error:', e));
        console.log(`✅ Інвойс створено (${invoice.invoiceId})`);

        
      } else {
        // 🟧 Групове оформлення
        const allGroupLots = await Lot.find({
          groupToken: lot.groupToken,
          winner: lot.winner
        });
    
        const paidLotsWithoutInvoice = allGroupLots.filter(
          l => l.paymentStatus === 'paid' && !l.invoice
        );
    
        const allPaid = allGroupLots.every(l => l.paymentStatus === 'paid');
    
        console.log('📦 Усі лоти групи:', allGroupLots.map(l => `${l.title} - ${l.paymentStatus} - invoice: ${l.invoice ? '✅' : '❌'}`));
        console.log('📦 Чи всі підтверджені:', allPaid);
        console.log('📦 Без інвойсу:', paidLotsWithoutInvoice.map(l => l.title));
    
        if (allPaid && paidLotsWithoutInvoice.length > 0) {
        // 🟧 Знаходимо всі борги користувача, які ще не оплачені
         const unpaidDebts = await Debt.find({
             user: winnerId,
             isPaid: false
           });

         // ✅ Позначаємо їх як сплачені (під час цієї групової оплати)
           await Debt.updateMany(
            { _id: { $in: unpaidDebts.map(d => d._id) } },
            { $set: { isPaid: true } }
         );

         // 🟢 Саме ці борги передаємо в інвойс
          const paidDebts = unpaidDebts;

          invoice = await createGroupInvoice(paidLotsWithoutInvoice, paidDebts);

          await invoice.save();
    
          for (const l of paidLotsWithoutInvoice) {
            l.invoiceId = invoice.invoiceId;
            l.invoice = invoice._id;
            await l.save();
          }
    
          await sendInvoiceToWinner(invoice);
          console.log(`✅ Створено груповий інвойс: ${invoice.invoiceId}`);
        } else {
          console.log('⏳ Чекаємо на підтвердження інших лотів у групі...');
        }
      }
    }

    const updatedLot = await Lot.findById(lot._id); // Підтягуємо з бази актуальний стан


const debtsAfterUpdate = await Debt.find({ lot: lot._id, user: winnerId });
console.log('🔍 Борги після оновлення:', debtsAfterUpdate);


  // 🔄 Оновлення історії боргів
  lot.debtsHistory = Array.isArray(lot.debtsHistory)
    ? lot.debtsHistory.map(d => ({ ...d, isDebtPaid: true }))
    : [];
  await lot.save();
  console.log(`✅ Оновлено debtsHistory у лоті ${lot._id}`);
  if (winnerId) {
    const winnerUser = await User.findById(winnerId);
    if (winnerUser && Array.isArray(winnerUser.debts)) {
      const before = winnerUser.debts.length;
  
      const updatedDebts = [];
  
      for (const debtEntry of winnerUser.debts) {
        const debtId = debtEntry._id || null;
        const lotId = debtEntry.lotId || null;
  
        if (!lotId) {
          updatedDebts.push(debtEntry); // залишаємо
          continue;
        }
  
        const debt = await Debt.findOne({ lotId, user: winnerId });
  
        if (!debt || !debt.isPaid) {
          updatedDebts.push(debtEntry); // залишаємо
        } else {
          console.log(`🗑️ Видалено сплачений борг (lotId: ${lotId})`);
        }
      }
  
      winnerUser.debts = updatedDebts;
  
      const after = updatedDebts.length;
  
      if (before !== after) {
        await winnerUser.save();
        console.log(`✅ Очищено ${before - after} борг(ів) з акаунта ${winnerUser.email}`);
      } else {
        console.log(`ℹ️ У користувача не було боргів, які слід видалити.`);
      }
    }
  }

  if (invoice) {
    if (invoice.isGroupInvoice) {
      const updatedLots = await Lot.find({ invoice: invoice._id });
      req.session.updatedLots = updatedLots;
    } else {
      const updatedLot = await Lot.findById(lot._id);
      req.session.updatedLots = [updatedLot];
    }
  
    req.session.success = `✅ Płatność potwierdzona. Wysłano fakturę (${invoice.invoiceId}).`;
    req.session.success = `✅ Płatność potwierdzona.`;
    return res.redirect('/admin/lots?section=' + (req.session.lastSection || 'awaiting_payment_confirm'));

    }


} catch (err) {
console.error('❌ ПОМИЛКА ПРИ ОБРОБЦІ:', err.message, err);
res.redirect('/admin/lots');
}
});

async function createSingleInvoice(lot, paidDebts = []) {
  const updatedLot = await Lot.findById(lot._id).populate('winner');
  const auctionFee = +(lot.currentPrice * 0.15).toFixed(2);
  const lotFee = 2;
  const tax = +(lot.currentPrice * 0.10).toFixed(2);
  const deliveryMethod = updatedLot.deliveryMethod || 'pickup';
  const deliveryPrice = getDeliveryPrice(updatedLot.deliveryMethod, updatedLot.deliveryDetails);

  // 🔢 Борги вже передані — НЕ шукати знову
  const debtTotal = paidDebts.reduce((sum, d) => sum + (d.amount || 0), 0);
  const subTotal = +(lot.currentPrice + auctionFee + lotFee).toFixed(2);
  const total = +(subTotal + tax + deliveryPrice + debtTotal).toFixed(2);
  const invoiceId = generateInvoiceId(lot._id);

  return new Invoice({
    invoiceId,
    user: lot.winner,
    lot: lot._id,
    lots: [],
    deliveryMethod,
    shippingMethod: deliveryMethod,
    deliveryPrice,
    shippingPrice: deliveryPrice,
    deliveryDetails: updatedLot.deliveryDetails,
    paymentMethod: formatPaymentMethod(lot.paymentMethodType),
    paymentDate: new Date(),
    paymentDetails: {
      type: lot.paymentMethodType || 'other',
      maskedInfo: '**** MOCK',
      transactionId: 'txn_mock_123456'
    },
    paidDebts: paidDebts.map(d => ({
      _id: d._id,
      date: d.date,
      amount: d.amount,
      lotTitle: d.lotTitle || '',

    })),
    totals: {
      bidTotal: lot.currentPrice,
      auctionFee,
      lotFee,
      deliveryFee: deliveryPrice,
      tax,
      debt: debtTotal,
      subTotal,
      totalAmount: total
    }
  });
}

async function createGroupInvoice(lots, allPaidDebtsOptional = null) {
  const exampleLot = lots[0];
  const winnerId = exampleLot.winner;
  const lotIds = lots.map(l => l._id);

  const auctionFee = +(lots.reduce((sum, l) => sum + l.currentPrice, 0) * 0.15).toFixed(2);
  const lotFee = 2;
  const tax = +(lots.reduce((sum, l) => sum + l.currentPrice, 0) * 0.1).toFixed(2);

  const deliveryDetails = exampleLot.deliveryDetails || {};

  let deliveryMethodRaw = deliveryDetails.service || exampleLot.deliveryMethod || 'pickup';
deliveryMethodRaw = deliveryMethodRaw.toLowerCase();

let deliveryMethod = (
  deliveryMethodRaw.includes('odbiór') ||
  deliveryMethodRaw.includes('osobisty') ||
  deliveryMethodRaw.includes('pickup')
) ? 'pickup' : 'courier';

const deliveryPrice = getDeliveryPrice(deliveryMethod, deliveryDetails);
deliveryDetails.price = deliveryPrice;

// ✅ Додати адресу і нормальну назву тільки для pickup
if (deliveryMethod === 'pickup') {
  deliveryDetails.address = 'Warszawa, ul. Magazynowa 5';
  deliveryDetails.service = 'Odbiór osobisty'; // показується як Usługa
}


  // ✅ Якщо передали борги — використовуємо їх; інакше самі шукаємо по всіх lotId
  const paidDebts = allPaidDebtsOptional
    ? allPaidDebtsOptional
    : await Debt.find({
        lotId: { $in: lotIds },
        user: winnerId,
        isPaid: true
      });

  const debtTotal = paidDebts.reduce((sum, d) => sum + (d.amount || 0), 0);
  const bidTotal = lots.reduce((sum, l) => sum + l.currentPrice, 0);

  const subTotal = bidTotal + auctionFee + lotFee;
  const total = subTotal + tax + deliveryPrice + debtTotal;
  const invoiceId = generateInvoiceId(exampleLot._id);

  const invoice = new Invoice({
    invoiceId,
    user: winnerId,
    lots: lotIds,
    lot: lots.length === 1 ? lots[0]._id : undefined,
    isGroupInvoice: true,
    deliveryMethod,
    shippingMethod: deliveryMethod,
    deliveryPrice,
    shippingPrice: deliveryPrice,
    deliveryDetails: deliveryDetails,
    paymentMethod: formatPaymentMethod(exampleLot.paymentMethodType),
    paymentDate: new Date(),
    paymentDetails: {
      type: exampleLot.paymentMethodType || 'other',
      maskedInfo: '**** MOCK',
      transactionId: 'txn_mock_group_123456'
    },
    paidDebts: paidDebts.map(d => ({
      _id: d._id,
      date: d.date,
      amount: d.amount,
      lotTitle: d.lotTitle || '',
    })),
    totals: {
      bidTotal,
      auctionFee,
      lotFee,
      deliveryFee: deliveryPrice,
      tax,
      debt: debtTotal,
      subTotal,
      totalAmount: +total.toFixed(2)
    }
  });
  
  await invoice.save();

  const courierMethods = ['courier', 'DPD', 'GLS', 'InPost', 'BidLisExpress'];

  for (const lot of lots) {
    lot.invoiceId = invoice.invoiceId;
    lot.invoice = invoice._id;
    lot.deliveryMethod = deliveryMethod;

    lot.orderStatus = courierMethods.includes(deliveryMethod.toLowerCase())
      ? 'paid_waiting_shipment'
      : 'paid_waiting_pickup';

    console.log(`🧾 Лот ${lot.title} отримає статус: ${lot.orderStatus}`);
    await lot.save();
  }

  console.log(`✅ Створено інвойс: ${invoice.invoiceId} на ${lots.length} лот(и)`);
  return invoice;
}




router.post('/admin/mark-ready-single/:id', isLoggedIn, isAdmin, async (req, res) => {
  try {
    const lot = await Lot.findById(req.params.id);
    if (!lot || lot.paymentStatus !== 'paid') {
      req.session.error = '❌ Лот не знайдено або не оплачений';
      return res.redirect('/admin/lots?section=' + (req.session.lastSection || 'awaiting_pickup_ready'));
    }

    const winnerId = typeof lot.winner === 'object' ? lot.winner._id : lot.winner;

    // ✅ Позначаємо борги як сплачені у колекції Debt
    const updated = await Debt.updateMany(
      {
        lotId: lot._id,
        user: new mongoose.Types.ObjectId(winnerId),
        isPaid: false
      },
      { $set: { isPaid: true } }
    );

    console.log(`✅ Оновлено ${updated.modifiedCount} борг(ів) у колекції Debt`);

    // 🔄 Оновлення історії боргів у лоті
    lot.debtsHistory = Array.isArray(lot.debtsHistory)
      ? lot.debtsHistory.map(d => ({ ...d, isDebtPaid: true }))
      : [];

    // 🧹 Видаляємо борг з акаунта користувача
    if (winnerId) {
      const winnerUser = await User.findById(winnerId);
      if (winnerUser && Array.isArray(winnerUser.debts)) {
        const lotIdStr = lot._id.toString();
        const before = winnerUser.debts.length;

        winnerUser.debts = winnerUser.debts.filter(debt => {
          if (!debt?.lotId) return true;
          return debt.lotId.toString() !== lotIdStr;
        });

        const after = winnerUser.debts.length;
        if (before !== after) {
          await winnerUser.save();
          console.log(`✅ Видалено борг з акаунта користувача ${winnerUser.email || winnerUser._id}`);
        } else {
          console.log(`ℹ️ У користувача не було боргу на цей лот.`);
        }
      }
    }

    // 🟢 Оновлюємо статус замовлення залежно від типу доставки
    lot.orderStatus = lot.deliveryMethod === 'pickup'
      ? 'ready_for_pickup'
      : 'ready_for_shipment';

    await lot.save();

    req.session.success = '✅ Лот позначено як готовий до відбору/відправки.';
    return res.redirect('/admin/lots?section=' + (req.session.lastSection || 'awaiting_pickup_ready'));

  } catch (err) {
    console.error('❌ Помилка при оновленні статусу лота:', err);
    req.session.error = '❌ Помилка сервера при позначенні як готового.';
    return res.redirect('/admin/lots?section=' + (req.session.lastSection || 'rawaiting_pickup_ready'));

  }
});


router.get('/choose-payment/:id', isLoggedIn, async (req, res) => {
  const lot = await Lot.findById(req.params.id);
  
  if (!lot || !lot.winner.equals(req.user._id)) {
    return res.redirect('/my-wins');
  }

  if (lot.paymentStatus === 'paid') {
    return res.redirect('/payment-success/' + lot._id);
  }

  // ✅ Отримуємо лише суму боргу без передачі списку
  const debts = await Debt.find({ user: req.user._id, isPaid: false }).populate('lotId');
const totalDebt = debts.reduce((sum, d) => sum + d.amount, 0);

  const delivery = lot.deliveryDetails || {};
  const commission = Math.ceil(lot.currentPrice * 0.08);
  const total = (lot.currentPrice + (delivery.price || 0) + commission + totalDebt).toFixed(2);

  res.render('user/choose-payment', { 
    lot, 
    user: req.user,
    debts,       // 🔧 додаємо, щоб не падало
    totalDebt,
    total
  });
});
router.get('/payment-success/:id', isLoggedIn, async (req, res) => {
  const lot = await Lot.findById(req.params.id);
  if (!lot || !lot.winner.equals(req.user._id)) {
    return res.redirect('/my-wins');
  }

  lot.paymentStatus = 'pending';   // Очікує підтвердження
  lot.orderStatus = 'awaiting_admin_confirmation'; // (якщо хочеш — використовуй)

  await lot.save();
  res.render('user/payment-success', { lot, user: req.user });
});


router.get('/payment-method/:id', isLoggedIn, async (req, res) => {
  try {
    const lot = await Lot.findById(req.params.id);
    if (!lot || !lot.winner.equals(req.user._id)) {
      return res.redirect('/my-wins');
    }

    res.render('user/payment-method', {
      lot,
      user: req.user
    });
  } catch (err) {
    console.error("Błąd ładowania metody płatności:", err);
    res.status(500).send("Błąd serwera");
  }
});

router.post('/admin/reset-payment/:id', isLoggedIn, isAdmin, async (req, res) => {
  try {
    const lot = await Lot.findById(req.params.id);
    if (!lot) 
      return res.redirect('/admin/lots?section=' + (req.session.lastSection || 'awaiting_payment_confirm'));

    lot.paymentStatus = 'unpaid';
    lot.orderStatus = 'payment_required';
    lot.returnType = 'payment_failed_retry';        // було у вас — тепер гарантовано збережеться у схемі

    // ⬇️⬇️ НОВЕ: запускаємо ПОВТОРНЕ 5-денне вікно від СЬОГОДНІ
    lot.paymentWindowStartedAt = new Date();
    lot.paymentWindowDays = 2;
    lot.paymentRetryCount = (lot.paymentRetryCount || 0) + 1;
    // ⬆️⬆️ НОВЕ

    await lot.save();

    req.session.success = 'Status płatności został zresetowany.';
    return res.redirect('/admin/lots?section=' + (req.session.lastSection || 'awaiting_payment_confirm'));
  } catch (err) {
    console.error('Błąd resetowania płatności:', err);
    req.session.error = 'Błąd przy resetowaniu płatności.';
    return res.redirect('/admin/lots?section=' + (req.session.lastSection || 'awaiting_payment_confirm'));
  }
});



router.get('/pay/:id', isLoggedIn, async (req, res) => {
  try {
    const lot = await Lot.findById(req.params.id);
    if (!lot || !lot.winner.equals(req.user._id)) {
      return res.redirect('/my-wins');
    }

    lot.paymentStatus = 'unpaid';
    lot.orderStatus = 'awaiting_delivery_choice';
    lot.deliveryStatus = 'not_selected';
    await lot.save();

    res.redirect(`/shipping/${lot._id}`);
  } catch (err) {
    console.error('Błąd w GET /pay/:id:', err);
    res.status(500).send('Błąd serwera');
  }
});
router.post('/pay/:id', isLoggedIn, async (req, res) => {
  try {
    const lot = await Lot.findById(req.params.id);
    if (!lot || !lot.winner.equals(req.user._id)) {
      return res.redirect('/my-wins');
    }

    lot.paymentStatus = 'unpaid';
    lot.orderStatus = 'payment_required';
    lot.deliveryStatus = undefined;
    lot.deliveryMethod = undefined;
// lot.deliveryDetails = {};
    await lot.save();

    res.redirect(`/shipping/${lot._id}`);
  } catch (err) {
    console.error('Błąd w POST /pay/:id:', err);
    res.status(500).send('Błąd serwera');
  }
});





router.get('/partial-json', async (req, res) => {
  try {
    const lots = await Lot.find({ endTime: { $gt: new Date() } })
      .select('_id currentPrice bids winner')
      .populate('bids.user', '_id');

    const result = lots.map(lot => {
      const highestBid = lot.bids?.[lot.bids.length - 1];
      const isUserLeading = highestBid && req.user && highestBid.user._id.toString() === req.user._id.toString();
      return {
        _id: lot._id,
        currentPrice: lot.currentPrice,
        userLeading: isUserLeading,
        winner: lot.winner,
      };
    });

    res.json(result);
  } catch (err) {
    console.error(err);
    res.status(500).send('Błąd serwera');
  }
});

// ===============================
// 📦 API: dostępne sposoby dostawy
// ===============================
router.post('/api/shipping/options', isLoggedIn, async (req, res) => {
  try {
    const { lotIds, city } = req.body;

    if (!Array.isArray(lotIds) || !lotIds.length) {
      return res.json({ options: [] });
    }

    const normalizedIds = normalizeObjectIds(lotIds);

    const lots = await Lot.find({ _id: { $in: normalizedIds } })
      .select('length width height')
      .lean();

    // ===============================
    // 🧠 1) Czy to grupa czy jeden lot
    // ===============================
    const isGroup = lots.length > 1;

   // ===============================
// 📦 2) Wyliczenie paczki
// ===============================
let boxHeight = 0;
let boxWidth  = 0;
let boxLength = 0;

if (!isGroup) {
  // ✅ JEDEN LOT — СТАРА, ПРАВИЛЬНА ЛОГІКА
  const lot = lots[0];

  const dims = [
    Number(lot.length || 0),
    Number(lot.width  || 0),
    Number(lot.height || 0)
  ].filter(n => n > 0);

  dims.sort((a,b)=>a-b);

  boxHeight = dims[0] || 0;
  boxWidth  = dims[1] || 0;
  boxLength = dims[2] || 0;

} else {
  // ✅ GRUPA — bezpieczna logika
  let maxHeight = 0;
  let maxLength = 0;
  let totalWidth = 0;
  let hasInvalidLot = false;

  for (const lot of lots) {
    const l = Number(lot.length || 0);
    const w = Number(lot.width  || 0);
    const h = Number(lot.height || 0);

    if (!l || !w || !h) {
      hasInvalidLot = true;
      continue;
    }

    maxHeight = Math.max(maxHeight, h);
    maxLength = Math.max(maxLength, l);
    totalWidth += w;
  }

  if (hasInvalidLot) {
    // ❗ якщо хоч один лот без розмірів → тільки kurier
    boxHeight = 100;
    boxWidth  = 100;
    boxLength = 100;
  } else {
    const dims = [maxHeight, totalWidth, maxLength].sort((a,b)=>a-b);
    boxHeight = dims[0];
    boxWidth  = dims[1];
    boxLength = dims[2];
  }
}
    // ===============================
    // 📏 3) Klasyfikacja InPost
    // ===============================
    let paczkomatSize = null;
    let courierSize   = null;

    // 📦 Paczkomat
    if (boxHeight <= 8  && boxWidth <= 38 && boxLength <= 64) {
      paczkomatSize = 'A';
    } else if (boxHeight <= 19 && boxWidth <= 38 && boxLength <= 64) {
      paczkomatSize = 'B';
    } else if (boxHeight <= 41 && boxWidth <= 38 && boxLength <= 64) {
      paczkomatSize = 'C';
    }

    // 🚚 Kurier InPost
    if (boxHeight <= 8  && boxWidth <= 38 && boxLength <= 64) {
      courierSize = 'A';
    } else if (boxHeight <= 19 && boxWidth <= 38 && boxLength <= 64) {
      courierSize = 'B';
    } else if (boxHeight <= 41 && boxWidth <= 38 && boxLength <= 64) {
      courierSize = 'C';
    } else if (boxHeight <= 50 && boxWidth <= 50 && boxLength <= 80) {
      courierSize = 'D';
    }

    // ===============================
// 🚛 DPD – duży gabaryt
// ===============================
let dpdAvailable = false;

const dpdGirth = 2 * (boxWidth + boxLength) + boxHeight;

if (dpdGirth <= 300) {
  dpdAvailable = true;
}
    // ===============================
    // 💰 4) Ceny InPost
    // ===============================
    const DPD_PRICE = 49.99; // можеш змінити пізніше

    const INPOST_PRICES = {
      PACZKOMAT: {
        A: 16.99,
        B: 18.99,
        C: 20.99
      },
      KURIER: {
        A: 19.99,
        B: 20.99,
        C: 25.99,
        D: 36.99
      }
      
    };

    // ===============================
    // 📤 5) Opcje dla frontu
    // ===============================
    const options = [];

    if (paczkomatSize) {
      options.push({
        code: 'INPOST_PACZKOMAT',
        label: `InPost Paczkomat (${paczkomatSize})`,
        price: INPOST_PRICES.PACZKOMAT[paczkomatSize]
      });
    }

    if (courierSize) {
      options.push({
        code: 'INPOST_KURIER',
        label: `InPost Kurier (${courierSize})`,
        price: INPOST_PRICES.KURIER[courierSize]
      });
    }

    // 🚛 DPD – tylko jeśli InPost nie wystarcza
if (!paczkomatSize && dpdAvailable) {
  options.push({
    code: 'DPD_KURIER',
    label: 'DPD Kurier (gabaryt)',
    price: DPD_PRICE
  });
}
    // 🏙️ Lokalna dostawa – zawsze w Warszawie
    if (city && city.toLowerCase() === 'warszawa') {
      options.push({
        code: 'BIDLIS_DELIVERY',
        label: 'BidLis Dostawa (Warszawa)',
        price: 20.00
      });
    }

    // 🧪 Debug (możesz usunąć później)
    console.log('📦 BOX', {
      isGroup,
      boxHeight,
      boxWidth,
      boxLength,
      paczkomatSize,
      courierSize
    });

    return res.json({ options });

  } catch (err) {
    console.error('❌ shipping/options error:', err);
    return res.status(500).json({ options: [] });
  }
});

router.get('/payment-success', isLoggedIn, (req, res) => {
  res.render('user/payment-success');
});
module.exports = router;
