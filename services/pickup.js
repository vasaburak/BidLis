// services/pickup.js
const crypto = require('crypto');
const Invoice = require('../models/invoice');
const QueueTicket = require('../models/QueueTicket');
const Counter = require('../models/Counter');

// === Бізнес-день (00:00 за замовчуванням; змінюй через QUEUE_ROLLOVER_HOUR) ===
function businessDateStr(date = new Date()) {
  const rollHour = Number(process.env.QUEUE_ROLLOVER_HOUR ?? 0); // 0 = північ
  const dt = new Date(date);
  if (dt.getHours() < rollHour) dt.setDate(dt.getDate() - 1);
  const yyyy = dt.getFullYear();
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const dd = String(dt.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}
function dayKey() { return businessDateStr().replace(/-/g, ''); }


// === Персональний код для замовлення (інвойсу) ===
function genPickupCode() {
  return crypto.randomBytes(6)
    .toString('base64url')
    .replace(/[^A-Za-z0-9]/g,'')
    .slice(0,8)
    .toUpperCase();
}

function ensurePickupCode(inv) {
  if (!inv.pickupCode || typeof inv.pickupCode !== 'string' || inv.pickupCode.length < 6) {
    inv.pickupCode = genPickupCode();
  }
  return inv.pickupCode;
}


async function createTicketsForUser(userId) {
  const d = dayKey();

  // усі інвойси юзера, що можуть видаватися як pickup
  const invoices = await Invoice.find({
    user: userId,
    deliveryMethod: 'pickup',
    $or: [
      { pickupStatus: { $exists: false } },
      { pickupStatus: { $in: ['PENDING_PICK','IN_PROGRESS','READY_FOR_PICKUP'] } }
    ]
  }).select('_id').lean();

  if (!invoices.length) return 0;

  // головний інвойс, який будемо “прив’язувати” до квитка користувача
  const primaryInvoiceId = invoices[0]._id;

  // лічильник дня (YYYYMMDD)
  const counterKey = `queue-${d}`;
  await Counter.findOneAndUpdate(
    { key: counterKey },
    { $setOnInsert: { key: counterKey, seq: 0 } },
    { upsert: true, new: true }
  );

  // шукаємо сьогоднішній квиток КОРИСТУВАЧА
  let ticket = await QueueTicket.findOne({ user: userId, day: d });

  if (!ticket) {
    // створюємо НОВИЙ номер для людини
    const next = await Counter.findOneAndUpdate(
      { key: counterKey },
      { $inc: { seq: 1 } },
      { new: true }
    );

    try {
      await QueueTicket.create({
        user: userId,
        invoice: primaryInvoiceId,   // просто прив’язка до одного з інвойсів
        day: d,
        number: next.seq,            // ← номер дня (1,2,3…)
        scannedAt: new Date(),
        active: true
      });
    } catch (e) {
      // ідемпотентність на випадок гонки по (user,day)
      if (e && e.code !== 11000) throw e;
    }

    return 1;
  }

  // є квиток: якщо неактивний — РЕАКТИВУЄМО й даємо новий номер (старий не звільняємо)
  if (!ticket.active) {
    const next = await Counter.findOneAndUpdate(
      { key: counterKey },
      { $inc: { seq: 1 } },
      { new: true }
    );
    ticket.active    = true;
    ticket.number    = next.seq;
    ticket.scannedAt = new Date();
    // оновимо “прив'язаний” інвойс до актуального
    ticket.invoice   = primaryInvoiceId;
    await ticket.save();
    return 1;
  }

  // уже активний — нічого не міняємо
  return 0;
}




// === Зведення для клієнта (як у тебе було) ===
async function userPrimaryTicket(userId) {
  const d = dayKey();
  return QueueTicket.findOne({ user: userId, day: d, active: true })
    .sort({ scannedAt: 1 })
    .lean();
}

// services/pickup.js
function percentProgress(inv) {
  const total = Array.isArray(inv.lots) ? inv.lots.length : 0;
  const delivered = Array.isArray(inv.deliveredLotIds) ? inv.deliveredLotIds.length : 0;
  const picked = Array.isArray(inv.pickedLotIds) ? inv.pickedLotIds.length : 0;
  if (total <= 0) return 0;

  const done = delivered > 0 ? delivered : picked;
  return Math.round((done / total) * 100);
}


async function userQueueSummary(userId) {
  const t = await userPrimaryTicket(userId);
  if (!t) return null;

  const d = t.day;

  const aheadUsers = await QueueTicket.distinct('user', {
    day: d,
    active: true,
    scannedAt: { $lt: t.scannedAt }
  });
  const ahead = aheadUsers.length;

  const inv = await Invoice.findById(t.invoice)
    .select('pickupStatus lots pickedLotIds pickupCode')
    .lean();
  const displayPickupCode = inv?.pickupCode || null;

  return {
    invoiceId: String(t.invoice),
    number: t.number,          // ← лишається черговий номер
    ahead,
    status: (inv?.pickupStatus) || 'PENDING_PICK',
    progress: percentProgress(inv || {}),
    code: displayPickupCode     // ← показуємо саме pickupCode
  };
}
async function cleanupQueueTickets() {
  const d = dayKey();
  await QueueTicket.updateMany({ day: { $ne: d }, active: true }, { $set: { active: false } });
}
// services/pickup.js  (ДОДАЙ)
async function logAudit(event, { user, invoice, meta = {}, req } = {}) {
  // Мінімальна реалізація, щоб не падало. За бажанням — зробиш модель Audit і запис у БД.
  try {
    const ip = req?.ip;
    const ua = req?.headers?.['user-agent'];
    console.log('[AUDIT]', event, { user: String(user || ''), invoice: invoice ? String(invoice) : null, meta, ip, ua, at: new Date().toISOString() });
  } catch (e) {
    // не валимо основний потік
  }
}


// === ДЕАКТИВАЦІЯ УСІХ ДЕННИХ КВИТКІВ КОРИСТУВАЧА ===
async function deactivateUserTicketsForToday(userId) {
  const d = dayKey();
  const r = await QueueTicket.updateMany(
    { user: userId, day: d, active: true },
    { $set: { active: false } }
  );
  return r?.modifiedCount || 0;
}

// === РОТАЦІЯ КОДУ ВИДАЧІ ДЛЯ ІНВОЙСУ (щоб старий став невалідним) ===
async function rotateInvoicePickupCode(invoiceId) {
  const inv = await Invoice.findById(invoiceId);
  if (!inv) return null;
  inv.pickupCode = genPickupCode(); // генеруємо новий
  await inv.save();
  return inv.pickupCode;
}

module.exports = {
  dayKey,
  ensurePickupCode,
  createTicketsForUser,
  userPrimaryTicket,
  userQueueSummary,
  percentProgress,
  cleanupQueueTickets,
  logAudit,
  // ⬇️ нове
  deactivateUserTicketsForToday,
  rotateInvoicePickupCode
};
