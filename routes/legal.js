// routes/legal.js
const express = require('express');
const router = express.Router();
const SiteSettings = require('../models/SiteSettings');

function render(page) {
  return async (req, res) => {
    const settings = await SiteSettings.get().catch(() => ({}));

    // Беремо дату оновлення з налаштувань, якщо є, і форматумо під PL
    const rawUpdated =
      settings?.legalUpdatedAt ||
      settings?.termsUpdatedAt ||
      settings?.policyUpdatedAt ||
      new Date();

    const updatedAt =
      (rawUpdated instanceof Date ? rawUpdated : new Date(rawUpdated))
        .toLocaleDateString('pl-PL');

    res.render(`legal/${page}`, {
      settings,
      now: new Date(),         // якщо десь використовуєш
      updatedAt                // <-- тепер шаблон завжди має цю змінну (string)
    });
  };
}

// Публічні сторінки
router.get('/regulamin', render('regulamin'));
router.get('/polityka-prywatnosci', render('polityka-prywatnosci'));
router.get('/zwroty', render('zwroty'));
router.get('/cookies', render('cookies'));
router.get('/faq', render('faq'));

module.exports = router;