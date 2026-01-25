const express = require('express');
const router = express.Router();
const SiteSettings = require('../models/SiteSettings');
const User = require('../models/user');

router.get('/api/bid-guard', async (req, res) => {
  try {
    const [settings, user] = await Promise.all([
      SiteSettings.get(),
      (req.user?._id || req.session?.userId)
        ? User.findById(req.user?._id || req.session.userId)
        : null
    ]);

    res.set('Cache-Control', 'no-store');
    res.json({
      isAuthenticated: !!user,
      isBanned: !!(user && user.isBanned),
      isBiddingBlocked: !!(user && user.biddingBlocked),

      requirePaymentMethod: !!(settings && settings.requirePaymentMethodForBids),
      hasPaymentMethod: !!(user && user.paymentMethodConfirmed),

      requireBalance: !!(settings && settings.requireSufficientBalanceForBids),
      minBalance: Number(settings?.minBalanceForBids || 20),
      balance: Number(user ? (user.balance || 0) : 0)
    });
  } catch (e) {
    console.error('bid-guard api error:', e);
    res.status(500).json({ error: 'server' });
  }
});

module.exports = router;