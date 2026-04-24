const express = require('express');
const router = express.Router();
const User = require('../models/user');
const Debt = require('../models/Debt'); // Додай зверху, якщо ще не імпортовано
const SiteSettings = require('../models/SiteSettings');
const BalanceTx    = require('../models/BalanceTransaction');


async function payDebtFromBalance(user, debtDoc) {
  const amount = Number(debtDoc.amount || 0);
  if (!Number.isFinite(amount) || amount <= 0) {
    return { ok: false, reason: 'INVALID_AMOUNT' };
  }
  if ((user.balance || 0) < amount) {
    return { ok: false, reason: 'NO_FUNDS' };
  }

  const before = Number(user.balance || 0);
  user.balance = +(before - amount).toFixed(2);
  await user.save();

  await BalanceTx.create({
    user: user._id,
    type: 'debit_debt',
    amount,
    balanceBefore: before,
    balanceAfter: user.balance,
    meta: { debtId: debtDoc._id, note: 'Manual settlement of debt from balance' }
  });

  debtDoc.isPaid = true;
  debtDoc.paidAt = new Date();
  await debtDoc.save();

  return { ok: true };
}

async function settleDebtsFromBalance(userId) {
  const user = await User.findById(userId);
  if (!user) return { paid: 0, spent: 0 };

  const debts = await Debt.find({ user: user._id, isPaid: false }).sort({ createdAt: 1 });
  let paid = 0, spent = 0;

  for (const d of debts) {
    const need = Number(d.amount || 0);
    if (need <= 0) continue;
    if ((user.balance || 0) < need) break; // часткові не робимо — або повністю, або ні

    const before = user.balance;
    user.balance = +(user.balance - need).toFixed(2);
    await user.save();

    await BalanceTx.create({
      user: user._id, type: 'debit_debt', amount: need,
      balanceBefore: before, balanceAfter: user.balance,
      meta: { debtId: d._id, note: 'Auto-settlement of debt' }
    });

    d.isPaid = true;
    d.paidAt = new Date();
    await d.save();

    paid += 1;
    spent += need;
  }

  return { paid, spent };
}

function isLoggedIn(req, res, next) {
  if (req.user || req.session?.userId) return next();
  return res.redirect('/login');
}

router.get('/', isLoggedIn, async (req, res) => {
  try {
    const [userDoc, rawSettings] = await Promise.all([
      // свіжа копія з БД
      User.findById(req.user?._id || req.session.userId),
      SiteSettings.get()
    ]);

    const user = userDoc; // збережемо твої імена

    // нормалізовані таргети для топапу
    const targets = (rawSettings?.topUpTargets && rawSettings.topUpTargets.length
      ? rawSettings.topUpTargets
      : [50, 100]
    ).map(n => Number(n)).filter(Number.isFinite);

    const debts = await Debt.find({
      user: user._id,
      isPaid: false,
      $or: [{ isConfirmedByAdmin: false }, { isConfirmedByAdmin: { $exists: false } }]
    }).populate('lotId').lean();

    const allDebts = await Debt.find({ user: user._id }).populate('lotId');
    const totalDebt = debts.reduce((sum, d) => sum + (Number(d.amount) || 0), 0);

    const balance = +(user.balance || 0).toFixed(2);
    const topupOptions = targets.map(t => ({
      target: t,
      payAmount: Math.max(0, +(t - balance).toFixed(2))
    }));
// === ІСТОРІЯ БАЛАНСУ: читаємо останні транзакції й підтягуємо борги/лоти ===
const balanceTxs = await BalanceTx.find({ user: user._id })
  .sort({ createdAt: -1 })
  .limit(200)
  .lean();

const debtIdsFromTx = balanceTxs
  .filter(t => t.type === 'debit_debt' && t.meta?.debtId)
  .map(t => t.meta.debtId);

let debtMap = new Map();
if (debtIdsFromTx.length) {
  const debtDocs = await Debt.find({ _id: { $in: debtIdsFromTx } })
    .populate('lotId')
    .lean();
  debtMap = new Map(debtDocs.map(d => [String(d._id), d]));
}

// Додаємо зручні поля для відображення
const balanceTxsView = balanceTxs.map(t => {
  const isMinus = (t.type === 'withdraw' || t.type === 'debit_debt');
  const signAmount = (isMinus ? -1 : 1) * Number(t.amount || 0);
  const d = t.meta?.debtId ? debtMap.get(String(t.meta.debtId)) : null;
  return {
    _id: String(t._id),
    type: t.type,
    createdAt: t.createdAt,
    amount: Number(t.amount || 0),
    signAmount,
    balanceBefore: Number(t.balanceBefore || 0),
    balanceAfter: Number(t.balanceAfter || 0),
    debt: d ? {
      _id: String(d._id),
      amount: Number(d.amount || 0),
      isPaid: !!d.isPaid,
      lotTitle: d.lotId?.title || 'Brak danych',
    } : null,
    note: t.meta?.note || null
  };
});

    // відрубаємо кеш
    res.set('Cache-Control', 'no-store');

    res.render('user/payments', {
      user,
      query: req.query,
      debts,
      totalDebt,
      allDebts,
      settings: { ...rawSettings, topUpTargets: targets },
      balance,
      topupOptions,
      balanceTxs: balanceTxsView
    });
  } catch (err) {
    console.error('❌ Błąd pobierania danych płatności:', err);
    res.status(500).send('Błąd serwera');
  }
});

router.post('/topup', isLoggedIn, async (req, res) => {
  try {
    const raw = await SiteSettings.get();
    const targets = (raw?.topUpTargets && raw.topUpTargets.length
      ? raw.topUpTargets
      : [50, 100]
    ).map(n => Number(n)).filter(Number.isFinite);

    const target = Number(req.body.target);
    if (!targets.includes(target)) {
      return res.status(400).send('Nieprawidłowy cel doładowania.');
    }

    const user = await User.findById(req.user?._id || req.session.userId);
    const need = Math.max(0, +(target - (user.balance || 0)).toFixed(2));
    if (need <= 0) {
      req.session.success = 'Twoje saldo już osiągnęło wybrany poziom.';
      return res.redirect('/payments');
    }

    const before = user.balance || 0;
    user.balance = +(before + need).toFixed(2);
    await user.save();

    // синхронізуємо в поточному циклі (не обовʼязково, але безпечно)
    req.user = user;

    await BalanceTx.create({
      user: user._id, type: 'topup', amount: need,
      balanceBefore: before, balanceAfter: user.balance,
      meta: { note: `Top-up to ${target} PLN (mock)` }
    });

    const settle = await settleDebtsFromBalance(user._id);

    req.session.success =
      settle.spent > 0
        ? `Doładowano ${need.toFixed(2)} zł. Automatycznie spłacono ${settle.paid} zadłużeń na kwotę ${settle.spent.toFixed(2)} zł.`
        : `Doładowano ${need.toFixed(2)} zł.`;

        const returnToRaw = req.body.returnTo || req.query.returnTo;
        let safeReturn = null;
        
        // безпечно приймаємо тільки внутрішні лінки на лоти
        if (returnToRaw && typeof returnToRaw === 'string' && returnToRaw.startsWith('/lots/')) {
          safeReturn = returnToRaw;
        }
        
        if (safeReturn) {
          // cache-bust, щоб точно бачити свіжий баланс
          const sep = safeReturn.includes('?') ? '&' : '?';
          return res.redirect(safeReturn + sep + 'ts=' + Date.now());
        }
        
        // fallback як було
        return res.redirect('/payments?topup=done');
        } catch (err) {
    console.error('❌ Topup error:', err);
    res.status(500).send('Błąd serwera');
  }
});

router.post('/withdraw', isLoggedIn, async (req, res) => {
  try {
    // 1) Автопогашення з балансу (як і раніше)
    await settleDebtsFromBalance(req.user._id);

    // 2) Перевірка: чи ще є непогашені борги
    const unpaidCount = await Debt.countDocuments({ user: req.user._id, isPaid: false });
    if (unpaidCount > 0) {
      req.session.error = 'Masz aktywne zadłużenia. Wypłata środków jest zablokowana — najpierw opłać dług.';
      return res.redirect('/payments#debts');
    }

    // 3) Виплата, якщо боргів не залишилось
    const user = await User.findById(req.user._id);
    const left = +(user.balance || 0).toFixed(2);
    if (left <= 0) {
      req.session.error = 'Brak środków do wypłaty.';
      return res.redirect('/payments');
    }

    const before = user.balance;
    user.balance = 0;
    await user.save();

    await BalanceTx.create({
      user: user._id, type: 'withdraw', amount: left,
      balanceBefore: before, balanceAfter: 0,
      meta: { note: 'Mock withdraw (manual)' }
    });

    req.session.success = `Zlecono wypłatę ${left.toFixed(2)} zł (manual/mock).`;
    res.redirect('/payments');
  } catch (err) {
    console.error('❌ Withdraw error:', err);
    res.status(500).send('Błąd serwera');
  }
});


router.post('/debts/pay', isLoggedIn, async (req, res) => {
  try {
    const userId = req.user?._id || req.session.userId;
    const { debtId, method } = req.body;

    if (!debtId || !method) {
      req.session.error = 'Brak danych płatności.';
      return res.redirect('/payments#debts');
    }

    const [user, debt] = await Promise.all([
      User.findById(userId),
      Debt.findById(debtId).populate('lotId')
    ]);

    if (!user || !debt) {
      req.session.error = 'Nie znaleziono użytkownika lub długu.';
      return res.redirect('/payments#debts');
    }
    if (String(debt.user) !== String(user._id)) {
      req.session.error = 'Ten dług nie należy do tego konta.';
      return res.redirect('/payments#debts');
    }
    if (debt.isPaid) {
      req.session.success = 'Ten dług został już opłacony.';
      return res.redirect('/payments#debts');
    }

    // Вибір методу
    if (method === 'balance') {
      const paid = await payDebtFromBalance(user, debt);
      if (!paid.ok && paid.reason === 'NO_FUNDS') {
        req.session.error = 'Za mało środków na saldzie, aby opłacić ten dług.';
        return res.redirect('/payments#debts');
      }
      if (!paid.ok) {
        req.session.error = 'Nie udało się opłacić długu z salda.';
        return res.redirect('/payments#debts');
      }

      req.session.success = `Dług „${debt.lotId?.title || debt._id}” opłacono z salda konta.`;
      return res.redirect('/payments?debtPaid=1#debts');
    }

    // Зовнішні методи — макет (Przelewy24, BLIK/Karta)
    if (method === 'p24' || method === 'blik_card') {
      // Тут у бойовому режимі ініціюєш платіж у провайдера та обробляєш callback.
      // Для макету – відразу позначаємо як оплачений без змін балансу.
      debt.isPaid = true;
      debt.paidAt = new Date();
      await debt.save();

      // В історію балансу нічого не пишемо (бо баланс не змінюється).
      req.session.success = `Dług „${debt.lotId?.title || debt._id}” został opłacony (zewnętrzna płatność).`;
      return res.redirect('/payments?debtPaid=1#debts');
    }

    req.session.error = 'Nieznana metoda płatności.';
    res.redirect('/payments#debts');
  } catch (err) {
    console.error('❌ Pay debt error:', err);
    res.status(500).send('Błąd serwera');
  }
});


// Обробка форм
router.post('/add', isLoggedIn, async (req, res) => {
  const { paymentMethod } = req.body;

  try {
    const user = await User.findById(req.user._id);
    user.paymentMethodConfirmed = true;
    user.paymentMethodType = paymentMethod;
    user.paymentDetails = {}; // тут можна зберігати токен картки
    await user.save();
    req.user = user;
    // 🟢 Перевірка боргів
    const debts = await Debt.find({ user: user._id, isPaid: false });
    const allDebts = await Debt.find({ user: user._id }).populate('lotId');
    
    if (debts.length > 0) {
      req.session.success = 'Metoda zapisana. Masz aktywne zadłużenie – zostanie doliczone do kolejnej płatności.';
    } else {
      req.session.success = 'Metoda płatności została zapisana!';
    }

    res.redirect('/payments');
  } catch (err) {
    console.error('Błąd zapisu płatności:', err);
    res.status(500).send('Błąd serwera');
  }
});


router.get('/payments/processing', (req, res) => {
  res.render('payments-processing');
});


module.exports = router;
