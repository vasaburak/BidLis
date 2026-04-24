const express = require('express');
const router = express.Router();
const Lot = require('../models/lot');

// mail + template
const { sendEmail } = require('../utils/mail/mailer');
const paymentReceiptTemplate = require('../utils/paymentReceiptTemplate');

// PayU NOTIFY – MUST return 200 OK
router.post('/payu/notify', express.json(), async (req, res) => {
  try {
    console.log('🔔 PAYU NOTIFY RECEIVED');
    console.log(JSON.stringify(req.body, null, 2));

    const order = req.body?.order;
    if (!order) {
      console.warn('⚠️ PayU notify without order');
      return res.sendStatus(200);
    }

    const payuOrderId = order.orderId;
    const status = order.status;

    console.log('📦 PayU orderId:', payuOrderId);
    console.log('📌 PayU status:', status);

    // 🔍 Знаходимо лот по PayU orderId

let lot = await Lot.findOne({ payuOrderId }).populate('winner');

if (!lot && order.extOrderId) {
  lot = await Lot.findById(order.extOrderId).populate('winner');
}
    if (!lot) {
      console.warn('❌ Lot not found for PayU orderId:', payuOrderId);
      return res.sendStatus(200);
    }

    // ✅ Цікавить ТІЛЬКИ COMPLETED
    if (status === 'COMPLETED') {
      // якщо вже оплачено — нічого не робимо
      if (lot.paymentStatus === 'paid') {
        console.log('ℹ️ Payment already confirmed for lot:', lot._id);
        return res.sendStatus(200);
      }

      // 💰 підтверджуємо оплату
      lot.paymentStatus = 'paid';
      lot.paidAt = new Date();
      await lot.save();

      console.log('✅ PAYMENT CONFIRMED for lot:', lot._id);

      // 📧 відправка чека (ОДИН РАЗ)
      if (!lot.receiptSent && lot.winner?.email) {
        const html = paymentReceiptTemplate({
          lot,
          user: lot.winner,
        });

        await sendEmail({
          to: lot.winner.email,
          subject: 'Potwierdzenie płatności – BidLis',
          html,
        });

        lot.receiptSent = true;
        await lot.save();

        console.log('📧 Receipt email sent to:', lot.winner.email);
      }
    }

    // ⚠️ ЗАВЖДИ 200 OK
    return res.sendStatus(200);

  } catch (err) {
    console.error('❌ PayU NOTIFY ERROR:', err);
    // навіть при помилці PayU мусить отримати 200
    return res.sendStatus(200);
  }
});

module.exports = router;
