const express = require('express');
const router = express.Router();
const Stripe = require('stripe');
const Lot = require('../models/lot');
const Debt = require('../models/Debt');

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY, {
  apiVersion: '2026-01-28.clover',
});

router.post('/create-payment/:lotId', async (req, res) => {
  try {
    // 1️⃣ Знаходимо лот
    const lot = await Lot.findById(req.params.lotId).populate('winner');

console.log("=== DEBUG USER CHECK ===");
console.log("REQ.USER ID:", req.user?._id);
console.log("LOT.WINNER ID:", lot.winner?._id);
console.log("LOT.WINNER EMAIL:", lot.winner?.email);
console.log("========================");
    if (!lot) {
      return res.status(404).json({ error: 'Lot not found' });
    }

    // 2️⃣ Перевірка переможця
    if (!lot.winner || String(lot.winner._id) !== String(req.user._id)) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    // 3️⃣ Захист від повторної оплати
    if (lot.paymentStatus === 'paid') {
      return res.status(400).json({ error: 'Lot already paid' });
    }

    // 4️⃣ РАХУЄМО СУМУ ТІЛЬКИ ТУТ
    const price = lot.currentPrice;
const serviceFee = 2;
const delivery = lot.deliveryDetails?.price || 0;
// 🔎 Знаходимо всі НЕоплачені борги користувача
const debts = await Debt.find({
  user: lot.winner._id,
  isPaid: false,
});

// 💰 Рахуємо суму боргів
const debtAmount = debts.reduce((sum, d) => sum + d.amount, 0);
console.log("FOUND DEBTS:", debts);
console.log("DEBT SUM:", debtAmount);

// 1️⃣ база
const baseAmount = price + delivery + serviceFee;

// 2️⃣ VAT 23%
const vat = Number((baseAmount * 0.23).toFixed(2));

// 3️⃣ фінальна сума
const total = baseAmount + vat + debtAmount;

// 🔥 Зберігаємо фінальний breakdown для адмінки
lot.paymentBreakdown = {
  price,
  serviceFee,
  delivery,
  vat,
  debt: debtAmount,
  total
};

await lot.save();

    // Stripe працює в грошових одиницях * 100
    const amountInCents = Math.round(total * 100);
// 🧍 Створюємо або перевикористовуємо Stripe Customer
let customerId = lot.winner.stripeCustomerId;

if (!customerId) {
  const customer = await stripe.customers.create({
    email: lot.winner.email,
    name: lot.winner.name || undefined,
    metadata: {
      userId: req.user._id.toString(),
    },
  });

  customerId = customer.id;

  // ⚠️ якщо хочеш — збережи в БД
  lot.winner.stripeCustomerId = customerId;
  await lot.winner.save();
}

const paymentIntent = await stripe.paymentIntents.create({
  amount: amountInCents,
  currency: 'pln',

  customer: customerId, // ⬅️ КЛЮЧОВЕ

  automatic_payment_methods: {
    enabled: true, // BLIK тут
  },

  metadata: {
    lotId: lot._id.toString(),
    lotNumber: lot.lotNumber,
    userId: req.user._id.toString(),
  },

  description: `BidLis – licytacja #${lot.lotNumber}`,
});

    // 6️⃣ Зберігаємо intent ID
    lot.stripePaymentIntentId = paymentIntent.id;
    lot.paymentBreakdown = {
      price,
      serviceFee,
      delivery,
vat,
      debt: debtAmount,
      total,
    };
    await lot.save();

    // 7️⃣ Віддаємо client_secret
    return res.json({
      clientSecret: paymentIntent.client_secret,
    });

  } catch (err) {
    console.error('❌ Stripe create payment error:', err);
    return res.status(500).json({ error: 'Stripe error' });
  }
});

router.post('/create-group-payment', async (req, res) => {
  try {

const { lotIds, deliveryMethod, deliveryPrice } = req.body;

    if (!Array.isArray(lotIds) || !lotIds.length) {
      return res.status(400).json({ error: 'No lots selected' });
    }

    const lots = await Lot.find({
      _id: { $in: lotIds },
      winner: req.user._id
    }).populate('winner');

    if (!lots.length) {
      return res.status(404).json({ error: 'Lots not found' });
    }

    const user = lots[0].winner;

    // 1️⃣ ціна всіх лотів
    const price = lots.reduce((sum, l) => sum + l.currentPrice, 0);

    const serviceFee = 2;

let delivery = 0;

if (deliveryMethod === 'pickup') {
  delivery = 0;
} else {
  delivery = Number(deliveryPrice) || 0;
}

console.log("🚚 DELIVERY DEBUG GROUP:");

lots.forEach(l => {
  console.log({
    lotId: l._id.toString(),
    deliveryMethod: l.deliveryMethod,
    deliveryPrice: l.deliveryDetails?.price
  });
});

    // 2️⃣ борги
    const debts = await Debt.find({
      user: user._id,
      isPaid: false
    });

    const debtAmount = debts.reduce((sum, d) => sum + d.amount, 0);

    console.log("GROUP FOUND DEBTS:", debts);
    console.log("GROUP DEBT SUM:", debtAmount);

    // 3️⃣ база
    const baseAmount = price + delivery + serviceFee;

    // 4️⃣ VAT
    const vat = Number((baseAmount * 0.23).toFixed(2));

    // 5️⃣ фінал
    const total = baseAmount + vat + debtAmount;

    const amountInCents = Math.round(total * 100);

    // 🧍 Stripe customer
    let customerId = user.stripeCustomerId;

    if (!customerId) {

      const customer = await stripe.customers.create({
        email: user.email,
        name: user.name || undefined,
        metadata: {
          userId: user._id.toString(),
        },
      });

      customerId = customer.id;

      user.stripeCustomerId = customerId;
      await user.save();
    }

// 💳 Stripe PaymentIntent
const paymentIntent = await stripe.paymentIntents.create({
  amount: amountInCents,
  currency: 'pln',
  customer: customerId,
  automatic_payment_methods: {
    enabled: true,
  },
  metadata: {
    type: "group_payment",
    lotIds: JSON.stringify(lotIds),
    userId: user._id.toString(),
  },
  description: `BidLis – group payment (${lots.length} lots)`
});

// 🔥 ДОДАТИ ЦЕ
for (const lot of lots) {
  lot.stripePaymentIntentId = paymentIntent.id;
  await lot.save();
}

return res.json({
  clientSecret: paymentIntent.client_secret
});

  } catch (err) {
    console.error("❌ GROUP STRIPE ERROR:", err);
    res.status(500).json({ error: "Stripe error" });
  }
});

module.exports = router;
