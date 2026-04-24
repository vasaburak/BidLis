// controllers/analyticsController.js
const mongoose = require('mongoose');

const User    = require('../models/user');
const Lot     = require('../models/lot');
const Invoice = require('../models/invoice');
const Debt    = require('../models/Debt');
const Review  = require('../models/Review');

// ВАЖЛИВО: правильний кейс для Visit (файл models/Visit.js)
let Visit = null; try { Visit = require('../models/Visit'); } catch (_) {}

const DAY = 24 * 60 * 60 * 1000;
const now = () => new Date();
const toStartOfDay = d => new Date(new Date(d || Date.now()).toDateString());
const addDays = (date, days) => new Date(date.getTime() + days * DAY);
const first = (arr, def = null) => (Array.isArray(arr) && arr.length ? arr[0] : def);
const num = v => (typeof v === 'number' ? v : 0);



// ── конфіг: все через .env, нічого не забетоновано
function getFinanceCfg() {
  return {
    PLATFORM_COMMISSION_RATE:  parseFloat(process.env.PLATFORM_COMMISSION_RATE || '0.15'), // 15%
    SERVICE_FEE_PER_INVOICE:   parseFloat(process.env.SERVICE_FEE_PER_INVOICE || '2'),     // PLN
    INCOME_TAX_RATE:           parseFloat(process.env.INCOME_TAX_RATE || '0.12'),          // напр. 12% PIT (налаштувати)
    VAT_SCHEME:                (process.env.VAT_SCHEME || 'NONE').toUpperCase(),           // NONE | PL_MARGIN | STANDARD
    VAT_RATE:                  parseFloat(process.env.VAT_RATE || '0.23'),                 // 23% (PL)
  };
}

// ── період (?preset=today|7d|30d|6m|1y|all або ?from=YYYY-MM-DD&to=YYYY-MM-DD)
function parsePeriod({ from, to, preset, cat }) {
    const end = to ? new Date(to) : now();
    const endDay = addDays(toStartOfDay(end), 1); // exclusive
    let start;
    switch ((preset || '').toLowerCase()) {
      case 'today': start = toStartOfDay(end); break;
      case '7d':    start = addDays(endDay, -7); break;
      case '30d':   start = addDays(endDay, -30); break;
      case '6m':    start = addDays(endDay, -182); break;
      case '1y':    start = addDays(endDay, -365); break;
      case '2y':    start = addDays(endDay, -365*2); break;
      case '3y':    start = addDays(endDay, -365*3); break;
      case '5y':    start = addDays(endDay, -365*5); break;
      case '10y':   start = addDays(endDay, -365*10); break;
      case 'all':   start = null; break;
      default:      start = from ? new Date(from) : addDays(endDay, -30);
    }
    const catMode = (cat || 'gmv').toLowerCase(); // gmv | net
    // Гранулярність: день до ~400 днів, інакше — місяць
    const granularity = (!start || (endDay - start) > 400*DAY) ? 'month' : 'day';
    const fmt = granularity === 'month' ? '%Y-%m' : '%Y-%m-%d';
    return { start, end: endDay, label: (preset || (from ? 'custom' : '30d')), catMode, granularity, fmt };
  }

// ── допоміжне: урахування різних форм збереження айді юзера у ставках
function bidUserIdExpr() {
  return {
    $setUnion: [
      { $map: { input: { $ifNull: ['$bids', []] }, as: 'b', in: '$$b.user._id' } },
      { $map: { input: { $ifNull: ['$bids', []] }, as: 'b', in: '$$b.userId' } },
      { $map: { input: { $ifNull: ['$bids', []] }, as: 'b', in: '$$b.user' } }
    ]
  };
}

// ── активний лот
function activeLotFilter(nowDate) {
  return {
    endTime: { $gt: nowDate },
    $and: [
      { $or: [
        { isPublished: true },
        { 'sectionDates.published': { $type: 'date' } }
      ]},
      { $or: [
        { startTime: { $lte: nowDate } },
        { startTime: null },
        { startTime: { $exists: false } }
      ]}
    ]
  };
}

// ── опубліковано
function publishedFilterPeriod(start, end) {
  if (!start) return {
    $or: [
      { 'sectionDates.published': { $ne: null } },
      { isPublished: true }
    ]
  };
  return {
    $or: [
      { 'sectionDates.published': { $gte: start, $lt: end } },
      { $and: [
          { $or: [{ 'sectionDates.published': null }, { 'sectionDates.published': { $exists: false } }] },
          { createdAt: { $gte: start, $lt: end } },
          { isPublished: true }
      ] }
    ]
  };
}

// ── тулза: сума COGS для інвойсів періоду (шукаємо cost/cogs у лотах)
async function sumCOGSForInvoices(matchCreatedAt) {
  const lotsAgg = await Invoice.aggregate([
    { $match: matchCreatedAt },
    { $project: {
        lotIds: {
          $setUnion: [
            { $cond: [{ $ifNull: ['$lot', false] }, ['$$ROOT.lot'], []] },
            { $ifNull: ['$lots', []] }
          ]
        }
    }},
    { $unwind: '$lotIds' },
    { $lookup: { from: 'lots', localField: 'lotIds', foreignField: '_id', as: 'lot' } },
    { $unwind: '$lot' },
    { $group: {
        _id: null,
        cogs: { $sum: { $ifNull: ['$lot.cost', { $ifNull: ['$lot.cogs', 0] }] } }
    }}
  ]);
  return num(first(lotsAgg, { cogs: 0 }).cogs);
}

// ── таймсерії (універсально: invoices/users/debts/visits)
async function seriesGroup(coll, match, dateFmt, sumExpr) {
  const dateStr = { $dateToString: { format: dateFmt, date: '$createdAt' } };
  const grp = [
    { $match: match },
    { $group: { _id: dateStr, count: { $sum: 1 }, value: sumExpr ? sumExpr : { $sum: 1 } } },
    { $sort: { _id: 1 } }
  ];
return coll.aggregate(grp).allowDiskUse(true);
}

// ── нетто-розрахунки
function calcFinanceTotals({ revenue, deliveryRevenue, invCount, cogs }, cfg) {
  const commission = num(revenue) * cfg.PLATFORM_COMMISSION_RATE;
  const serviceFees = num(invCount) * cfg.SERVICE_FEE_PER_INVOICE;
  const productRevenue = Math.max(0, num(revenue) - num(deliveryRevenue));

  let vatOnMargin = 0;
  if (cfg.VAT_SCHEME === 'PL_MARGIN') {
    const margin = Math.max(0, productRevenue - num(cogs));
    // Якщо ціна з ПДВ → частка ПДВ у маржі: rate/(1+rate)
    vatOnMargin = margin * (cfg.VAT_RATE / (1 + cfg.VAT_RATE));
  }
  // STANDARD схему тут не рахуємо, бо треба деталі по ставках/базі; додайте за потреби.

  const taxableProfit = Math.max(0, productRevenue - commission - serviceFees - num(cogs) - vatOnMargin);
  const incomeTax = taxableProfit * cfg.INCOME_TAX_RATE;

  const netIncome = productRevenue - commission - serviceFees - vatOnMargin - incomeTax - num(cogs);

  return {
    commission, serviceFees, vatOnMargin, incomeTax,
    productRevenue, netIncome
  };
}

// ─────────────────────────────────────────────────────────────
async function computeAllStats(opts = {}) {
 console.time('analytics_total');
 const { start, end, label, catMode, granularity, fmt } = parsePeriod(opts);
  const createdAtFilter = start ? { createdAt: { $gte: start, $lt: end } } : {};
  const cfg = getFinanceCfg();
  const nowDate = now();

  // ── USERS
  const [totalUsers, verifiedUsers, newInPeriod] = await Promise.all([
    User.countDocuments({}),
    User.countDocuments({ verified: true }),
    User.countDocuments(createdAtFilter)
  ]);

 const neverBiddedAgg = await User.aggregate([
    { $project: { _id: 1 } },
    { $lookup: {
        from: 'lots',
        let: { uid: '$_id' },
        pipeline: [
          { $addFields: { bidUserIds: bidUserIdExpr() } },
          { $match: { $expr: { $in: ['$$uid', { $ifNull: ['$bidUserIds', []] }] } } },
          { $limit: 1 }
        ],
        as: 'lotsWithBids'
    }},
    { $match: { lotsWithBids: { $size: 0 } } },
    { $count: 'cnt' }
  ]);

  const neverBiddedCount = first(neverBiddedAgg, { cnt: 0 }).cnt;
  const neverBiddedPct   = totalUsers ? Math.round((neverBiddedCount / totalUsers) * 100) : 0;

  const biddersPeriodAgg = await Lot.aggregate([
    { $unwind: { path: '$bids', preserveNullAndEmptyArrays: false } },
    ...(start ? [{ $match: { 'bids.createdAt': { $gte: start, $lt: end } } }] : []),
    { $group: { _id: { $ifNull: ['$bids.user._id', { $ifNull: ['$bids.userId', '$bids.user'] }] } } },
    { $match: { _id: { $ne: null } } }
  ]);
  const biddersInPeriod = biddersPeriodAgg.length;
  const biddersInPeriodPct = totalUsers ? Math.round((biddersInPeriod / totalUsers) * 100) : 0;

  const [usersWithUnpaidDebtIds, usersEverHadDebtPaidIds] = await Promise.all([
    Debt.distinct('user', { isPaid: false }),
    Debt.distinct('user', { isPaid: true })
  ]);
  const usersWithUnpaidDebt = usersWithUnpaidDebtIds.length;
  const usersWithUnpaidDebtPct = totalUsers ? Math.round((usersWithUnpaidDebt / totalUsers) * 100) : 0;
  const usersEverHadDebtPaid = usersEverHadDebtPaidIds.length;
  const usersEverHadDebtPaidPct = totalUsers ? Math.round((usersEverHadDebtPaid / totalUsers) * 100) : 0;

  async function activeBiddersSince(days) {
    const since = addDays(toStartOfDay(end || now()), -days);
    const agg = await Lot.aggregate([
      { $unwind: '$bids' },
      { $match: { 'bids.createdAt': { $gte: since, $lt: (end || now()) } } },
      { $group: { _id: { $ifNull: ['$bids.user._id', { $ifNull: ['$bids.userId', '$bids.user'] }] } } },
      { $match: { _id: { $ne: null } } }
    ]);
console.timeEnd('analytics_total');
    return agg.length;
  }
  const [active1d, active7d] = await Promise.all([activeBiddersSince(1), activeBiddersSince(7)]);

  // ── LOTS
  const activeNow = await Lot.countDocuments(activeLotFilter(nowDate));

  const activeLeadingBidsAgg = await Lot.aggregate([
    { $match: activeLotFilter(nowDate) },
    { $project: { bids: { $ifNull: ['$bids', []] } } },
    { $match: { 'bids.0': { $exists: true } } },
    { $count: 'cnt' }
  ]);
  const activeLeadingBids = first(activeLeadingBidsAgg, { cnt: 0 }).cnt;

  const publishedTotalAllTime = await Lot.countDocuments(publishedFilterPeriod(null, null));
  const publishedInPeriod     = await Lot.countDocuments(publishedFilterPeriod(start, end));

  const endedZeroBidsAgg = await Lot.aggregate([
    { $match: { endTime: { $ne: null, $lt: nowDate } } },
    { $addFields: { bidsCount: { $size: { $ifNull: ['$bids', []] } } } },
    { $match: { bidsCount: 0 } },
    { $count: 'cnt' }
  ]);
  const endedZeroBids = first(endedZeroBidsAgg, { cnt: 0 }).cnt;

  const endedWithBidsAgg = await Lot.aggregate([
    { $match: { endTime: { $ne: null, $lt: nowDate } } },
    { $addFields: { bidsCount: { $size: { $ifNull: ['$bids', []] } } } },
    { $match: { bidsCount: { $gt: 0 } } },
    { $count: 'cnt' }
  ]);
  const endedWithBids = first(endedWithBidsAgg, { cnt: 0 }).cnt;

  const soldAllTime = await Lot.countDocuments({ winner: { $ne: null } });

  // ── INVOICES агрегати
  const invAgg = await Invoice.aggregate([
    { $match: createdAtFilter },
    {
      $group: {
        _id: null,
        count: { $sum: 1 },
        revenue: { $sum: { $ifNull: ['$totals.totalAmount', 0] } },
        avgAOV: { $avg: { $ifNull: ['$totals.totalAmount', 0] } },
        deliveryRevenue: { $sum: { $ifNull: ['$totals.deliveryFee', 0] } },
        avgDelivery: { $avg: { $ifNull: ['$totals.deliveryFee', 0] } }
      }
    }
  ]);
  const inv = first(invAgg, { count: 0, revenue: 0, avgAOV: 0, deliveryRevenue: 0, avgDelivery: 0 });

  const totalCOGS = await sumCOGSForInvoices(createdAtFilter);
  const finTotals = calcFinanceTotals({
    revenue: inv.revenue,
    deliveryRevenue: inv.deliveryRevenue,
    invCount: inv.count,
    cogs: totalCOGS
  }, cfg);

  // ── DEBTS
  const [debtsPaidAgg, debtsUnpaidAgg] = await Promise.all([
    Debt.aggregate([
      { $match: { isPaid: true, ...(start ? { createdAt: { $gte: start, $lt: end } } : {}) } },
      { $group: { _id: null, count: { $sum: 1 }, amount: { $sum: { $ifNull: ['$amount', 0] } } } }
    ]),
    Debt.aggregate([
      { $match: { isPaid: false } },
      { $group: { _id: null, count: { $sum: 1 }, amount: { $sum: { $ifNull: ['$amount', 0] } } } }
    ])
  ]);
  const debtsPaid   = first(debtsPaidAgg,   { count: 0, amount: 0 });
  const debtsUnpaid = first(debtsUnpaidAgg, { count: 0, amount: 0 });
  const receivablesTotal = num(debtsUnpaid.amount);

  // ── Виграні / без інвойсу / викуп %
  const redemptionByUser = await Lot.aggregate([
    { $match: { winner: { $ne: null } } },
    { $lookup: {
        from: 'invoices',
        let: { lid: '$_id' },
        pipeline: [
          { $match: {
              $expr: { $or: [
                { $eq: ['$lot', '$$lid'] },
                { $in: ['$$lid', { $ifNull: ['$lots', []] }] }
              ] }
          } }
        ],
        as: 'inv'
    } },
    { $group: {
        _id: '$winner',
        won: { $sum: 1 },
        invoiced: { $sum: { $cond: [{ $gt: [{ $size: '$inv' }, 0] }, 1, 0] } }
    } },
    { $project: {
        user: '$_id',
        won: 1,
        invoiced: 1,
        notInvoiced: { $subtract: ['$won', '$invoiced'] },
        redemptionPct: {
          $cond: [{ $gt: ['$won', 0] }, { $round: [{ $multiply: [{ $divide: ['$invoiced', '$won'] }, 100] }, 0] }, 0]
        }
    } },
    { $sort: { won: -1 } },
    { $limit: 50 }
]).allowDiskUse(true);

  // Агрейгати для «прострочених»
  const invoicedLotsAgg = await Invoice.aggregate([
    { $project: {
        lotIds: {
          $setUnion: [
            { $cond: [{ $ifNull: ['$lot', false] }, ['$$ROOT.lot'], []] },
            { $ifNull: ['$lots', []] }
          ]
        }
      }
    },
    { $unwind: '$lotIds' },
    { $group: { _id: null, ids: { $addToSet: '$lotIds' } } }
  ]);
  const invoicedLotIds = new Set((first(invoicedLotsAgg, { ids: [] }).ids).map(String));
  const wonLots = await Lot.find({ winner: { $ne: null } }, { _id: 1, endTime: 1 }).lean();
  const wonNoInvoice = wonLots.filter(l => !invoicedLotIds.has(String(l._id)));
  const wonNotInvoiced = wonNoInvoice.length;
  const wonNotInvoicedOver7d = wonNoInvoice.filter(l => l.endTime && l.endTime < addDays(now(), -7)).length;
  const redemptionRatePct = wonLots.length ? Math.round(((wonLots.length - wonNotInvoiced) / wonLots.length) * 100) : 0;

  // Середній час до оплати (год)
  const avgPayTimeAgg = await Invoice.aggregate([
    { $match: createdAtFilter },
    { $project: {
        createdAt: 1,
        lotIds: {
          $setUnion: [
            { $cond: [{ $ifNull: ['$lot', false] }, ['$$ROOT.lot'], []] },
            { $ifNull: ['$lots', []] }
          ]
        }
      }
    },
    { $unwind: '$lotIds' },
    { $lookup: { from: 'lots', localField: 'lotIds', foreignField: '_id', as: 'lot' } },
    { $unwind: '$lot' },
    { $project: { diffMs: { $subtract: ['$createdAt', '$lot.endTime'] } } },
    { $match: { diffMs: { $gt: -31536000000 } } },
    { $group: { _id: null, avgHours: { $avg: { $divide: ['$diffMs', 3600000] } } } }
  ]);
  const avgPayHours = Math.max(0, Math.round((first(avgPayTimeAgg, { avgHours: 0 }).avgHours) || 0));

  // ── КАТЕГОРІЇ (GMV / NET)
  const categoriesGMV = await Lot.aggregate([
    { $addFields: {
        cat: { $ifNull: ['$category', '$section'] },
        bidsCount: { $size: { $ifNull: ['$bids', []] } },
        gmv: { $cond: [{ $ne: ['$winner', null] }, { $ifNull: ['$currentPrice', 0] }, 0] }
    }},
    { $group: {
        _id: '$cat',
        lots: { $sum: 1 },
        sold: { $sum: { $cond: [{ $ne: ['$winner', null] }, 1, 0] } },
        bids: { $sum: '$bidsCount' },
        gmv:  { $sum: '$gmv' }
    }},
    { $project: { _id: 0, category: { $ifNull: ['$_id', '(без категорії)'] }, lots:1, sold:1, bids:1, gmv:1 } },
    { $sort: { gmv: -1, sold: -1 } },
    { $limit: 50 }

]).allowDiskUse(true);


  const categoriesNET = await Lot.aggregate([
    { $addFields: { cat: { $ifNull: ['$category', '$section'] } } },
    { $lookup: {
        from: 'invoices',
        let: { lid: '$_id' },
        pipeline: [
          { $match: {
              ...(start ? { createdAt: { $gte: start, $lt: end } } : {}),
              $expr: { $or: [
                { $eq: ['$lot', '$$lid'] },
                { $in: ['$$lid', { $ifNull: ['$lots', []] }] }
              ] }
          } }
        ],
        as: 'inv'
    } },
    { $addFields: {
        invAmount: {
          $sum: { $map: { input: '$inv', as: 'i', in: { $ifNull: ['$$i.totals.totalAmount', 0] } } }
        },
        invDelivery: {
          $sum: { $map: { input: '$inv', as: 'i', in: { $ifNull: ['$$i.totals.deliveryFee', 0] } } }
        },
        invoiced: { $cond: [{ $gt: [{ $size: '$inv' }, 0] }, 1, 0] }
    } },
    { $group: {
        _id: '$cat',
        invoicedLots: { $sum: '$invoiced' },
        invoiceRevenue: { $sum: '$invAmount' },
        deliveryRevenue: { $sum: '$invDelivery' }
    }},
    { $project: {
        _id: 0,
        category: { $ifNull: ['$_id', '(без категорії)'] },
        invoicedLots: 1,
        invoiceRevenue: 1,
        deliveryRevenue: 1,
        netRevenue: { $subtract: ['$invoiceRevenue', '$deliveryRevenue'] }
    }},
    { $sort: { invoiceRevenue: -1 } },
    { $limit: 50 }
]).allowDiskUse(true);

  // ── REVIEWS
  const reviewAgg = await Review.aggregate([
    { $group: { _id: '$status', count: { $sum: 1 }, avgRating: { $avg: { $ifNull: ['$rating', 0] } } } }
  ]);
  const reviews = {
    total: reviewAgg.reduce((s, r) => s + r.count, 0),
    approved: first(reviewAgg.filter(r => r._id === 'approved'), { count: 0, avgRating: 0 }),
    pending:  first(reviewAgg.filter(r => r._id === 'pending'),  { count: 0, avgRating: 0 }),
    rejected: first(reviewAgg.filter(r => r._id === 'rejected'), { count: 0, avgRating: 0 })
  };

  // ── VISITORS
  let visitors = { supported: false };
  if (Visit) {
    visitors.supported = true;

    const sessKey = {
      $ifNull: [
        '$sessionId',
        { $concat: [
          { $ifNull: ['$ip', ''] }, '|',
          { $ifNull: ['$ua', ''] }, '|',
          { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } }
        ] }
      ]
    };

const sessionsAgg = await Visit.aggregate([
  { $match: createdAtFilter },

  { $limit: 5000 }, // 👈 ДОДАЙ ЦЕЙ РЯДОК

  { $project: { sessKey, path: 1, createdAt: 1, ip:1, userId:1 } },
  { $sort: { sessKey: 1, createdAt: 1 } },
  { $group: {
      _id: '$sessKey',
      firstPath: { $first: '$path' },
      firstAt:   { $first: '$createdAt' },
      ip:        { $first: '$ip' },
      userId:    { $first: '$userId' },
      count:     { $sum: 1 }
  } }
]).allowDiskUse(true);


    const MAIN_PATHS = ['/', '/home', '/index', '/show'];
    let totalSessions = sessionsAgg.length;
    let homeEntrances = 0, homeBounces = 0;

    const allVisits = await Visit.find(createdAtFilter, { sessionId:1, path:1, createdAt:1, ip:1, ua:1 }).sort({ createdAt:1 }).lean();
    const keyOf = (v) => v.sessionId || `${v.ip}|${v.ua}|${new Date(v.createdAt).toISOString().slice(0,10)}`;
    const firstSeen = new Map(), secondSeen = new Map();
    for (const v of allVisits) {
      const k = keyOf(v);
      if (!firstSeen.has(k)) { firstSeen.set(k, v); continue; }
      if (!secondSeen.has(k)) { secondSeen.set(k, v); }
    }
    let dwellSumSec = 0, dwellCount = 0;

    sessionsAgg.forEach(s => {
      const isHome = MAIN_PATHS.includes((s.firstPath || '').toLowerCase());
      if (isHome) {
        homeEntrances++;
        if (s.count === 1) homeBounces++;
        const k = s._id;
        const firstV = firstSeen.get(k);
        const secondV = secondSeen.get(k);
        if (firstV && secondV) {
          const sec = Math.max(0, Math.min(600, (secondV.createdAt - firstV.createdAt) / 1000));
          dwellSumSec += sec; dwellCount++;
        }
      }
    });

    const uniqueRegistered = await Visit.distinct('userId', { ...createdAtFilter, userId: { $ne: null } });
    const uniqueGuests = await Visit.distinct('ip', { ...createdAtFilter, userId: null });
    const pageviews = await Visit.countDocuments(createdAtFilter);
    const avgPagesPerSession = totalSessions ? Number((pageviews / totalSessions).toFixed(2)) : 0;
    const avgHomeDwellSec = dwellCount ? Math.round(dwellSumSec / dwellCount) : 0;
    const depthBeyondHomePct = homeEntrances ? Math.round(((homeEntrances - homeBounces) / homeEntrances) * 100) : 0;
    const registrationConversionPct = totalSessions ? Math.round((newInPeriod / totalSessions) * 100) : 0;

    visitors.period = {
      totalSessions,
      uniqueRegisteredUsers: uniqueRegistered.length,
      uniqueGuests: uniqueGuests.length,
      avgPagesPerSession,
      homeEntrances,
      homeBounces,
      avgHomeDwellSec,
      depthBeyondHomePct,
      registrationConversionPct
    };
  }
  // ── таймсерії
  const invSeries = await seriesGroup(Invoice, createdAtFilter, fmt,
    { $sum: { $ifNull: ['$totals.totalAmount', 0] } });
  const invDeliverySeries = await seriesGroup(Invoice, createdAtFilter, fmt,
    { $sum: { $ifNull: ['$totals.deliveryFee', 0] } });

  const usersSeries = await seriesGroup(User, createdAtFilter, fmt);
  const debtsPaidSeries = await seriesGroup(
    Debt,
    { isPaid: true, ...(start ? { createdAt: { $gte: start, $lt: end } } : {}) },
    fmt,
    { $sum: { $ifNull: ['$amount', 0] } }
  );
  const debtsUnpaidSeries = await seriesGroup(
    Debt,
    { isPaid: false },
    fmt,
    { $sum: { $ifNull: ['$amount', 0] } }
  );

  let visitsSeries = [];
  if (Visit) visitsSeries = await seriesGroup(Visit, createdAtFilter, fmt);

  // Єдиний впорядкований набір лейблів з усіх серій
  const labelSet = new Set([
    ...invSeries.map(s => s._id),
    ...invDeliverySeries.map(s => s._id),
    ...usersSeries.map(s => s._id),
    ...debtsPaidSeries.map(s => s._id),
    ...debtsUnpaidSeries.map(s => s._id),
    ...visitsSeries.map(s => s._id)
  ]);
  const labels = Array.from(labelSet).sort(); // YYYY-MM / YYYY-MM-DD сортуються лексикографічно ок

  // Для нетто серії — пошарове обчислення на кожну мітку часу
  const totalCOGSForPeriod = totalCOGS;
  const totalInvCount = num(inv.count) || 1;
  const avgCOGSperInvoice = totalCOGSForPeriod / totalInvCount;

  function pick(arr, lbl) { return first(arr.filter(s => s._id === lbl), null); }

  const revenueSeries = labels.map(lbl => {
    const rRow = pick(invSeries, lbl);
    const dRow = pick(invDeliverySeries, lbl);
    const r = rRow ? num(rRow.value) : 0;
    const d = dRow ? num(dRow.value) : 0;
    const cnt = rRow ? num(rRow.count) : 0;
    const localCOGS = avgCOGSperInvoice * cnt;
    const fin = calcFinanceTotals({ revenue: r, deliveryRevenue: d, invCount: cnt, cogs: localCOGS }, cfg);
    return { lbl, gross: r, net: fin.netIncome };
  });

  return {
    generatedAt: now(),
    period: { start, end, label, catMode, granularity },

    participants: {
      total: totalUsers,
      verified: verifiedUsers,
      newInPeriod,
      neverBidded: { count: neverBiddedCount, pct: neverBiddedPct },
      biddersInPeriod: { count: biddersInPeriod, pct: biddersInPeriodPct },
      activeBidders: { d1: active1d, d7: active7d },
      debtsUsers: {
        unpaid: { count: usersWithUnpaidDebt, pct: usersWithUnpaidDebtPct },
        everPaid: { count: usersEverHadDebtPaid, pct: usersEverHadDebtPaidPct }
      }
    },

    lots: {
      activeNow,
      activeBidsLeading: activeLeadingBids,
      publishedTotalAllTime,
      publishedInPeriod,
      endedZeroBids,
      endedWithBids,
      soldAllTime
    },

    invoices: {
      count: num(inv.count),
      revenue: num(inv.revenue),
      avgOrderValue: num(inv.avgAOV),
      deliveryRevenue: num(inv.deliveryRevenue),
      avgDeliveryFee: num(inv.avgDelivery)
    },

    finance: {
      cfg,
      cogs: totalCOGS,
      commission: finTotals.commission,
      serviceFees: finTotals.serviceFees,
      vatOnMargin: finTotals.vatOnMargin,
      incomeTax: finTotals.incomeTax,
      productRevenue: finTotals.productRevenue,
      netIncome: finTotals.netIncome
    },

    debts: {
      paid: debtsPaid,
      unpaid: debtsUnpaid
    },
    receivablesTotal,

    overdue: { wonNotInvoiced, wonNotInvoicedOver7d },
    conversion: { redemptionRatePct, avgPayHours },

    categoriesGMV,
    categoriesNET,

    reviews,
    visitors,

    redemptionByUser,

    series: {
      labels,
      revenue: revenueSeries.map(x => x.gross),
      netIncome: revenueSeries.map(x => x.net),
      users: usersSeries,
      debtsPaid: debtsPaidSeries,
      debtsUnpaid: debtsUnpaidSeries,
      visits: visitsSeries
    }
  };
}

async function getAnalyticsDashboard(req, res, next) {
  try {
    const data = await computeAllStats(req.query || {});
    res.set('Cache-Control', 'no-store');
    res.render('admin-analytics', { stats: data, q: req.query || {} });
  } catch (err) {
    next(err);
  }
}

module.exports = { getAnalyticsDashboard, computeAllStats };
