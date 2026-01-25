// routes/analytics.js
const express = require('express');
const router = express.Router();

// шляхи під свої каталоги, у тебе middleware в routes/middleware/*
const ensureAdmin = require('./middleware/ensureAdmin');

const {
  getAnalyticsDashboard,
  computeAllStats
} = require('../controllers/analyticsController');

// Сторінка (HTML) з можливістю передати період через query (?preset=7d або ?from=2024-01-01&to=2024-12-31)
router.get('/', ensureAdmin, getAnalyticsDashboard);

// JSON API для Ajax/перемикачів періоду
router.get('/api', ensureAdmin, async (req, res, next) => {
  try {
    const { from, to, preset } = req.query;
    const data = await computeAllStats({ from, to, preset });
    res.set('Cache-Control', 'no-store');
    res.json(data);
  } catch (err) {
    next(err);
  }
});

module.exports = router;