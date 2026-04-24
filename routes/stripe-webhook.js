const express = require('express');
const router = express.Router();
const Stripe = require('stripe');
const Lot = require('../models/lot');

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY); const {
  sendPaymentSuccessNotification
} = require('../utils/mail/events');


console.log('🔥 stripe-webhook.js FILE LOADED');

// ❗ ВАЖЛИВО: raw body
router.post(
  '/',
  express.raw({ type: 'application/json' }),
  async (req, res) => {
console.log('🔥 STRIPE WEBHOOK HIT');
    let event;

    try {
      const sig = req.headers['stripe-signature'];
      event = stripe.webhooks.constructEvent(
        req.body,
        sig,
        process.env.STRIPE_WEBHOOK_SECRET
      );
    } catch (err) {
      console.error('❌ Webhook signature error:', err.message);
      return res.status(400).send(`Webhook Error`);
    }

    // ✅ ОПЛАТА УСПІШНА

if (event.type === 'payment_intent.succeeded') {
  const intent = event.data.object;


// 🔹 GROUP PAYMENT
const lotIdsRaw = intent.metadata?.lotIds;

if (lotIdsRaw) {
  let lotIds = [];

  try {
    lotIds = JSON.parse(lotIdsRaw);
  } catch (err) {
    console.error("❌ Failed to parse lotIds:", lotIdsRaw);
  }

  if (Array.isArray(lotIds) && lotIds.length > 0) {

    console.log("💳 GROUP PAYMENT WEBHOOK:", lotIds);

    const lots = await Lot.find({ _id: { $in: lotIds } }).populate('winner');

    for (const lot of lots) {

if (lot.paymentStatus === 'paid') {
  console.log('⚠️ Webhook already processed for lot:', lot._id);
  continue;
}

      lot.paymentStatus = 'pending';
      lot.orderStatus = 'pending_admin';
      lot.stripePaymentIntentId = intent.id;
      lot.paidAt = new Date();

      await lot.save();

      await sendPaymentSuccessNotification({ lot });

      console.log('✅ GROUP lot payment saved:', lot._id);
    }

    return res.sendStatus(200);
  }
}

  const lotId = intent.metadata?.lotId;
  if (!lotId) {
    return res.sendStatus(200);
  }

  const lot = await Lot.findById(lotId).populate('winner');

  if (!lot) {
    return res.sendStatus(200);
  }

  // 🛑 Захист від повторного webhook
  if (lot.paymentStatus === 'pending' || lot.paymentStatus === 'paid') {
    console.log('⚠️ Webhook already processed for lot:', lotId);
    return res.sendStatus(200);
  }

  // ✅ ПОВЕДІНКА ЯК PAYU
  lot.paymentStatus = 'pending'; // очікує підтвердження адміна
  lot.orderStatus = 'pending_admin';
  lot.stripePaymentIntentId = intent.id;
  lot.paidAt = new Date();

  await lot.save();

  // 📧 EMAIL ПРО УСПІШНУ ОПЛАТУ
  await sendPaymentSuccessNotification({ lot });

  console.log('✅ Stripe payment confirmed & email sent for lot:', lotId);
}


    res.sendStatus(200);
  }
);

module.exports = router;
