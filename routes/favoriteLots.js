const express = require('express');
const router = express.Router();
const Lot = require('../models/lot');
const User = require('../models/user');

// Middleware для перевірки авторизації
function isAuthenticated(req, res, next) {
  if (req.user) return next();
  res.redirect('/login');
}

// Перемикання "улюбленого"

router.post('/toggle/:lotId', async (req, res) => {
  
  if (!req.user) {
    return res.status(401).json({ error: 'not_logged_in' });
  }

  try {
    const lotId = req.params.lotId;
    const user = await User.findById(req.user._id);

    if (!user.favorites) user.favorites = [];
    const index = user.favorites.findIndex(id => id.equals(lotId));
    if (index > -1) {
      user.favorites.splice(index, 1); // видалити
    } else {
      user.favorites.push(lotId); // додати
    }

    await user.save();
    req.session.user = user;
    res.json({ success: true });
  } catch (err) {
    console.error('Błąd toggle:', err);
    res.status(500).json({ error: 'server_error' });
  }
  
});


// Сторінка улюблених лотів
router.get('/', isAuthenticated, async (req, res) => {
  try {
    const sort = req.query.sort;
    const now = new Date();

    // Тягнемо тільки активні лоти, одразу відсортовані за endTime зростанням
    const user = await User.findById(req.user._id).populate({
      path: 'favorites',
      match: { endTime: { $gt: now } },
      options: { sort: { endTime: 1, createdAt: 1 } } // <-- додано
    });

    let visibleLots = (user.favorites || []).filter(Boolean);

    // Додаткове ручне сортування лише якщо явно просять "newest"
    if (sort === 'newest') {
      visibleLots.sort((a, b) => b.createdAt - a.createdAt);
    } else if (sort === 'endingSoon') {
      // не обов'язково, бо вже відсортовано на рівні populate, але не завадить
      visibleLots.sort((a, b) => a.endTime - b.endTime);
    }


    visibleLots.slice(0, 3).forEach((lot, i) => {
      console.log(`#${i + 1} | ${lot.title}`);
      console.log('   createdAt:', lot.createdAt);
      console.log('   endTime  :', lot.endTime);
    });


const userView = user && typeof user.toObject === 'function'
  ? user.toObject()
  : JSON.parse(JSON.stringify(user));

userView.favorites = (user.favorites || []).map(f =>
  (f && f._id) ? f._id.toString() : f.toString()
);

res.render('user/favorites', { lots: visibleLots, user: userView });
  } catch (err) {
    console.error('Błąd ładowania ulubionych aukcji:', err);
    res.status(500).send('Błąd serwera');
  }
});
module.exports = router;