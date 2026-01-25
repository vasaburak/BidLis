// routes/agreements.js
const express = require('express');
const router = express.Router();
const User = require('../models/user');

function isLoggedIn(req, res, next) {
  if (req.user || req.session?.userId) return next();
  return res.status(401).json({ error: 'not_logged_in' });
}

/**
 * POST /agreements/:lotId
 * Зберігаємо факт акцепту правил для конкретного лота у user.agreedLots.
 */
router.post('/:lotId', isLoggedIn, async (req, res) => {
  try {
    const userId = req.user?._id || req.session.userId;
    const user = await User.findById(userId);
    if (!user) return res.status(404).json({ error: 'user_not_found' });

    const lotId = String(req.params.lotId);
    if (!Array.isArray(user.agreedLots)) user.agreedLots = [];

    const already = user.agreedLots.some(id => String(id) === lotId);
    if (!already) {
      user.agreedLots.push(lotId);
      await user.save();
    }

    // Синхронізуємо поточну сесію (на випадок, якщо ти кешуєш user у сесії)
    if (req.session) {
      req.session.user = user;
      req.session.save(() => {});
    }
    req.user = user;

    res.set('Cache-Control', 'no-store');
    return res.json({ success: true, lotId, already });
  } catch (e) {
    console.error('agreements error:', e);
    return res.status(500).json({ error: 'server' });
  }
});

module.exports = router;