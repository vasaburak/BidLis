const express = require('express');
const router = express.Router();
const SiteSettings = require('../models/SiteSettings');

function isAdmin(req,res,next){ if(req.user?.isAdmin) return next(); return res.status(403).send('Brak dostępu'); }

router.get('/admin/bidding-settings', isAdmin, async (req,res) => {
  const s = await SiteSettings.get();
  res.render('admin/bidding-settings', { s, user: req.user });
});

router.post('/admin/bidding-settings', isAdmin, async (req, res) => {
    const s = await SiteSettings.get();
  
    // ✅ надійний парсинг чекбоксів
    s.requirePaymentMethodForBids     = ('requirePaymentMethodForBids'     in req.body);
    s.requireSufficientBalanceForBids = ('requireSufficientBalanceForBids' in req.body);
  
    await s.save();
    req.session.success = 'Zapisano ustawienia.';
    res.redirect('/admin/bidding-settings');
  });

  
module.exports = router;