const express = require('express');
const router = express.Router();
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const Review = require('../models/Review');

// sanity-check моделі (без цього далі немає сенсу)
if (!Review || typeof Review.create !== 'function') {
  console.error('Review model not loaded correctly:', Review);
  throw new Error('Review model is invalid (no .create). Check exports/imports and path.');
}

// ===== Auth / Admin (адаптуй під свій проект якщо треба)
function requireAuth(req, res, next) {
  if (req.user) return next();
  return res.status(401).json({ ok: false, msg: 'Wymagane logowanie' });
}
function requireAdmin(req, res, next) {
  if (req.user && (req.user.role === 'admin' || req.user.isAdmin)) return next();
  return res.status(403).json({ ok: false, msg: 'Brak uprawnień' });
}

// ===== Upload
const uploadDir = path.join(__dirname, '..', 'uploads', 'reviews');
fs.mkdirSync(uploadDir, { recursive: true });

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, uploadDir),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname);
    const name = Date.now() + '-' + Math.round(Math.random() * 1e9) + ext;
    cb(null, name);
  },
});
const fileFilter = (_req, file, cb) => {
  const ok = ['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype);
  cb(ok ? null : new Error('Nieobsługiwany format zdjęcia'), ok);
};
const upload = multer({
  storage, fileFilter, limits: { fileSize: 3 * 1024 * 1024 },
});

/* ======== ВАЖЛИВО: /stats СТАВИМО РАНІШЕ ЗА /:id ======== */
// Статистика по кількості відгуків у кожній зірці (1..5)
router.get('/stats', async (req, res) => {
  try {
    console.log('[reviews] /stats called');
    const agg = await Review.aggregate([
      { $match: { status: 'approved' } },
      { $group: { _id: '$rating', count: { $sum: 1 } } },
    ]).allowDiskUse?.() || Promise.resolve(); // no-op якщо нема allowDiskUse

    const counts = { 1:0, 2:0, 3:0, 4:0, 5:0 };
    for (const row of (agg || [])) {
      if (row && row._id >= 1 && row._id <= 5) counts[row._id] = row.count || 0;
    }
    console.log('[reviews] /stats counts =', counts);
    res.json({ ok: true, counts });
  } catch (e) {
    console.error(e);
    res.status(500).json({ ok: false, msg: 'Błąd serwera' });
  }
});

/* ======== Список з підтримкою ?stars= ======== */
// GET /reviews?sort=newest|highest|lowest&filter=all|good|bad&stars=1..5&page=1&pageSize=8
router.get('/', async (req, res) => {
  try {
    const sort = req.query.sort || 'newest';
    const filter = req.query.filter || 'all';
    const starsRaw = req.query.stars;
    const stars = (starsRaw === undefined || starsRaw === null || starsRaw === '') ? null : Number(starsRaw);

    const page = Math.max(parseInt(req.query.page || '1', 10), 1);
    const pageSize = Math.min(Math.max(parseInt(req.query.pageSize || '8', 10), 1), 24);

    const q = { status: 'approved' };
    if (Number.isFinite(stars) && stars >= 1 && stars <= 5) {
      q.rating = stars;
    } else {
      if (filter === 'good') q.rating = { $gte: 4 };
      if (filter === 'bad')  q.rating = { $lte: 2 };
    }

    const sortMap = {
      newest:  { createdAt: -1 },
      highest: { rating: -1, createdAt: -1 },
      lowest:  { rating:  1, createdAt: -1 },
    };
    const sortObj = sortMap[sort] || sortMap.newest;

    console.log('[reviews] / list params:', {
      stars: starsRaw, parsedStars: stars, filter, sort, page, pageSize, q
    });

    const [items, total] = await Promise.all([
      Review.find(q).sort(sortObj).skip((page - 1) * pageSize).limit(pageSize).lean(),
      Review.countDocuments(q),
    ]);

    res.json({
      ok: true,
      items: items.map(r => ({
        id: r._id,
        userName: r.userName,
        rating: r.rating,
        text: r.text,
        photoUrl: r.photoUrl ? `/uploads/reviews/${path.basename(r.photoUrl)}` : null,
        createdAt: r.createdAt,
        isEdited: r.isEdited
      })),
      page, pageSize, total,
      totalPages: Math.
ceil(total / pageSize),
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ ok: false, msg: 'Błąd serwera' });
  }
});

/* ======== CRUD ======== */
router.post('/', requireAuth, upload.single('photo'), async (req, res) => {
  try {
    const { rating, text } = req.body;
    const cleanText = (text || '').toString().trim();
    const numRating = Number(rating);

    if (!cleanText || !numRating || numRating < 1 || numRating > 5) {
      if (req.file) fs.unlink(req.file.path, () => {});
      return res.status(400).json({ ok: false, msg: 'Nieprawidłowe dane' });
    }

    const doc = await Review.create({
      userId: req.user._id,
      userName: req.user.name || 'Użytkownik',
      rating: numRating,
      text: cleanText,
      photoUrl: req.file ? req.file.path : null,
      status: 'approved',
    });

    res.json({ ok: true, id: doc._id });
  } catch (e) {
    console.error(e);
    res.status(500).json({ ok: false, msg: 'Błąd serwera' });
  }
});

router.put('/:id', requireAdmin, upload.single('photo'), async (req, res) => {
  try {
    const { rating, text, status } = req.body;
    const update = {};
    if (text !== undefined) update.text = String(text).trim();
    if (rating !== undefined) {
      const r = Number(rating);
      if (r >= 1 && r <= 5) update.rating = r;
    }
    if (status && ['pending', 'approved', 'rejected'].includes(status)) update.status = status;

    if (req.file) update.photoUrl = req.file.path;

    update.isEdited = true;
    update.editedBy = req.user._id;
    update.editedAt = new Date();

    const doc = await Review.findByIdAndUpdate(req.params.id, update, { new: true });
    if (!doc) return res.status(404).json({ ok: false, msg: 'Nie znaleziono' });

    res.json({ ok: true });
  } catch (e) {
    console.error(e);
    res.status(500).json({ ok: false, msg: 'Błąd serwera' });
  }
});

router.delete('/:id', requireAdmin, async (req, res) => {
  try {
    const doc = await Review.findByIdAndDelete(req.params.id);
    if (doc?.photoUrl) fs.unlink(doc.photoUrl, () => {});
    res.json({ ok: true });
  } catch (e) {
    console.error(e);
    res.status(500).json({ ok: false, msg: 'Błąd serwera' });
  }
});


module.exports = router;