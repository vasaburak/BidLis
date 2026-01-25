const express = require('express');
const router = express.Router();
const Lot = require('../models/lot');


router.get('/category/:category', async (req, res) => {
  const categoryName = req.params.category;
  const page = parseInt(req.query.page) || 1;
  const limit = 50;
  const skip = (page - 1) * limit;

  try {
    // >>> ГОЛОВНА РІЗНИЦЯ: якщо Super — фільтр по group
    const baseFilter = (categoryName === 'Super')
      ? { group: 'super', endTime: { $gt: new Date() } }
      : { category: categoryName, endTime: { $gt: new Date() } };

    const allLots = await Lot.find(baseFilter)
      .sort({ endTime: 1, createdAt: -1 }) // спочатку хто швидше закінчиться
      .lean();

    const totalPages = Math.ceil(allLots.length / limit);
    const paginatedLots = allLots.slice(skip, skip + limit);

    res.render('category_page', { 
      category: categoryName, 
      lots: paginatedLots, 
      pageClass: 'category_page',
      currentPage: page,
      totalPages
    });

  } catch (err) {
    console.error(err);
    res.status(500).send('Błąd serwera');
  }
});

module.exports = router;