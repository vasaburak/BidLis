// routes/staff-pickup.js
const express = require('express');
const router = express.Router();
const ensureRole = require('./middleware/ensureRole');

const StaffLock   = require('../models/StaffLock');
const QueueTicket = require('../models/QueueTicket');
const Invoice     = require('../models/invoice');
const Inventory   = require('../models/Inventory');
const Signature   = require('../models/Signature');
const Lot         = require('../models/lot');

// додайте імпорт користувача (уточніть шлях під ваш проект)
const User = require('../models/user'); // або '../models/User'


const { emitToUser, emitToOrder, emitToStaff, emitToDay } = require('../realtime/pickup.io');
// один-єдиний імпорт сервісу
const pickup = require('../services/pickup');
require('../models/pickup.addons');

// ===== Повторне видавання: налаштування місця зберігання =====
const REISSUE_SECTION = process.env.REISSUE_SECTION || 'POWTORNE';
const REISSUE_BIN = (process.env.REISSUE_BIN ?? ''); // можна лишити порожнім

// 👇 додай оці два рядки
router.use(express.json());
router.use(express.urlencoded({ extended: true }));


// простий нормалізатор статусу
const normalizeStatus = (inv) => (inv && inv.pickupStatus) ? inv.pickupStatus : 'PENDING_PICK';

const { Types } = require('mongoose');
function resolveBuyer(inv, userDoc){
  // Пріоритет: те, що ввели при оформленні
  const d = inv.deliveryDetails || inv.billing || {};
  const pd = inv.paymentDetails || {};

  let first = d.firstName || d.firstname || d.fname || null;
  let last  = d.lastName  || d.lastname  || d.lname || null;
  let full  = d.name || d.fullName || pd.billingName || null;

  // Якщо є повне ім'я, але окремо нема first/last — розіб'ємо
  if ((!first || !last) && typeof full === 'string') {
    const parts = full.trim().split(/\s+/);
    if (parts.length >= 2) {
      first = first || parts.slice(0, -1).join(' ');
      last  = last  || parts.slice(-1).join(' ');
    } else if (!first) {
      first = full;
    }
  }
  const buyer = {
    firstName: first || null,
    lastName : last  || null,
    fullName : [first, last].filter(Boolean).join(' ') || full || null
  };
  return buyer;
}

// ПІСЛЯ function computePickupLotIds(inv) { ... }

async function computeProgress(inv, totalMaybe) {
  // якщо total передано (наприклад items.length) — не рахуємо знову
  const total = (typeof totalMaybe === 'number')
    ? totalMaybe
    : (await computePickupLotIds(inv)).length;

  const done = (inv.pickedLotIds || []).length;
  if (!total) return 0;
  return Math.round((done / total) * 100);
}

async function computePickupLotIds(inv) {
  const allowed = new Set(collectLotIdsFromInvoice(inv).map(String));

  const pickupValues = [
    'pickup','personal_pickup','personal-pickup',
    'odbior_osobisty','odbiór_osobisty','osobisty','odbior'
  ];

  const reverseConds = [{ invoice: inv._id }];
  if (inv.invoiceId) reverseConds.push({ invoiceId: inv.invoiceId });

  // лоти переможця, які мають бути видані в пункті видачі
  reverseConds.push({
    winner: inv.user,
    deliveryMethod: { $in: pickupValues },
    orderStatus: { $in: ['ready_for_pickup','won','awaiting_pickup'] }
  });

  const reverseLots = await Lot.find({ $or: reverseConds }).select('_id').lean();
  for (const l of reverseLots) allowed.add(String(l._id));

  return [...allowed];
}

function isPickup(v){
  const val = String(v || '').toLowerCase().trim();
  return [
    'pickup',
    'personal_pickup',
    'personal-pickup',
    'odbior_osobisty',
    'odbiór_osobisty',
    'osobisty',
    'odbior'
  ].includes(val);
}

// універсальний витягач id (працює для ObjectId, {_id}, рядків)
function asId(v) {
  if (!v) return null;
  if (typeof v === 'string') return v;
  if (v._id) return String(v._id);
  // чистий ObjectId теж сюди:
  try { return String(v); } catch { return null; }
}

function toObjectIds(strIds) {
  const out = [];
  for (const s of strIds) {
    if (Types.ObjectId.isValid(s)) out.push(new Types.ObjectId(s));
  }
  return out;
}
// універсальний витягач id (працює для String, ObjectId, {_id}, {id})
function _asId(v) {
  try {
    if (!v) return null;
    // Якщо це валідний ObjectId або рядок-ObjectId
    if (Types.ObjectId.isValid(v)) return String(v);
    if (typeof v === 'string') return v.trim() || null;
    if (v._id && Types.ObjectId.isValid(v._id)) return String(v._id);
    if (v.id  && Types.ObjectId.isValid(v.id))  return String(v.id);
    return null;
  } catch { return null; }
}

// витягуємо id з різних ключів можливого контейнера
function _extractAnyId(node) {
  return (
    _asId(node) ||
    _asId(node?.lot) ||
    _asId(node?.lotId) ||
    _asId(node?.lot_id) ||
    _asId(node?.lotID) ||
    null
  );
}

function collectLotIdsFromInvoice(inv) {
  const ids = new Set();

  const push = (v) => { const id = _extractAnyId(v); if (id) ids.add(id); };

  // 1) Прямі лоти інвойса
  if (Array.isArray(inv.lots)) {
    inv.lots.forEach(l => {
      push(l);           // _id | id | ObjectId | string
      if (typeof l === 'object') push(l.lot); // { lot: ... }
    });
  }

  // 2) Типові кошики/позиції
  const pools = []
    .concat(inv.items || [], inv.lineItems || [], inv.products || [], inv.positions || [],
            inv.orderItems || [], inv.cart || [], inv.wonLots || [], inv.invoiceItems || []);
  pools.forEach(push);

  // 3) Вже відскановані — теж врахуємо
  (inv.pickedLotIds || []).forEach(push);

  // 4) Глибокий обхід — у т.ч. по inv.lots (на випадок нетипових структур)
  const seen = new Set();
  const dig = (node, depth = 0) => {
    if (!node || depth > 5 || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) { node.forEach(x => dig(x, depth + 1)); return; }
    if (typeof node !== 'object') return;

    // спробуємо дістати id з самого вузла та ключа lot
    push(node);
    push(node.lot);

    for (const k of Object.keys(node)) dig(node[k], depth + 1);
  };
  dig(inv.lots);
  dig(inv.order);
  dig(inv.basket);
  dig(inv.invoiceItems);

  return [...ids];
}


// доступ тільки для worker|admin
router.use('/staff', ensureRole('worker', 'admin'));

// ===== Черга для персоналу (по клієнту, один рядок на користувача) =====
router.get('/staff/queue', async (req, res) => {
  try {
    const dkey = pickup.dayKey(); // бізнес-день з межею 02:00

    const tickets = await QueueTicket.find({ active: true, day: dkey })
      .sort({ scannedAt: 1 })
      .populate('user')
      .lean();

    if (!tickets.length) return res.json({ queue: [] });

    const invIds   = tickets.map(t => t.invoice);
    const invoices = await Invoice.find({ _id: { $in: invIds } })
      .select('pickupStatus deliveryMethod lots pickedLotIds user')
      .lean();
    const invById = new Map(invoices.map(i => [String(i._id), i]));

    // тільки pickup та не закриті
    const validTickets = tickets.filter(t => {
      const inv = invById.get(String(t.invoice));
      if (!inv) return false;
      const status = inv.pickupStatus || 'PENDING_PICK';
      const closed = ['DELIVERED', 'CANCELED'].includes(status);
      return inv.deliveryMethod === 'pickup' && !closed;
    });

    // один запис на користувача — його найраніший квиток
    const firstByUser = new Map();
    for (const t of validTickets) {
      const uid = String(t.user?._id || t.user);
      if (!uid) continue;
      if (!firstByUser.has(uid)) firstByUser.set(uid, t);
    }

    const out = [];
    for (const t of validTickets) {
      const uid = String(t.user?._id || t.user);
      if (!uid) continue;
      if (firstByUser.get(uid) !== t) continue; // пропускаємо дублікати
      const inv = invById.get(String(t.invoice));
      out.push({
        user: { id: uid, name: t.user?.name || t.user?.email || '—' },
        number: t.number,
        scannedAt: t.scannedAt,
        invoiceId: String(t.invoice),
        status: inv.pickupStatus || 'PENDING_PICK',
        progress: pickup.percentProgress(inv)
      });
    }

    return res.json({ queue: out });
  } catch (e) {
    console.error('[staff/queue] error:', e);
    return res.status(500).json({ error: 'SERVER_ERROR' });
  }
});


// ===== Скан клієнта (перевірка коду з інвойсу або активного квитка) =====
router.post('/staff/orders/:id/scan-customer', async (req, res) => {
  try {
    const invoiceId = req.params.id;

    // 1) зчитали код
    const raw = String(req.body.pickupCode || '').trim();
    if (!raw) return res.status(400).json({ error: 'PICKUP_CODE_EMPTY' });

    // нормалізація: прибираємо все, крім [A-Za-z0-9], і в аперкейс
    const norm = s => String(s || '').replace(/[^0-9a-z]/gi, '').toUpperCase();
    const code = norm(raw);

    // 2) знаходимо інвойс і базові перевірки
    const inv = await Invoice.findById(invoiceId).select('pickupStatus deliveryMethod user pickupCode');
    if (!inv) return res.status(404).json({ error: 'NOT_FOUND' });
    if (!isPickup(inv.deliveryMethod)) return res.status(409).json({ error: 'NOT_PICKUP_ORDER' });
    if (inv.pickupStatus !== 'READY_FOR_PICKUP') {
      return res.status(409).json({ error: 'ORDER_NOT_READY' });
    }

       // 3) звірка з кодом, збереженим в інвойсі
       const invCode = norm(inv.pickupCode);
       let ok = invCode && code === invCode;
   
       // 4) fallback: код або баркод із квитка СЬОГОДНІ (але НЕ номер)
       if (!ok) {
         const dkey = pickup.dayKey();
         const ticket = await QueueTicket.findOne({
           invoice: inv._id,
           day: dkey,
           active: true
         }).select('number code barcode').lean();
   
         if (ticket) {
          const candidates = [ticket.code, ticket.barcode].filter(Boolean).map(norm);
           ok = candidates.includes(code);
         }
       }

    if (!ok) {
      await pickup.logAudit?.('SCAN_CUSTOMER_FAIL', {
        user: req.user._id, invoice: invoiceId, meta: { code: raw }, req
      });
      return res.status(400).json({ error: 'PICKUP_CODE_INVALID' });
    }

    // 5) все добре — дозволяємо підпис
    await pickup.logAudit?.('SCAN_CUSTOMER_OK', {
      user: req.user._id, invoice: invoiceId, meta: { code: raw }, req
    });
    return res.json({ ok: true, next: 'SIGNATURE' });
  } catch (e) {
    console.error('[scan-customer] error:', e);
    return res.status(500).json({ error: 'SERVER_ERROR' });
  }
});

// ===== LOCK =====
router.post('/staff/orders/:id/lock', async (req, res) => {
  const inv = await Invoice.findById(req.params.id).select('deliveryMethod user');
  if (!inv) return res.status(404).json({ error: 'NOT_FOUND' });
  if (!isPickup(inv.deliveryMethod)) return res.status(409).json({ error: 'NOT_PICKUP_ORDER' });

  const invoiceId = req.params.id;
  const exists = await StaffLock.findOne({ invoice: invoiceId });
  if (exists && String(exists.staff) !== String(req.user._id)) {
    return res.status(409).json({ error: 'ORDER_LOCKED' });
  }
  const expires = new Date(Date.now() + 12 * 60 * 1000);
  await StaffLock.findOneAndUpdate(
    { invoice: invoiceId },
    { staff: req.user._id, expiresAt: expires },
    { upsert: true }
  );

  await Invoice.updateOne(
    { _id: invoiceId, $or: [{ pickupStatus: { $exists: false } }, { pickupStatus: 'PENDING_PICK' }] },
    { $set: { pickupStatus: 'IN_PROGRESS' }, $push: { statusHistory: { status: 'IN_PROGRESS', by: req.user._id } } }
  );

  await pickup.logAudit?.('ORDER_LOCK', { user: req.user._id, invoice: invoiceId, req });
  emitToUser(String(inv.user), 'order.locked', { invoiceId, status: 'IN_PROGRESS' });
  res.json({ ok: true, expiresAt: expires });
});

// ===== RELEASE =====
router.post('/staff/orders/:id/release', async (req, res) => {
  const invoiceId = req.params.id;
  const inv = await Invoice.findById(invoiceId).select('deliveryMethod');
  if (!inv) return res.status(404).json({ error: 'NOT_FOUND' });
if (!isPickup(inv.deliveryMethod)) return res.status(409).json({ error: 'NOT_PICKUP_ORDER' });

  const lock = await StaffLock.findOne({ invoice: invoiceId });
  if (lock && String(lock.staff) !== String(req.user._id)) {
    return res.status(423).json({ error: 'ORDER_NOT_LOCKED_BY_YOU' });
  }
  await StaffLock.deleteOne({ invoice: invoiceId });
  await Invoice.updateOne(
    { _id: invoiceId, pickupStatus: 'IN_PROGRESS' },
    { $set: { pickupStatus: 'PENDING_PICK' }, $push: { statusHistory: { status: 'PENDING_PICK', by: req.user._id } } }
  );
await pickup.logAudit?.('ORDER_RELEASE', { user: req.user._id, invoice: invoiceId, req });

// 🔔 оновлюємо UI клієнта (статус назад у PENDING_PICK)
const owner = await Invoice.findById(invoiceId).select('user');
if (owner) emitToUser(String(owner.user), 'order.status', { invoiceId, status: 'PENDING_PICK' });
  res.json({ ok: true });
});





    router.get('/staff/orders/:id', async (req, res) => {
      try {
        const inv = await Invoice.findById(req.params.id).lean();
        if (!inv) return res.status(404).json({ error: 'NOT_FOUND' });
        if (!isPickup(inv.deliveryMethod)) return res.status(409).json({ error: 'NOT_PICKUP_ORDER' });
    
        // ✅ єдиний спосіб отримання ідентичного списку лотів
        const ids = await computePickupLotIds(inv);
        const objIds = toObjectIds(ids);
    
 const [lots, invRows, userDoc, ticket] = objIds.length
    ? await Promise.all([
        Lot.find({ _id: { $in: objIds } }).lean(),
        Inventory.find({ lot: { $in: objIds } }).lean(),
        User.findById(inv.user).select('name email phone').lean().catch(()=>null),
       QueueTicket.findOne({
         invoice: inv._id,
         day: pickup.dayKey(),
         active: true
       }).select('number code barcode').lean().catch(()=>null)
      ])
  : [[], [], null, null];
    
   const displayPickupCode =
   (ticket && (ticket.code || ticket.number || ticket.barcode)) ||
   inv.pickupCode ||
   null;
        const lotById = new Map(lots.map(l => [String(l._id), l]));
        const invByLot = new Map();
        for (const r of invRows) {
          const k = String(r.lot);
          if (!invByLot.has(k)) invByLot.set(k, []);
          invByLot.get(k).push(r);
        }
    
        const buyer = resolveBuyer(inv, userDoc);
    // Дізнаємось, чи цей лот у "повторній видачі"
function isReissueRow(r) {
  return (String(r?.status || '').toUpperCase() === 'REISSUE')
      || (String(r?.section || '') === REISSUE_SECTION);
}

        const items = ids.map(id => {
          const sId = String(id);
          const lot = lotById.get(sId);
          const rows = invByLot.get(sId) || [];
          const primary = rows[0] || null;
    
          const barcodes = rows.map(x => x.barcode).filter(Boolean);
          const invLocs = rows
            .map(x => ({ section: x.section || null, bin: x.bin || null }))
            .filter(x => x.section || x.bin);
    
          const lotLoc = lot?.location || {};
          const lotSec = lotLoc.section || lotLoc.letter || lotLoc.code || null;
          const lotBin = (lotLoc.bin ?? lotLoc.binNumber ?? lotLoc.number ?? null);
          if ((lotSec || lotBin) && !invLocs.length) invLocs.push({ section: lotSec || null, bin: lotBin || null });
    
          const isReissue = rows.some(isReissueRow);

// якщо лот у "повторній видачі" — пріоритезуємо локацію повторної видачі
if (isReissue) {
  invLocs.unshift({ section: REISSUE_SECTION, bin: (REISSUE_BIN ?? null) });
}

          return {
            lotId: sId,
            lotNumber: lot?.lotNumber || null,
            title: lot?.title || ('Lot #' + sId.slice(-4)),
            barcode: primary?.barcode || null,
            section: (primary?.section ?? lotSec) || null,
            bin: (primary?.bin ?? lotBin) || null,
            barcodes,
            locations: invLocs,
            reissue: isReissue,
            photo: Array.isArray(lot?.images) && lot.images[0] ? lot.images[0] : null
          };
        });
    
        const deliveredIds = (inv.deliveredLotIds || []).map(String);
        const deliveredCount = deliveredIds.length;
        const pickedIds = (inv.pickedLotIds || []).map(String);

// ⬇️ новий підрахунок %
const progress = await computeProgress(inv, items.length);

// корисно додати анти-кеш ще тут
res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
const reissueCount = items.filter(x => x.reissue).length;


        return res.json({
          invoiceId: String(inv._id),
          status: inv.pickupStatus || 'PENDING_PICK',
          progress,
          pickedLotIds: pickedIds,
          totalItems: items.length,
          pickedCount: pickedIds.length,
          deliveredCount,            // ⬅️ нове
          remaining: Math.max(0, items.length - deliveredCount - pickedIds.length), // ⬅️ коректніший “залишок”
          customer: {
            id: String(inv.user),
            email: userDoc?.email || null,
            phone: userDoc?.phone || null,
             pickupCode: displayPickupCode,           // ← тепер це активний код квитка або fallback
             rawInvoiceCode: inv.pickupCode || null,   // (опційно) для дебагу
            buyerFirstName: buyer.firstName,
            buyerLastName : buyer.lastName,
            buyerFullName : buyer.fullName
          },
          items,
          reissueCount,
          reissueSection: REISSUE_SECTION,
          lotsRaw: lots
        });
      } catch (e) {
        console.error('[staff/orders/:id] error:', e);
        return res.status(500).json({ error: 'SERVER_ERROR' });
      }
    });


    
// ===== Скан товару =====
router.post('/staff/orders/:id/scan-item', async (req, res) => {
  const invoiceId = req.params.id;
  const barcode = String(req.body.barcode || '').trim();
  if (!barcode) return res.status(400).json({ error: 'BARCODE_EMPTY' });

  const lock = await StaffLock.findOne({ invoice: invoiceId });
  if (!lock || String(lock.staff) !== String(req.user._id)) {
    return res.status(423).json({ error: 'ORDER_NOT_LOCKED_BY_YOU' });
  }

  const inv = await Invoice.findById(invoiceId).populate('lots');
  if (!inv) return res.status(404).json({ error: 'NOT_FOUND' });
  if (!isPickup(inv.deliveryMethod)) return res.status(409).json({ error: 'NOT_PICKUP_ORDER' });

  const invRow = await Inventory.findOne({ barcode }).populate('lot');
  if (!invRow || !invRow.lot) {
    await pickup.logAudit?.('SCAN_ITEM_FAIL', { user: req.user._id, invoice: invoiceId, meta: { barcode }, req });
    return res.status(404).json({ error: 'BARCODE_NOT_FOUND' });
  }
  const lotId = invRow.lot._id;



// зберемо всі lotId, що належать замовленню (незалежно від поля)
const allowedIds = new Set((await computePickupLotIds(inv)).map(String));
if (!allowedIds.has(String(lotId))) {
  await pickup.logAudit?.('SCAN_ITEM_FAIL', {
    user: req.user._id, invoice: invoiceId,
    meta:{ barcode, reason:'LOT_NOT_IN_ORDER', lotId: String(lotId) }, req
  });
  return res.status(409).json({ error: 'LOT_NOT_IN_ORDER' });
}


  if ((inv.pickedLotIds || []).some(id => String(id) === String(lotId))) {
    return res.status(409).json({ error: 'ALREADY_SCANNED' });
  }

    inv.pickedLotIds = inv.pickedLotIds || [];
    // захист від дубляжу і уніформність типів
    if (!inv.pickedLotIds.some(id => String(id) === String(lotId))) {
      inv.pickedLotIds.push(lotId); // ← зберігаємо як ObjectId
    }
    inv.markModified && inv.markModified('pickedLotIds'); // на випадок strict-сюрпризів
    await inv.save();
    const progress = await computeProgress(inv);   // ✅
    await pickup.logAudit?.('SCAN_ITEM_OK', { user: req.user._id, invoice: invoiceId, meta: { barcode, lotId }, req });
    const owner = await Invoice.findById(invoiceId).select('user');
    if (owner) emitToUser(String(owner.user), 'order.progress', { invoiceId, progress });
    res.json({ ok: true, lotId: String(lotId), progress });  // ✅
});
// routes/staff-pickup.js  (/ready)
router.post('/staff/orders/:id/ready', async (req, res) => {
  const invoiceId = req.params.id;
  const inv = await Invoice.findById(invoiceId).populate('lots');
  if (!inv) return res.status(404).json({ error: 'NOT_FOUND' });
  if (!isPickup(inv.deliveryMethod)) return res.status(409).json({ error: 'NOT_PICKUP_ORDER' });

  const total  = (await computePickupLotIds(inv)).length;
  const picked = Array.isArray(inv.pickedLotIds) ? inv.pickedLotIds.length : 0;

  if (picked === 0) return res.status(409).json({ error: 'NOTHING_SCANNED' });

  inv.pickupStatus = 'READY_FOR_PICKUP'; // часткова або повна — однаково READY
  inv.statusHistory = inv.statusHistory || [];
  inv.statusHistory.push({ status: 'READY_FOR_PICKUP', by: req.user._id, note: (picked < total ? 'partial' : 'full') });
  await inv.save();

  await pickup.logAudit?.('READY_FOR_PICKUP', { user: req.user._id, invoice: invoiceId, req });
  const owner = await Invoice.findById(invoiceId).select('user');
  if (owner) emitToUser(String(owner.user), 'order.readyForPickup', { invoiceId, status: 'READY_FOR_PICKUP' });
  res.json({ ok: true, status: 'READY_FOR_PICKUP' });
});


// routes/staff-pickup.js  (/abort-ready)
router.post('/staff/orders/:id/abort-ready', async (req, res) => {
  const invoiceId = req.params.id;

  const lock = await StaffLock.findOne({ invoice: invoiceId });
  if (!lock || String(lock.staff) !== String(req.user._id)) {
    return res.status(423).json({ error: 'ORDER_NOT_LOCKED_BY_YOU' });
  }

  const inv = await Invoice.findById(invoiceId);
  if (!inv) return res.status(404).json({ error: 'NOT_FOUND' });
  if (!isPickup(inv.deliveryMethod)) return res.status(409).json({ error: 'NOT_PICKUP_ORDER' });

  const st = inv.pickupStatus || 'PENDING_PICK';
  if (st !== 'READY_FOR_PICKUP' && st !== 'IN_PROGRESS') {
    return res.status(409).json({ error: 'ORDER_NOT_READY_OR_IN_PROGRESS' });
  }

  const objIds = (inv.pickedLotIds || []).map(id => new (require('mongoose').Types.ObjectId)(String(id)));

  if (objIds.length) {
    await Inventory.updateMany(
      { lot: { $in: objIds } },
      {
        $set: {
          section: REISSUE_SECTION,
          bin: REISSUE_BIN,
          status: 'REISSUE',
          'sectionDates.reissue': new Date()
        }
      }
    );
  }

  inv.pickupStatus = 'PENDING_PICK';
  inv.statusHistory = inv.statusHistory || [];
  inv.statusHistory.push({ status: 'PENDING_PICK', by: req.user._id, note: 'no_show_reissue_partial' });
  await inv.save();

  const dkey = pickup.dayKey();
  const dropped = await pickup.deactivateUserTicketsForToday(inv.user);
  await pickup.rotateInvoicePickupCode(inv._id);

  await pickup.logAudit?.('ABORT_READY_REISSUE', {
    user: req.user._id, invoice: invoiceId, meta: { dropped, affectedLots: objIds.length }, req
  });

  const owner = await Invoice.findById(invoiceId).select('user');
  if (owner) {
    emitToUser(String(owner.user), 'queue.reset', { reason: 'NO_SHOW' });
    emitToUser(String(owner.user), 'order.status', { invoiceId, status: 'PENDING_PICK' });
  }

  emitToStaff('queue.updated', { invoiceId });
  emitToDay(dkey, 'queue.updated', { invoiceId });

  return res.json({
    ok: true,
    status: 'PENDING_PICK',
    reissueSection: REISSUE_SECTION,
    reissueBin: REISSUE_BIN
  });
});


router.post('/staff/orders/:id/pick-lot', async (req, res) => {
  const invoiceId = req.params.id;
  const lotIdStr = String(req.body.lotId || '').trim();
  if (!lotIdStr) return res.status(400).json({ error: 'LOT_ID_EMPTY' });

  // валідність ObjectId
  if (!Types.ObjectId.isValid(lotIdStr)) {
    return res.status(400).json({ error: 'LOT_ID_INVALID' });
  }
  const lotObjId = new Types.ObjectId(lotIdStr);

  // лок
  const lock = await StaffLock.findOne({ invoice: invoiceId });
  if (!lock || String(lock.staff) !== String(req.user._id)) {
    return res.status(423).json({ error: 'ORDER_NOT_LOCKED_BY_YOU' });
  }

  const inv = await Invoice.findById(invoiceId);
  if (!inv) return res.status(404).json({ error: 'NOT_FOUND' });
  if (!isPickup(inv.deliveryMethod)) return res.status(409).json({ error: 'NOT_PICKUP_ORDER' });

  // перевірка що цей лот належить замовленню (порівнюємо як рядки)
  const allowedIds = new Set((await computePickupLotIds(inv)).map(String));
  if (!allowedIds.has(lotIdStr)) {
    return res.status(409).json({ error: 'LOT_NOT_IN_ORDER' });
  }

  // уніфікуємо масив, прибираємо дубль
  inv.pickedLotIds = (inv.pickedLotIds || []).map(x => new Types.ObjectId(String(x)));
  if (inv.pickedLotIds.some(id => String(id) === lotIdStr)) {
    return res.status(409).json({ error: 'ALREADY_SCANNED' });
  }

  inv.pickedLotIds.push(lotObjId);
  inv.markModified && inv.markModified('pickedLotIds');
  await inv.save();

  const progress = await computeProgress(inv);   // ✅
  await pickup.logAudit?.('PICK_LOT_MANUAL', { user: req.user._id, invoice: invoiceId, meta: { lotId: lotIdStr }, req });
  const owner = await Invoice.findById(invoiceId).select('user');
  if (owner) emitToUser(String(owner.user), 'order.progress', { invoiceId, progress });
  res.json({ ok: true, lotId: lotIdStr, progress });       // ✅

});

// routes/staff-pickup.js  (/unpick-lot)
router.post('/staff/orders/:id/unpick-lot', async (req, res) => {
  const invoiceId = req.params.id;
  const lotIdStr = String(req.body.lotId || '').trim();
  if (!lotIdStr) return res.status(400).json({ error: 'LOT_ID_EMPTY' });
  if (!Types.ObjectId.isValid(lotIdStr)) {
    return res.status(400).json({ error: 'LOT_ID_INVALID' });
  }

  const lock = await StaffLock.findOne({ invoice: invoiceId });
  if (!lock || String(lock.staff) !== String(req.user._id)) {
    return res.status(423).json({ error: 'ORDER_NOT_LOCKED_BY_YOU' });
  }

  const inv = await Invoice.findById(invoiceId);
  if (!inv) return res.status(404).json({ error: 'NOT_FOUND' });
  if (!isPickup(inv.deliveryMethod)) return res.status(409).json({ error: 'NOT_PICKUP_ORDER' });

  const beforeIds = (inv.pickedLotIds || []).map(x => String(x));
  const afterIds  = beforeIds.filter(id => id !== lotIdStr);

  // 🔁 Ідемпотентність: якщо нічого не змінилося — теж ок
  const changed = afterIds.length !== beforeIds.length;

  inv.pickedLotIds = afterIds.map(s => new Types.ObjectId(s));
  inv.markModified && inv.markModified('pickedLotIds');
  await inv.save();

  const progress = await computeProgress(inv);
  if (changed) {
    await pickup.logAudit?.('UNPICK_LOT_MANUAL', { user: req.user._id, invoice: invoiceId, meta: { lotId: lotIdStr }, req });
  } else {
    await pickup.logAudit?.('UNPICK_LOT_NOOP', { user: req.user._id, invoice: invoiceId, meta: { lotId: lotIdStr }, req });
  }

  const owner = await Invoice.findById(invoiceId).select('user');
  if (owner) emitToUser(String(owner.user), 'order.progress', { invoiceId, progress });

  return res.json({ ok: true, lotId: lotIdStr, progress, changed });
});


// routes/staff-pickup.js
router.post('/staff/orders/:id/signature', async (req, res) => {
  const invoiceId = req.params.id;
  const dataUrl = String(req.body.dataUrl || '');
  if (!dataUrl.startsWith('data:image/png')) {
    return res.status(400).json({ error: 'BAD_SIGNATURE' });
  }

  const inv = await Invoice.findById(invoiceId);
  if (!inv) return res.status(404).json({ error: 'NOT_FOUND' });
  if (!isPickup(inv.deliveryMethod)) return res.status(409).json({ error: 'NOT_PICKUP_ORDER' });

  // Повний список лотів інвойсу
  const totalLotIds = await computePickupLotIds(inv);
  const totalLots = totalLotIds.length;

  // Що саме видаємо зараз
  const selected = Array.isArray(req.body.selectedLotIds) ? req.body.selectedLotIds.map(String) : null;
  const pickedNow = (inv.pickedLotIds || []).map(String);
  const deliverNow = (selected && selected.length)
    ? selected.filter(id => pickedNow.includes(id)) // з selected беремо тільки реально підібрані
    : pickedNow.slice();                             // якщо не передали selected — видати весь підібраний набір

  if (!deliverNow.length) {
    return res.status(409).json({ error: 'NOTHING_TO_DELIVER' });
  }

// Зберігаємо/оновлюємо підпис (1:1 до інвойсу)
const sig = await Signature.findOneAndUpdate(
  { invoice: inv._id },                                      // унікальний ключ
  {
    $set: {
      user: inv.user,
      image: dataUrl,
      meta: { ip: req.ip, ua: req.headers['user-agent'], lots: deliverNow },
      updatedAt: new Date()
    },
    $setOnInsert: { createdAt: new Date() }
  },
  { upsert: true, new: true }
);

  // 1) Зафіксувати видані: переносимо до deliveredLotIds
  const deliveredSet = new Set((inv.deliveredLotIds || []).map(x => String(x)));
  for (const id of deliverNow) deliveredSet.add(id);
  inv.signature = sig._id;
  inv.deliveredLotIds = [...deliveredSet];

  // 2) ❗️Політика "очистити замовлення після підпису":
  //    скидаємо ВСІ позначки відбору (навіть якщо щось було підібрано, але не видано)
  inv.pickedLotIds = []; // ← ключова зміна

  // 3) Фінальний статус:
  //    якщо видано всі лоти інвойсу — закриваємо (DELIVERED),
  //    якщо видано частину — закриваємо поточну сесію і повертаємо в PENDING_PICK (щоб наступного разу стартувати з нуля)
  const allDelivered = (inv.deliveredLotIds.length >= totalLots && totalLots > 0);
  inv.pickupStatus = allDelivered ? 'DELIVERED' : 'PENDING_PICK';
  inv.statusHistory = inv.statusHistory || [];
  inv.statusHistory.push({
    status: inv.pickupStatus,
    by: req.user._id,
    note: allDelivered ? 'full_delivered' : 'partial_delivered_session_closed'
  });

  await inv.save();

 // URL сторінки успіху для клієнта
const successUrl = `/queue/success?kind=${allDelivered ? 'full' : 'partial'}&delivered=${deliverNow.length}&total=${totalLots}`;

  // Проставити статуси лотам, які видані зараз — для адмін-списку
  const { Types } = require('mongoose');
  const deliverObjIds = deliverNow
    .filter(id => Types.ObjectId.isValid(id))
    .map(id => new Types.ObjectId(id));

  await Lot.updateMany(
    { _id: { $in: deliverObjIds } },
    {
      $set: {
        isCollected: true,
        orderStatus: 'collected',
        'sectionDates.picked_up': new Date()
      }
    }
  );

  // Черга: деактивуємо тікети і ротуємо код — наступного разу клієнт має знову сканувати QR
   const dropped = await pickup.deactivateUserTicketsForToday(inv.user);
   // (опційно) залиши лог dropped у logAudit/meta  await pickup.rotateInvoicePickupCode(inv._id);

  await pickup.logAudit?.('DELIVERED_SESSION_CLOSED', {
    user: req.user._id, invoice: inv._id,
    meta: { deliveredNow: deliverNow, totalLots, totalDelivered: inv.deliveredLotIds.length, allDelivered },
    req
  });

  // Події клієнту: успіх + закриття черги
  const owner = await Invoice.findById(invoiceId).select('user');
  if (owner) {
    emitToUser(String(owner.user), 'order.delivered', {
      invoiceId: String(inv._id),
      status: inv.pickupStatus,
      kind: allDelivered ? 'full' : 'partial',
      deliveredNowCount: deliverNow.length,
      totalDelivered: inv.deliveredLotIds.length,
      totalLots,
      redirectTo: successUrl
    });
    emitToUser(String(owner.user), 'queue.removed', { invoiceId: String(inv._id) });
  }

  // Події персоналу: оновити списки і ЗАВЖДИ закрити поточне замовлення зі сторінки комплектації
  emitToStaff('queue.updated', { invoiceId: String(inv._id) });
  emitToStaff('order.closed', { invoiceId: String(inv._id) });

  const dkey = pickup.dayKey();
  emitToDay(dkey, 'queue.updated', { invoiceId: String(inv._id) });

  const message = allDelivered
    ? `Wydano wszystkie pozycje (${inv.deliveredLotIds.length}/${totalLots}). Sesja zakończona.`
    : `Wydano ${deliverNow.length} pozycji. Sesję zamknięto — aby odebrać pozostałe, zeskanuj ponownie kod dzienny i rozpocznij kompletację od nowa.`;


  return res.json({
    ok: true,
    status: inv.pickupStatus,
    kind: allDelivered ? 'full' : 'partial',
    deliveredNowCount: deliverNow.length,
    totalDelivered: inv.deliveredLotIds.length,
    totalLots,
    message,
    redirectTo: successUrl

  });
});



// ===== Скасування =====
router.post('/staff/orders/:id/cancel', async (req, res) => {
  const invoiceId = req.params.id;
  const reason = String(req.body.reason || 'cancel');

  const inv = await Invoice.findById(invoiceId);
  if (!inv) return res.status(404).json({ error: 'NOT_FOUND' });
if (!isPickup(inv.deliveryMethod)) return res.status(409).json({ error: 'NOT_PICKUP_ORDER' });

  inv.pickupStatus = 'CANCELED';
  inv.statusHistory = inv.statusHistory || [];
  inv.statusHistory.push({ status: 'CANCELED', by: req.user._id, note: reason });
  await inv.save();

  await StaffLock.deleteOne({ invoice: invoiceId });

// стало (деактивуємо всі активні сьогоднішні квитки КОРИСТУВАЧА):
await QueueTicket.updateMany(
  { user: inv.user, day: require('../services/pickup').dayKey(), active: true },
  { $set: { active: false } }
);
  await pickup.logAudit?.('CANCELLED', { user: req.user._id, invoice: inv._id, meta: { reason }, req });
  emitToUser(String(inv.user), 'order.canceled', { invoiceId: String(inv._id), status: 'CANCELED' });
  emitToStaff('queue.updated', { invoiceId: String(inv._id) });

// ➕ додай:
const dkey = pickup.dayKey();
emitToDay(dkey, 'queue.updated', { invoiceId: String(inv._id) });
  res.json({ ok: true, status: 'CANCELED' });
});

// HTML-сторінки
router.get('/staff', (req, res) => {
  res.render('staff/queue', { user: req.user });
});

router.get('/staff/orders/:id/view', (req, res) => {
    const csrfToken = typeof req.csrfToken === 'function' ? req.csrfToken() : null;
    res.render('staff/order', { user: req.user, invoiceId: req.params.id, csrfToken });
   });

module.exports = router;