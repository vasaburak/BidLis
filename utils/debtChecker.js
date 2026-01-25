const mongoose = require('mongoose');
const Lot = require('../models/lot');
const User = require('../models/user');
const Debt = require('../models/Debt');
const Invoice = require('../models/invoice'); // важливо: існує lot та lots

async function checkUnpaidLotsAndApplyDebt() {
  try {
    const now = new Date();
    const threshold = new Date(now.getTime() - 5 * 24 * 60 * 60 * 1000);

    // Кандидати: лот завершився 5+ днів тому, є переможець, штраф ще не нараховано
    const candidates = await Lot.find({
      winner: { $ne: null },
      endTime: { $lte: threshold },
      penaltyApplied: { $ne: true },
    });

    if (!candidates.length) {
      console.log('💤 Немає кандидатів для нарахування боргу.');
      return;
    }

    const lotIds = candidates.map(l => l._id);

    // Оплачені інвойси, що посилаються на лоти через invoice.lot або invoice.lots
    const paidLotIds = new Set(
      (await Invoice.find(
        {
          status: 'paid',
          $or: [{ lot: { $in: lotIds } }, { lots: { $in: lotIds } }]
        },
        { lot: 1, lots: 1 }
      ).lean()).flatMap(inv => {
        const arr = [];
        if (inv.lot) arr.push(String(inv.lot));
        if (Array.isArray(inv.lots)) inv.lots.forEach(x => arr.push(String(x)));
        return arr;
      })
    );

    for (const lot of candidates) {
      // Legacy “оплачено” — для старих записів
      const legacyPaid =
        lot.isPaid === true ||
        lot.paid === true ||
        lot.paymentStatus === 'paid';

      const hasPaidInvoice = paidLotIds.has(String(lot._id));
      if (legacyPaid || hasPaidInvoice) {
        continue; // цей лот оплачений — борг не нараховуємо
      }

      // Чи є вже активний борг?
      const existingDebt = await Debt.findOne({
        lotId: lot._id,
        user: lot.winner,
        isPaid: false
      });
      if (existingDebt) {
        console.log(`⚠️ Борг уже існує для лота ${lot._id}`);
        continue;
      }

      const penalty = +(Number(lot.currentPrice || 0) * 0.3).toFixed(2);

      // Створюємо борг
      await Debt.create({
        lotId: lot._id,
        user: lot.winner,
        amount: penalty,
        isPaid: false,
        type: 'penalty',
        description: '30% штраф за неоплату лота',
        createdAt: now
      });

      // Додаємо в user.debts без падінь
      const user = await User.findById(lot.winner);
      if (user) {
        if (!Array.isArray(user.debts)) user.debts = [];
        if (!user.debts.some(d => String(d.lotId) === String(lot._id))) {
          user.debts.push({ lotId: lot._id });
          await user.save();
        }
      } else {
        console.warn(`⚠️ Winner user не знайдений для лота ${lot._id}`);
      }

      // Позначки на лоті
      lot.penaltyApplied = true;
      lot.debtsHistory = Array.isArray(lot.debtsHistory) ? lot.debtsHistory : [];
      lot.debtsHistory.push({
        amount: penalty,
        date: now,
        isDebtPaid: false
      });
      await lot.save();

      console.log(`💸 Нараховано борг ${penalty} zł для лота ${lot._id}`);
    }

    console.log('✅ Перевірка боргів завершена');
  } catch (err) {
    console.error('❌ Помилка при нарахуванні боргів:', err);
  }
}

// Сумісний експорт (і як default, і як іменований)
module.exports = checkUnpaidLotsAndApplyDebt;
module.exports.checkUnpaidLotsAndApplyDebt = checkUnpaidLotsAndApplyDebt;