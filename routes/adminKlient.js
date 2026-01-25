// routes/adminKlient.js
const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');

// ВАЖЛИВО: виправлений шлях
const ensureRole = require('./middleware/ensureRole');

const User = require('../models/user');
const Lot = require('../models/lot');
const Debt = require('../models/Debt');
const Invoice = require('../models/invoice');
const BalanceTx = require('../models/BalanceTransaction');

// ===== UTIL =====
function rangeFor(period) {
  const now = new Date();
  const start = new Date();
  if (period === 'today') {
    start.setHours(0, 0, 0, 0);
  } else if (period === 'week') {
    const day = (now.getDay() + 6) % 7; // 0=понеділок
    start.setDate(now.getDate() - day);
    start.setHours(0, 0, 0, 0);
  } else if (period === 'month') {
    start.setDate(1);
    start.setHours(0, 0, 0, 0);
  } else {
    return null;
  }
  return { $gte: start, $lte: now };
}

const ALLOWED_ROLES = ['admin', 'manager', 'worker', 'user'];

function normalizeRole(u) {
  if (u?.role && ALLOWED_ROLES.includes(u.role)) return u.role;
  if (u?.isAdmin) return 'admin';
  return 'user';
}


async function settleDebtsFromBalanceAdmin(userId) {
  const user = await User.findById(userId);
  if (!user) return { paid: 0, spent: 0 };

  const debts = await Debt.find({ user: user._id, isPaid: false }).sort({ createdAt: 1 });
  let paid = 0, spent = 0;

  for (const d of debts) {
    const need = Number(d.amount || 0);
    if (!Number.isFinite(need) || need <= 0) continue;

    if ((user.balance || 0) < need) break; // часткові не робимо

    const before = Number(user.balance || 0);
    user.balance = +(before - need).toFixed(2);
    await user.save();

    await BalanceTx.create({
      user: user._id,
      type: 'debit_debt',
      amount: need,
      balanceBefore: before,
      balanceAfter: user.balance,
      meta: { debtId: d._id, note: 'Admin settlement from balance' }
    });

    d.isPaid = true;
    d.paidAt = new Date();
    await d.save();

    paid += 1;
    spent += need;
  }

  return { paid, spent };
}

// Збір метрик по користувачах (швидкі словники)
async function collectUserStats(userIds) {
  if (!userIds.length) {
    return {
      unpaidByUser: new Map(),
      paidByUser: new Map(),
      winningUnpaidByUser: new Map(),
      bids7dByUser: new Map(),
      invByUser60d: new Map(),
      invTotalByUser: new Map(),
      invUnpaidByUser: new Map(),
    };
  }

  const idSet = userIds.map(id => new mongoose.Types.ObjectId(id));

  // 1) Несплачені борги (count + sum)
  const unpaidDebtsAgg = await Debt.aggregate([
    { $match: { user: { $in: idSet }, isPaid: false } },
    { $group: { _id: '$user', count: { $sum: 1 }, sum: { $sum: '$amount' } } },
  ]);
  const unpaidByUser = new Map(unpaidDebtsAgg.map(x => [String(x._id), { count: x.count, sum: x.sum }]));

  // 2) Сплачені борги + середній час оплати
  const paidDebtsAgg = await Debt.aggregate([
    { $match: { user: { $in: idSet }, isPaid: true } },
    {
      $addFields: {
        paidAtSafe: { $ifNull: ['$paidAt', '$updatedAt'] },
        createdAtSafe: { $ifNull: ['$createdAt', '$$NOW'] },
      },
    },
    {
      $project: {
        user: 1,
        daysToPay: {
          $divide: [{ $subtract: ['$paidAtSafe', '$createdAtSafe'] }, 1000 * 60 * 60 * 24],
        },
      },
    },
    {
      $group: {
        _id: '$user',
        paidCount: { $sum: 1 },
        avgDaysToPay: { $avg: '$daysToPay' },
      },
    },
  ]);
  const paidByUser = new Map(
    paidDebtsAgg.map(x => [String(x._id), { paidCount: x.paidCount, avgDaysToPay: x.avgDaysToPay }]),
  );

  // 3) Виграні, але не оплачені лоти
  const winningUnpaidAgg = await Lot.aggregate([
    { $match: { winner: { $in: idSet }, paymentStatus: 'unpaid' } },
    { $group: { _id: '$winner', count: { $sum: 1 } } },
  ]);
  const winningUnpaidByUser = new Map(winningUnpaidAgg.map(x => [String(x._id), x.count]));

  // 4) Активність за 7 днів (ставки)
  const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const activeAgg = await Lot.aggregate([
    { $match: { 'bids.0': { $exists: true } } },
    { $unwind: '$bids' },
    // Підтримуємо обидві схеми: bids.user або bids.user._id
    {
      $addFields: {
        bidUserId: { $ifNull: ['$bids.user._id', '$bids.user'] },
      },
    },
    { $match: { 'bids.date': { $gte: sevenDaysAgo }, bidUserId: { $in: idSet } } },
    { $group: { _id: '$bidUserId', bids7d: { $sum: 1 } } },
  ]);
  const bids7dByUser = new Map(activeAgg.map(x => [String(x._id), x.bids7d]));

  // 5) Інвойси
  const sixtyDaysAgo = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000);
  const inv60Agg = await Invoice.aggregate([
    { $match: { user: { $in: idSet }, status: 'paid', paymentDate: { $gte: sixtyDaysAgo } } },
    { $group: { _id: '$user', paidInvoices60d: { $sum: 1 } } },
  ]);
  const invByUser60d = new Map(inv60Agg.map(x => [String(x._id), x.paidInvoices60d]));

  const invTotalAgg = await Invoice.aggregate([
    { $match: { user: { $in: idSet } } },
    { $group: { _id: '$user', total: { $sum: 1 } } },
  ]);
  const invTotalByUser = new Map(invTotalAgg.map(x => [String(x._id), x.total]));

  const invUnpaidAgg = await Invoice.aggregate([
    { $match: { user: { $in: idSet }, status: 'unpaid' } },
    { $group: { _id: '$user', count: { $sum: 1 } } },
  ]);
  const invUnpaidByUser = new Map(invUnpaidAgg.map(x => [String(x._id), x.count]));

  return {
    unpaidByUser,
    paidByUser,
    winningUnpaidByUser,
    bids7dByUser,
    invByUser60d,
    invTotalByUser,
    invUnpaidByUser,
  };
}

// ===== LIST =====
router.get('/', ensureRole('admin'), async (req, res, next) => {
  try {
    // Фільтри/сортування/пагінація
    const {
      q = '',
      period = '', // today|week|month
      debt = '', // unpaid|paid
      winningUnpaid = '', // 'true'
      active = '', // 'true'
      canBid = '', // blocked|allowed
      whitelistOnly = '',
      includeDeleted = '',
      role = '', // admin|manager|worker|user
      sort = 'createdAt:desc', // поле:напрям
      page = '1',
      perPage = '50',
    } = req.query;

    const base = {};
    if (includeDeleted !== 'true') base.isDeleted = { $ne: true };

    if (q) {
      base.$or = [
        { name: { $regex: q, $options: 'i' } },
        { email: { $regex: q, $options: 'i' } },
        { phone: { $regex: q, $options: 'i' } },
      ];
    }

    const dateRange = rangeFor(period);
    if (dateRange) base.createdAt = dateRange;

    if (canBid === 'blocked') base.biddingBlocked = true;
    if (canBid === 'allowed') base.biddingBlocked = { $ne: true };


    // Підвантажимо максимум 1000 (дод. пагінацію БД можна додати за потреби)
    const usersRaw = await User.find(base).sort({ createdAt: -1 }).limit(1000).lean();

    const ids = usersRaw.map(u => u._id);
    const stats = await collectUserStats(ids);

    // ...після usersRaw, stats
const decorated = usersRaw.map(u => {
  // ✅ фолбек дати з ObjectId, якщо createdAt відсутній
  const createdAtSafe =
    u.createdAt ||
    (u._id && typeof u._id.getTimestamp === 'function' ? u._id.getTimestamp() : null);

  const id = String(u._id);
  const unpaid   = stats.unpaidByUser.get(id)       || { count: 0, sum: 0 };
  const paid     = stats.paidByUser.get(id)         || { paidCount: 0, avgDaysToPay: null };
  const winUnp   = stats.winningUnpaidByUser.get(id)|| 0;
  const bids7d   = stats.bids7dByUser.get(id)       || 0;
  const inv60d   = stats.invByUser60d.get(id)       || 0;
  const invTotal = stats.invTotalByUser.get(id)     || 0;
  const invUnpaid= stats.invUnpaidByUser.get(id)    || 0;

  const isActive = (u.whiteListedActive || bids7d > 0) && (unpaid.sum || 0) === 0;

  return {
    ...u,
    _createdAtFallback: createdAtSafe,     // ⬅️ додано
    _roleComputed: normalizeRole(u),
    _metrics: {
      unpaidCount: unpaid.count,
      unpaidSum: unpaid.sum,
      paidDebtsCount: paid.paidCount,
      avgDaysToPay: paid.avgDaysToPay,
      wonUnpaidCount: winUnp,
      bids7d,
      paidInvoices60d: inv60d,
      invoicesTotal: invTotal,
      invoicesUnpaid: invUnpaid,
      isActive,
    },
  };
});

   // Додаткові фільтри по метриках
   let filtered = decorated;
   if (debt === 'unpaid') filtered = filtered.filter(u => (u._metrics.unpaidSum || 0) > 0);
   if (debt === 'paid') filtered = filtered.filter(u => (u._metrics.paidDebtsCount || 0) > 0);
   if (winningUnpaid === 'true') filtered = filtered.filter(u => (u._metrics.wonUnpaidCount || 0) > 0);
   if (active === 'true') filtered = filtered.filter(u => u._metrics.isActive);
   if (whitelistOnly === 'true') filtered = filtered.filter(u => u.whiteListedActive === true);

   
      // ...додаткові фільтри...
      if (role && ALLOWED_ROLES.includes(role)) {
        filtered = filtered.filter(u => u._roleComputed === role); // ✅ тепер враховує і isAdmin
      }
 
    // Сортування
    const [sortField, sortDirRaw] = String(sort).split(':');
    const sortDir = sortDirRaw === 'asc' ? 1 : -1;
    const sorter = (a, b) => {
      const get = (u, path) => {
        if (path.startsWith('_metrics.')) {
          const key = path.replace('_metrics.', '');
          return u._metrics[key];
        }
        return u[path];
      };
      const av = get(a, sortField) ?? 0;
      const bv = get(b, sortField) ?? 0;
      if (av < bv) return -1 * sortDir;
      if (av > bv) return 1 * sortDir;
      return 0;
    };
    if (sortField) filtered = filtered.sort(sorter);

    // Пагінація (в пам'яті)
    const pageNum = Math.max(parseInt(page, 10) || 1, 1);
    const per = Math.min(Math.max(parseInt(perPage, 10) || 50, 10), 200);
    const start = (pageNum - 1) * per;
    const paged = filtered.slice(start, start + per);

    res.render('admin/klient/index', {
      users: paged,
      query: req.query,
      counters: {
        total: usersRaw.length,
        filtered: filtered.length,
        page: pageNum,
        pages: Math.max(Math.ceil(filtered.length / per), 1),
        perPage: per,
      },
      roles: ALLOWED_ROLES,
      sortOptions: [
        { v: 'createdAt:desc', t: 'Реєстрація ↓' },
        { v: 'createdAt:asc', t: 'Реєстрація ↑' },
        { v: '_metrics.unpaidSum:desc', t: 'Борг (сума) ↓' },
        { v: '_metrics.unpaidSum:asc', t: 'Борг (сума) ↑' },
        { v: '_metrics.invoicesTotal:desc', t: 'Інвойси (всього) ↓' },
        { v: '_metrics.invoicesTotal:asc', t: 'Інвойси (всього) ↑' },
        { v: '_metrics.bids7d:desc', t: 'Ставки 7д ↓' },
        { v: '_metrics.bids7d:asc', t: 'Ставки 7д ↑' },
      ],
    });
  } catch (e) {
    next(e);
  }
});

// ===== SHOW =====
router.get('/:id', ensureRole('admin'), async (req, res, next) => {
  try {
    const user = await User.findById(req.params.id).lean();
    if (!user) return res.status(404).send('User not found');

    const [debts, invoices, wonUnpaid] = await Promise.all([
      Debt.find({ user: user._id }).sort({ createdAt: -1 }).lean(),
      Invoice.find({ user: user._id }).sort({ paymentDate: -1, createdAt: -1 }).lean(),
      Lot.find({ winner: user._id, paymentStatus: 'unpaid' })
        .select('title currentPrice endTime')
        .lean(),
    ]);

    const unpaid = debts.filter(d => !d.isPaid);
    const paid = debts.filter(d => d.isPaid);
    const avgDaysToPay = paid.length
      ? paid.reduce(
          (sum, d) =>
            sum +
            Math.max(0, ((d.paidAt || d.updatedAt || new Date()) - (d.createdAt || new Date())) / (1000 * 60 * 60 * 24)),
          0,
        ) / paid.length
      : null;

      res.render('admin/klient/show', {
        user: { ...user, _roleComputed: normalizeRole(user) }, // ✅
        debts,
        invoices,
        wonUnpaid,
        roles: ALLOWED_ROLES,
        metrics: {
          unpaidCount: unpaid.length,
          unpaidSum: unpaid.reduce((s, d) => s + (d.amount || 0), 0),
          paidCount: paid.length,
          avgDaysToPay,
          invoicesTotal: invoices.length,
          invoicesUnpaid: invoices.filter(i => i.status === 'unpaid').length,
        },
      });
  } catch (e) {
    next(e);
  }
});

// ===== ACTIONS =====

// адмін: списати борги з балансу користувача (по черзі, без часткових)
router.post('/:id/settle-from-balance', ensureRole('admin'), async (req, res, next) => {
  try {
    const uid = req.params.id;
    const result = await settleDebtsFromBalanceAdmin(uid);

    // Можна додати легкий фідбек через query (якщо захочеш відображати в шаблоні)
    const q = new URLSearchParams({
      msg: result.paid > 0
        ? `Оплачено боргів: ${result.paid}, списано: ${result.spent.toFixed(2)}`
        : 'Недостатньо балансу або немає активних боргів'
    }).toString();

    // Повертаємося на ту ж сторінку списку
    res.redirect(`/admin/klient?${q}`);
  } catch (e) {
    next(e);
  }
});

// ставки: блок/розблок
router.post('/:id/toggle-bidding', ensureRole('admin'), async (req, res, next) => {
  try {
    const { block } = req.body; // 'true'|'false'
    await User.findByIdAndUpdate(req.params.id, { $set: { biddingBlocked: block === 'true' } });
    res.redirect('back');
  } catch (e) {
    next(e);
  }
});

// бан/розбан
router.post('/:id/toggle-ban', ensureRole('admin'), async (req, res, next) => {
  try {
    const { ban } = req.body;
    await User.findByIdAndUpdate(req.params.id, { $set: { isBanned: ban === 'true' } });
    res.redirect('back');
  } catch (e) {
    next(e);
  }
});

// white-list on/off
router.post('/:id/toggle-whitelist', ensureRole('admin'), async (req, res, next) => {
  try {
    const { active } = req.body;
    await User.findByIdAndUpdate(req.params.id, { $set: { whiteListedActive: active === 'true' } });
    res.redirect('back');
  } catch (e) {
    next(e);
  }
});

// м'яке видалення
router.post('/:id/soft-delete', ensureRole('admin'), async (req, res, next) => {
  try {
    const user = await User.findById(req.params.id);
    if (!user) return res.redirect('back');
    if (user.isDeleted) return res.redirect('back');

    const stamp = Date.now();
    user.deletedSnapshot = { email: user.email, phone: user.phone, name: user.name };
    user.isDeleted = true;
    user.deletedAt = new Date();
    user.email = `deleted+${user._id}.${stamp}@local`;
    user.phone = `DELETED-${user._id}-${stamp}`;
    await user.save();

    res.redirect('back');
  } catch (e) {
    next(e);
  }
});

// очистити борги (позначити сплаченими)
router.post('/:id/clear-debts', ensureRole('admin'), async (req, res, next) => {
  try {
    const uid = new mongoose.Types.ObjectId(req.params.id);
    await Debt.updateMany(
      { user: uid, isPaid: false },
      { $set: { isPaid: true, isConfirmedByAdmin: true, paidAt: new Date() } },
    );
    // Якщо у User є денормалізоване поле debts — чистимо коректно
    const u = await User.findById(uid);
    if (u && Array.isArray(u.debts)) {
      u.debts = (u.debts || []).map(d => ({ ...d, isPaid: true, paidAt: new Date() }));
      await u.save();
    }
    res.redirect('back');
  } catch (e) {
    next(e);
  }
});

// редагування базових полів
router.post('/:id/edit', ensureRole('admin'), async (req, res, next) => {
  try {
    const { name, email, phone, address } = req.body;
    await User.findByIdAndUpdate(
      req.params.id,
      {
        $set: {
          name: name?.trim() || '',
          email: email?.trim(),
          phone: phone?.trim(),
          address: address?.trim() || '',
        },
      },
      { runValidators: true },
    );
    res.redirect(`/admin/klient/${req.params.id}`);
  } catch (e) {
    if (e?.code === 11000) return res.status(400).send('Email або phone вже зайняті.');
    next(e);
  }
});

router.post('/:id/set-role', ensureRole('admin'), async (req, res, next) => {
  try {
    const { role } = req.body || {};
    const ALLOWED_ROLES = ['admin','manager','worker','user'];
    if (!ALLOWED_ROLES.includes(role)) {
      return res.status(400).send('Невідома роль');
    }

    // Синхронізація: якщо призначили admin -> isAdmin: true, інакше false
    await User.findByIdAndUpdate(
      req.params.id,
      { $set: { role, isAdmin: role === 'admin' } },
      { runValidators: true }
    );

    res.redirect('back');
  } catch (e) {
    next(e);
  }
});

module.exports = router;