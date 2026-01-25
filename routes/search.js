const express = require('express');
const router = express.Router();
const Lot = require('../models/lot');

router.get('/search', async (req, res) => {
  const query = req.query.q;
  const now = new Date(); // Поточна дата

  try {
    const results = await Lot.find({
      title: { $regex: query, $options: 'i' },
      endTime: { $gt: now } // Показувати тільки ті лоти, що ще активні
    });

    res.render('search-results', { query, results });
  } catch (err) {
    console.error(err);
    res.status(500).send('Server Error');
  }
});

module.exports = router;
