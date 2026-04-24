const express = require('express');
const router = express.Router();
const { createOrder } = require('../services/payu');
const Lot = require('../models/lot');

router.post('/create-order/:lotId', async (req, res) => {
  try {
    console.log('🧪 DEBUG finalAmount from form:', req.body.finalAmount);

    const lot = await Lot.findById(req.params.lotId).populate('winner');
    if (!lot) return res.status(404).send('Lot not found');

    if (!lot.winner || String(lot.winner._id) !== String(req.user._id)) {
      return res.status(403).send('Forbidden');
    }

    // ✅ 1. Беремо фінальну суму
    const totalAmount = parseFloat(req.body.finalAmount);
    if (!totalAmount || totalAmount <= 0) {
      return res.status(400).send('Nieprawidłowa kwota płatności');
    }

    // ✅ 2. Рахуємо розбивку
    const commission = Number((lot.currentPrice * 0.08).toFixed(2));
    const serviceFee = 2;
    const deliveryPrice = lot.deliveryDetails?.price || 0;
    const debtAmount = parseFloat(req.body.debtAmount || 0);

    // ✅ 3. Зберігаємо breakdown
    lot.paymentBreakdown = {
      price: lot.currentPrice,
      commission,
      serviceFee,
      debt: debtAmount,
      delivery: deliveryPrice,
      total: totalAmount
    };

    await lot.save();

    console.log('💸 FINAL AMOUNT SENT TO PAYU:', totalAmount);

    // ✅ 4. Створюємо PayU order
    const description = `BidLis – licytacja #${lot.lotNumber}`;

    const payuOrder = await createOrder({
      description,
      amount: totalAmount,
      email: req.user.email,
      orderId: lot._id
    });

    // ✅ 5. Зберігаємо PayU ID (для NOTIFY)
    lot.payuOrderId = payuOrder.orderId;
    await lot.save();

    return res.redirect(payuOrder.redirectUri);

  } catch (err) {
    console.error('❌ PayU create order error:', err?.response?.data || err.message);
    res.status(500).send('PayU error');
  }
});

module.exports = router;
