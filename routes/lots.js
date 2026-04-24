
const mongoose = require('mongoose'); // якщо не імпортований
const express = require('express');
const router = express.Router();
const Lot = require('../models/lot');
const User = require('../models/user');
const SiteSettings = require('../models/SiteSettings');
const { sendOutbidNotification } = require('../utils/mail/events');
// ⬆️ додай зверху, біля інших функцій:

function enrichLotsWithLeadInfo(lots, userId) {
  return lots.map(lot => {
    const highestBid = lot.bids?.[lot.bids.length - 1];
    const userLeading = highestBid && userId && highestBid.user._id.toString() === userId.toString();
    return {
      ...lot,
      userLeading,
      highestBidAmount: highestBid?.amount || lot.currentPrice
    };
  });
}

function isLotVisibleToUser(lot, user) {
  const now = new Date();

  // Адмін бачить все
  if (user?.isAdmin) return true;

  // Лот ще активний — видно всім
  if (lot.endTime > now) return true;

  // Якщо користувач — переможець
  if (lot.winner?.toString() === user?._id?.toString()) return true;

  // Видимість ще діє + юзер робив ставку або має в улюблених
  if (lot.visibilityExpires && lot.visibilityExpires > now) {
    const isFavorite = user?.favorites?.some(fav => fav.toString() === lot._id.toString());
    const isBidder = lot.bids?.some(b => b.user._id?.toString() === user?._id?.toString());
    return isFavorite || isBidder;
  }

  return false;
}

router.get('/load-more', async (req, res) => {
  const offset = parseInt(req.query.offset) || 0;
  const limit = 28;
  const now = new Date();

  try {
const category = req.query.category;

let filter = {
  endTime: { $gt: now },
  isPublished: true,
  group: { $ne: 'green' },
  startTime: { $lte: now }
};

if (category && category !== 'Wszystkie') {
  filter.category = category;
}

const allLots = await Lot.find(filter)
  .sort({ endTime: 1 })
  .lean();

    const visibleLots = allLots.filter(lot =>
      isLotVisibleToUser(lot, req.session.user)
    );

    const nextLots = visibleLots.slice(offset, offset + limit);

    const enrichedLots = enrichLotsWithLeadInfo(nextLots, req.user?._id);

    res.render('partials/lots-more', {
      lots: enrichedLots,
      user: req.user
    });

  } catch (err) {
    console.error(err);
    res.status(500).send('Error');
  }
});


// ✅ Легкий “бріф” для оновлення карток у списку
router.get('/brief', async (req, res, next) => {
  try {
    const ids = String(req.query.ids || '')
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);

    if (!ids.length) {
      res.set('Cache-Control', 'no-store');
      return res.json([]);
    }

    const lots = await Lot.find({ _id: { $in: ids } })
      .select('_id endTime currentPrice bids');

    res.set('Cache-Control', 'no-store');
    res.json(lots.map(l => ({
      id: String(l._id),
      endTime: l.endTime ? l.endTime.toISOString() : null,
      currentPrice: (typeof l.currentPrice === 'number') ? l.currentPrice : null
    })));
  } catch (err) {
    next(err);
  }
});


router.get('/filter', async (req, res) => {
  const { sort, condition, category } = req.query;

  const page = parseInt(req.query.page) || 1;
  const limit = 50;
  const skip = (page - 1) * limit;

const filter = {
  endTime: { $gt: new Date() },
  isPublished: true,
  group: { $ne: 'green' },
  startTime: { $lte: new Date() }
};

  let sortOption = { endTime: 1 };

  if (category && category !== 'Wszystkie') {
    filter.category = category;
  }

  if (condition) {
    filter.condition = condition;
  }

  switch (sort) {
    case 'newlyPosted':
      sortOption = { createdAt: -1 }; break;
    case 'highestBid':
      sortOption = { currentPrice: -1 }; break;
    case 'lowestBid':
      sortOption = { currentPrice: 1 }; break;
    case 'endTimeAsc':
      sortOption = { endTime: 1 }; break;
    case 'priceHighToLow':
      sortOption = { retailPrice: -1 }; break;
    case 'priceLowToHigh':
      sortOption = { retailPrice: 1 }; break;
  }

  try {
    const lotsRaw = await Lot.find(filter).sort(sortOption).lean();

    const totalPages = Math.ceil(lotsRaw.length / limit);
    const paginatedLots = lotsRaw.slice(skip, skip + limit);

    const lots = enrichLotsWithLeadInfo(paginatedLots, req.user?._id);

    res.render('partials/lots-list', {
      lots,
      user: req.user,
      currentPage: page,
      totalPages,
      sort,
      condition,
      category
    });
  } catch (err) {
    console.error('Błąd filtrowania:', err);
    res.status(500).send('Błąd serwera');
  }
});

router.get('/highest-bid/:id', async (req, res) => {
  const lot = await Lot.findById(req.params.id);
  if (!lot || lot.bids.length === 0) return res.json({ user: null });

  const lastBid = lot.bids[lot.bids.length - 1];
  res.json({ user: lastBid.user.name });
});

// 🔴 LIVE DATA FOR LOT (price + winner)
router.get('/live/:id', async (req, res) => {
  try {
    const lot = await Lot.findById(req.params.id);
    if (!lot) return res.status(404).json({ error: 'Lot not found' });

    const lastBid = lot.bids?.[lot.bids.length - 1];

    res.set('Cache-Control', 'no-store');
    res.json({
      currentPrice: lot.currentPrice,
      bidsCount: lot.bids.length,
      winnerName: lastBid?.user?.name || null,
      endTime: lot.endTime ? lot.endTime.toISOString() : null
    });
  } catch (e) {
    console.error('LIVE LOT ERROR', e);
    res.status(500).json({ error: 'server' });
  }
});


router.get('/:id', async (req, res) => {
  try {
    const lot = await Lot.findById(req.params.id); // без .lean()
    if (!lot) return res.status(404).send('Lot nie znaleziony.');
  
    const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress;
    const userId = req.user?._id || null;

    let alreadyViewed = false;

    if (userId) {
      alreadyViewed = lot.views?.some(view =>
        view.userId && view.userId.toString() === userId.toString()
      );
    } else {
      alreadyViewed = lot.views?.some(view =>
        view.ip && view.ip === ip
      );
    }

    if (!alreadyViewed) {
      lot.views = lot.views || [];
      lot.views.push({
        userId: userId || undefined,
        ip: !userId ? ip : undefined
      });
      await lot.save();
    }

    const viewsCount = lot.views?.length || 0;


    const fullUrl = req.protocol + '://' + req.get('host') + req.originalUrl;

    // === Ключові слова для подібних лотів
    const rawText = `${lot.title} ${lot.description || ''}`;
    const keywords = rawText
      .toLowerCase()
      .replace(/[^\w\s]/gi, '')
      .split(/\s+/)
      .filter(word =>
        word.length > 2 && !['dla', 'z', 'na', 'do', 'the', 'and', 'nie'].includes(word)
      );

    const similarLots = await Lot.find({
      _id: { $ne: lot._id },
      $or: [
        { title: { $regex: keywords.join('|'), $options: 'i' } },
        { description: { $regex: keywords.join('|'), $options: 'i' } }
      ]
    })
      .sort({ endTime: 1 })
      .limit(6)
      .lean();

    // === enrich
    const enrichedLot = enrichLotsWithLeadInfo([lot.toObject()], req.user?._id)[0];
    const settings = await SiteSettings.get();
    res.set('Cache-Control', 'no-store');
    
    res.render('lots/show-lot', {
      layout: 'layout',
      title: enrichedLot.title,
      lot: enrichedLot,
      endTime: enrichedLot.endTime,
      lotUrl: fullUrl,
      success: req.session.success || null,
      error: req.session.error || null,
      pageClass: 'show-lot-page',
      similarLots,
      viewsCount,
      settings
    });

    req.session.success = null;
    req.session.error = null;

  } catch (err) {
    console.error('❌ Lot error:', err);
    res.status(500).send('Błąd serwera.');
  }
});





router.post('/bid/:id', async (req, res) => {
  try {
    // =========================
    // 1. LOAD LOT
    // =========================
    const lot = await Lot.findById(req.params.id);
    if (!lot) return res.redirect(`/lots/${req.params.id}`);

    // =========================
    // 2. AUCTION STATUS
    // =========================
    if (lot.endTime && new Date() > lot.endTime) {
      const msg = 'Licytacja zakończona.';
      if (req.headers.accept?.includes('application/json')) {
        return res.status(400).json({ error: msg });
      }
      req.session.error = msg;
      return res.redirect(`/lots/${lot._id}`);
    }

    // =========================
    // 3. BID AMOUNT
    // =========================
    const bidAmount = Number(req.body.bidAmount);
    const minBid = Number(lot.currentPrice) + Number(lot.minBidStep);

    if (!Number.isFinite(bidAmount) || bidAmount < minBid) {
      const msg = `Minimalna stawka to ${minBid} zł`;
      if (req.headers.accept?.includes('application/json')) {
        return res.status(400).json({ error: msg });
      }
      req.session.error = msg;
      return res.redirect(`/lots/${lot._id}`);
    }

    // =========================
    // 4. USER
    // =========================
    const user = await User.findById(req.session.userId);
    if (!user) {
      const msg = 'Musisz być zalogowany, aby licytować.';
      if (req.headers.accept?.includes('application/json')) {
        return res.status(401).json({ error: msg });
      }
      req.session.error = msg;
      return res.redirect(`/lots/${lot._id}`);
    }

    if (user.isBanned || user.biddingBlocked) {
      const msg = user.isBanned
        ? 'Twoje konto jest zablokowane (ban).'
        : 'Twoje konto ma zablokowaną możliwość licytacji.';
      if (req.headers.accept?.includes('application/json')) {
        return res.status(403).json({ error: msg });
      }
      req.session.error = msg;
      return res.redirect(`/lots/${lot._id}`);
    }

    // =========================
    // 5. GLOBAL SETTINGS
    // =========================
    const settings = await SiteSettings.get();

    if (settings.requirePaymentMethodForBids && !user.paymentMethodConfirmed) {
      const msg = 'Aby licytować, dodaj metodę płatności w ustawieniach konta.';
      if (req.headers.accept?.includes('application/json')) {
        return res.status(403).json({ error: msg, code: 'NO_PAYMENT_METHOD' });
      }
      req.session.error = msg;
      return res.redirect(`/lots/${lot._id}`);
    }

    if (settings.requireSufficientBalanceForBids) {
      const balance = Number(user.balance || 0);
      const minBalance = Number(settings.minBalanceForBids || 20);
      if (balance < minBalance) {
        const msg = `Nie możesz licytować. Saldo ${balance.toFixed(
          2
        )} zł (min. ${minBalance} zł).`;
        if (req.headers.accept?.includes('application/json')) {
          return res.status(403).json({ error: msg, code: 'LOW_BALANCE' });
        }
        req.session.error = msg;
        return res.redirect(`/lots/${lot._id}`);
      }
    }

    // =========================
    // 6. SAVE PREVIOUS LEADER (CRITICAL)
    // =========================
    const previousLeaderUserId =
      lot.bids?.length > 0
        ? lot.bids[lot.bids.length - 1].user?._id?.toString()
        : null;

    // =========================
    // 7. EXTEND LOGIC
    // =========================
    let extendedBy2min = false;
    const maybeExtend = () => {
      if (!lot.endTime) return;
      const now = new Date();
      if (lot.endTime - now <= 2 * 60 * 1000) {
        lot.endTime = new Date(now.getTime() + 2 * 60 * 1000);
        extendedBy2min = true;
      }
    };

    // =========================
    // 8. AUTO BID DEFENSE
    // =========================
    if (
      lot.maxAutoBid?.user?.userId &&
      lot.maxAutoBid.user.userId.toString() !== user._id.toString() &&
      bidAmount <= lot.maxAutoBid.amount
    ) {
      // user bid
      lot.bids.push({
        amount: bidAmount,
        user: { _id: user._id, name: user.name },
        date: new Date()
      });

      const autoUser = await User.findById(lot.maxAutoBid.user.userId);
      const autoBidAmount = bidAmount + lot.minBidStep;

      lot.bids.push({
        amount: autoBidAmount,
        user: { _id: autoUser._id, name: autoUser.name },
        date: new Date()
      });

      lot.currentPrice = autoBidAmount;
      maybeExtend();
      await lot.save();

      const msg =
        'Dziękujemy za ofertę, ale inny gracz ma ustawioną automatyczną stawkę.';
      if (req.headers.accept?.includes('application/json')) {
        return res.json({
          autoBidOverridden: true,
          newPrice: lot.currentPrice,
          extendedBy2min,
          newEndTime: lot.endTime?.toISOString() || null,
          message: msg
        });
      }

      req.session.error = msg;
      return res.redirect(`/lots/${lot._id}`);
    }

    // =========================
    // 9. MANUAL BID
    // =========================

    lot.bids.push({
      amount: bidAmount,
      user: { _id: user._id, name: user.name },
      date: new Date()
    });

    lot.currentPrice = bidAmount;
    maybeExtend();

    // =========================
    // 10. ONE STEP AUTO RAISE
    // =========================
    if (
      lot.maxAutoBid?.user?.userId &&
      lot.maxAutoBid.user.userId.toString() !== user._id.toString()
    ) {
      const nextBid = lot.currentPrice + lot.minBidStep;
      if (nextBid <= lot.maxAutoBid.amount) {
        const autoUser = await User.findById(lot.maxAutoBid.user.userId);
        lot.bids.push({
          amount: nextBid,
          user: { _id: autoUser._id, name: autoUser.name },
          date: new Date()
        });
        lot.currentPrice = nextBid;
      }
    }

    // =========================
    // 11. SAVE LOT
    // =========================
    await lot.save();

// 🔔 OUTBID EMAIL (SAFE, AFTER SAVE)
if (
  previousLeaderUserId &&
  previousLeaderUserId !== user._id.toString()
) {
  try {
    const prevUser = await User.findById(previousLeaderUserId);

    if (prevUser) {
      sendOutbidNotification({
        user: prevUser,
        lot
      }).catch(err =>
        console.error('❌ OUTBID EMAIL ERROR:', err)
      );
    }
  } catch (e) {
    console.error('❌ OUTBID USER LOAD ERROR:', e);
  }
}

    // =========================
    // 12. OUTBID HOOK (SAFE)
    // =========================
    if (
      previousLeaderUserId &&
      previousLeaderUserId !== user._id.toString()
    ) {
      // TU później podłączysz email / notification
      console.log('🔔 OUTBID:', previousLeaderUserId);
    }

    // =========================
    // 13. RESPONSE
    // =========================
    if (req.headers.accept?.includes('application/json')) {
      return res.json({
        success: true,
        newPrice: lot.currentPrice,
        extendedBy2min,
        newEndTime: lot.endTime?.toISOString() || null,
        message: 'Twoja oferta została złożona pomyślnie!'
      });
    }

    req.session.success = 'Twoja oferta została zaakceptowana.';
    return res.redirect(`/lots/${lot._id}`);
  } catch (err) {
    console.error('❌ BID ERROR:', err);
    if (req.headers.accept?.includes('application/json')) {
      return res.status(500).json({ error: 'Błąd przy składaniu oferty.' });
    }
    req.session.error = 'Błąd przy składaniu oferty.';
    return res.redirect(`/lots/${req.params.id}`);
  }
}); 


// Проксі-ставка (максимальна автоставка)
router.post('/set-max/:id', async (req, res) => {
  try {
    if (!req.session.userId) {
      req.session.error = 'Musisz być zalogowany, aby ustawić auto-stawkę.';
      return res.redirect('/login');
    }

    const lot = await Lot.findById(req.params.id);
    const user = await User.findById(req.session.userId);

    if (!lot || !user) {
      req.session.error = 'Nie znaleziono licytacji lub użytkownika.';
      return res.redirect(`/lots/${req.params.id}`);
    }
    if (user.isBanned || user.biddingBlocked) {
      req.session.error = user.isBanned
        ? 'Twoje konto jest zablokowane (ban).'
        : 'Możliwość licytacji jest zablokowana.';
      return res.redirect(`/lots/${req.params.id}`);
    }
    const settings = await SiteSettings.get();

if (settings.requirePaymentMethodForBids && !user.paymentMethodConfirmed) {
  req.session.error = 'Aby ustawić auto-stawkę, dodaj metodę płatności w „Płatności”.';
  return res.redirect(`/lots/${req.params.id}`);
}
if (settings.requireSufficientBalanceForBids) {
  const bal = Number(user.balance || 0);
  if (bal < Number(settings.minBalanceForBids || 20)) {
    req.session.error = `Nie możesz licytować. Saldo ${bal.toFixed(2)} zł < ${settings.minBalanceForBids} zł. Doładuj w „Płatności”.`;
    return res.redirect(`/lots/${req.params.id}`);
  }
}
    const maxBid = Number(req.body.maxAutoBidAmount);
    const minBid = lot.currentPrice + lot.minBidStep;

    if (isNaN(maxBid) || maxBid < minBid) {
      req.session.error = `Kwota jest zbyt niska. Minimalna stawka to ${minBid} zł`;
      return res.redirect(`/lots/${req.params.id}`);
    }

    // ЗБЕРЕЖЕННЯ автоставки
    lot.maxAutoBid = {
      amount: maxBid,
      user: {
        name: user.name,
        userId: new mongoose.Types.ObjectId(user._id) // ← правильно створений ObjectId
      }
    };

    await lot.save();
    if (req.headers.accept.includes('application/json')) {
      return res.status(200).json({
        success: true,
        message: 'Maksymalna stawka została ustawiona!'
      });
    } else {
      req.session.success = 'Zapisano maksymalną stawkę.';
      return res.redirect(`/lots/${req.params.id}`);
    }
  } catch (err) {
    console.error('Błąd przy zapisie maksymalnej stawki:', err);
    req.session.error = 'Błąd przy zapisie maksymalnej stawki.';
    res.redirect(`/lots/${req.params.id}`);
  }
});



// Показати всі активні лоти
router.get('/', async (req, res) => {
  const category = req.query.category;
  const page = parseInt(req.query.page) || 1;
  const now = new Date();

let filter = {
  endTime: { $gt: now },
  isPublished: true,            // ✅ тільки опубліковані
  group: { $ne: 'green' },      // ✅ ховаємо green
  startTime: { $lte: now }      // ✅ час публікації настав
};

  if (category) {
    filter.category = category;
  }

  try {
const allLots = await Lot.find(filter).sort({ endTime: 1 }).lean();

    
const visibleLots = allLots.filter(lot => isLotVisibleToUser(lot, req.session.user));

const paginatedLots = visibleLots.slice(0, 28);
const totalPages = 1;

    const enrichedLots = enrichLotsWithLeadInfo(paginatedLots, req.user?._id);

    res.render('lots-list', {
      lots: enrichedLots,
      category,
      user: req.user,
      currentPage: page,
      totalPages
    });
  } catch (err) {
    console.error('Błąd przy ładowaniu licytacji:', err);
    res.status(500).send('Błąd serwera');
  }
});


module.exports = router;
