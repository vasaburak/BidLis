const express = require('express');
const router = express.Router();
const Lot = require('../models/lot');


router.get('/load-more', async (req, res) => {
  try {
    const categoryName = req.query.category;
    const offset = parseInt(req.query.offset) || 0;
    const limit = 28;
    const now = new Date();

    const filter = (categoryName === 'Super')
      ? { group: 'super', endTime: { $gt: now } }
      : { category: categoryName, endTime: { $gt: now } };

    const lots = await Lot.find(filter)
      .sort({ endTime: 1 })
      .skip(offset)
      .limit(limit)
      .lean();

    res.render('partials/category-more', {
      lots,
      user: req.user
    });

  } catch (err) {
    console.error('CATEGORY LOAD MORE ERROR:', err);
    res.status(500).send('Error');
  }
});

router.get('/category/:category', async (req, res) => {
  const categoryName = req.params.category;

  try {
    const baseFilter = (categoryName === 'Super')
      ? { group: 'super', endTime: { $gt: new Date() } }
      : { category: categoryName, endTime: { $gt: new Date() } };

    const limit = 28;

    const lots = await Lot.find(baseFilter)
      .sort({ endTime: 1, createdAt: -1 })
      .limit(limit) // 🔥 ГОЛОВНЕ
      .lean();

    res.render('category_page', { 
      category: categoryName, 
      lots,
      pageClass: 'category_page',
      currentPage: 1,
      totalPages: 1,
      sort: req.query.sort || '',
      condition: req.query.condition || ''
    });

  } catch (err) {
    console.error(err);
    res.status(500).send('Błąd serwera');
  }
});

module.exports = router;
