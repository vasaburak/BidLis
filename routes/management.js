const express = require('express');
const router = express.Router();
const ensureRole = require('./middleware/ensureRole');

// Можливо у тебе інший шлях до Lot; якщо немає моделі — сторінка просто покаже порожній список
let Lot = null;
try { Lot = require('../models/lot'); } catch (e) { console.warn('Lot model not found — list will be empty'); }

// безпечний escape для RegExp
function esc(s){ return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

router.get('/admin/lots', ensureRole('admin','manager'), async (req, res) => {
  const query = req.query || {};
  const filter = {};

  if (query.title)     filter.title = new RegExp(esc(query.title), 'i');
  if (query.lotNumber) filter.lotNumber = new RegExp(esc(query.lotNumber), 'i');
  if (query.city) {
    const rx = new RegExp(esc(query.city), 'i');
    filter.$or = [{ city: rx }, { 'location.city': rx }];
  }

  // секція поки не фільтрується (щоб швидко не ламати логіку); передамо в шаблон як є
  const section = query.section || '';

  let lots = [];
  if (Lot) {
    lots = await Lot.find(filter).sort({ createdAt: -1 }).limit(200).lean();
  }

  // лічильники поки пусті — шаблон має дефолти і не впаде
  const sectionCounters = {};

  res.render('admin/lots-listadmin', {
    lots,
    query,
    section,
    sectionCounters
  });
});

// Старий шлях без "s" — робимо редірект, щоб нічого не зламати
router.get('/admin/lot-listadmin', ensureRole('admin','manager'), (req, res) => {
  res.redirect(302, '/admin/lots' + (req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : ''));
});

// Інша сторінка менеджменту
router.get('/worker/intake', ensureRole('admin','manager'), (req, res) => {
  res.render('worker/intake-index');
});

module.exports = router;