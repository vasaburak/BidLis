const express = require('express');
const mongoose = require('mongoose');
const path = require('path');
const router = express.Router();

if (process.env.NODE_ENV !== 'production') {
  console.log('[admin-green] typeof router =', typeof router);
}

const ensureRole = require('./middleware/ensureRole');
const Lot = require('../models/lot');

// ---- Multer (локально для цього роутера), щоб нічого не ламати в інших місцях
const multer = require('multer');
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, path.join(process.cwd(), 'public', 'uploads')),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const base = path.basename(file.originalname || 'img', ext).replace(/\s+/g,'-').slice(0,40);
    cb(null, `${Date.now()}-${Math.random().toString(36).slice(2,8)}-${base}${ext}`);
  }
});
const upload = multer({ storage, limits: { files: 5, fileSize: 8 * 1024 * 1024 } }); // 8MB/файл

// Локальний лог і auto-hydrate user
router.use(async (req, res, next) => {
  if (!req.user && req.session?.userId) {
    try {
      const User = require('../models/user');
      req.user = await User.findById(req.session.userId);
      res.locals.user = req.user || null;
    } catch (e) { /* no-op */ }
  }
  if (process.env.NODE_ENV !== 'production') {
    console.log('[admin-green] userId=', req.session?.userId, 'role=', req.user?.role, 'url=', req.originalUrl);
  }
  next();
});

// безпечно підтягуємо Inventory (може бути вже скомпільована модель)
let Inventory;
try { Inventory = mongoose.model('Inventory'); }
catch { Inventory = require('../models/Inventory'); }


router.get('/green/publish/:id', ensureRole('admin','manager'), async (req, res) => {
    const id = req.params.id;
  
    const lot = await Lot.findById(id).lean();
    if (!lot) return res.status(404).send('Lot not found');
  
    // інвентар
    const inv = await Inventory.findOne({ lot: lot._id }).lean();
  
    // групи без 'green'
    const availableGroups = (Lot.schema.path('group').options.enum || []).filter(g => g !== 'green');
  
    // 1) базове значення — те, що збережено в полі схеми
    let sourceLinkEffective = typeof lot.sourceLink === 'string' ? lot.sourceLink.trim() : '';
  
    // 2) якщо порожній — добуваємо з fullDescription (мітка або перший URL)
    if (!sourceLinkEffective && typeof lot.fullDescription === 'string' && lot.fullDescription.length) {
      const mLabel = lot.fullDescription.match(/\[Źródło produktu\]:\s*(https?:\/\/\S+)/i);
      if (mLabel && mLabel[1]) {
        sourceLinkEffective = mLabel[1].trim();
      } else {
        const mUrl = lot.fullDescription.match(/https?:\/\/\S+/);
        if (mUrl && mUrl[0]) sourceLinkEffective = mUrl[0].trim();
      }
    }
  
    // 3) ДІАГНОСТИКА: лог, що саме ми віддаємо у форму
    if (process.env.NODE_ENV !== 'production') {
      console.log('[admin-green][publish:GET] lotId=', lot._id?.toString(),
        '\n  lot.sourceLink=', lot.sourceLink,
        '\n  extractedFromDesc=', (typeof lot.fullDescription === 'string' ? !!(lot.fullDescription.match(/https?:\/\/\S+/)) : false),
        '\n  sourceLinkEffective=', sourceLinkEffective);
    }
  
    return res.render('admin/green-publish', {
      lot,
      inv,
      availableGroups,
      defaults: {
        startTime: '',
        endTime: '',
        startingPrice: lot.startingPrice || 0,
        minBidStep:    lot.minBidStep || 1,
        retailPrice:   lot.retailPrice ?? ''
      },
      sourceLinkEffective, // ✅ саме це очікує EJS
      sourceLink: (sourceLinkEffective || lot.sourceLink || ''),
      error: null
    });
  });
  

  router.post('/green/publish/:id', ensureRole('admin','manager'), upload.array('images', 5), async (req, res) => {
    try {
      const id = req.params.id;
      const lot = await Lot.findById(id);
      if (!lot) return res.status(404).send('Lot not found');
  
      const {
        title,
        shortDescription,
        fullDescription,
        category,
        condition,
        retailPrice,
        startingPrice,
        minBidStep,
        startTime,
        endTime,
        city,
        pickup,
        delivery,
        publishAction,   // 'publish' | 'draft'
        group,           // цільова група при публікації
        sourceLink       // тепер зберігаємо окремо (якщо поле є в схемі)
      } = req.body;
  
      // --- числа
      const parsedStarting = Number.isFinite(parseFloat(startingPrice)) ? parseFloat(startingPrice) : 0;
      const parsedStep     = Number.isFinite(parseFloat(minBidStep))    ? parseFloat(minBidStep)    : 1;
      const parsedRetail   = Number.isFinite(parseFloat(retailPrice))   ? parseFloat(retailPrice)   : null;
  
      const willPublish = publishAction === 'publish';
  
      // --- валідація дат (тільки для публікації; без авто-підстановок)
      let newStart = null, newEnd = null;
      if (willPublish) {
        if (!startTime || !endTime) {
          return rerenderWithError(res, lot, 'Вкажіть дату початку і завершення для публікації');
        }
        newStart = new Date(startTime);
        newEnd   = new Date(endTime);
        if (isNaN(newStart) || isNaN(newEnd) || newEnd <= newStart) {
          return rerenderWithError(res, lot, 'Дата завершення має бути пізніше за дату початку');
        }
      }
  
      // --- текстові поля
      lot.title            = (title ?? lot.title ?? '').trim();
      lot.shortDescription = (shortDescription ?? '').trim();
  
      // ❗ БІЛЬШЕ НЕ додаємо лінк у fullDescription
      const incomingFull = (typeof fullDescription === 'string') ? fullDescription.trim() : null;
      if (incomingFull !== null) {
        lot.fullDescription = incomingFull;
      }
  
      lot.sourceLink = (typeof sourceLink === 'string' ? sourceLink.trim() : '');
  
      lot.category      = category || lot.category || 'Inne';
      lot.condition     = condition || lot.condition || 'Jak nowy';
      lot.retailPrice   = parsedRetail;
      lot.startingPrice = parsedStarting;
      lot.minBidStep    = parsedStep;
  
      // currentPrice → тільки якщо ще не було ставок
      if (!Array.isArray(lot.bids) || lot.bids.length === 0) {
        lot.currentPrice = parsedStarting;
      }
  
      // --- локація
      lot.location = {
        city: (city || lot.location?.city || 'Warszawa').trim(),
        pickup: !!pickup,
        delivery: !!delivery
      };
  
// --- зображення: повністю контролюємо список

// 1. Фото, які треба залишити (ті, що НЕ видалили в UI)
let keepImages = req.body.keepImages || [];
const imagesOrder = req.body.imagesOrder || [];

// якщо прийшло одне значення — робимо масив
if (!Array.isArray(keepImages)) {
  keepImages = [keepImages];
}

// 2. Нові фото
const newImages = (req.files || []).map(f => `/uploads/${f.filename}`);

// 3. Формуємо фінальний список
if (imagesOrder.length > 0) {
  const finalImages = [];

  imagesOrder.forEach(item => {
    if (item.startsWith('existing:')) {
      const img = item.replace('existing:', '');
      if (keepImages.includes(img)) {
        finalImages.push(img);
      }
    }

    if (item.startsWith('new:')) {
      const index = parseInt(item.replace('new:', ''), 10);
      if (newImages[index]) {
        finalImages.push(newImages[index]);
      }
    }
  });

  lot.images = finalImages;
} else {
  lot.images = [...keepImages, ...newImages];
}

  
      // --- група
      if (willPublish) {
        // дозволені групи зі схеми (без 'green' при публікації)
        const allowed = (Lot.schema.path('group').options.enum || []);
        const safeGroup = (allowed.includes(group) && group !== 'green') ? group : 'none';
  
        lot.isPublished = true;
        lot.group = safeGroup;
        lot.startTime = newStart;
        lot.endTime   = newEnd;
      } else {
        // чернетка у зеленій секції
        lot.isPublished = false;
        lot.group = 'green';
        lot.startTime = null;
        lot.endTime   = null;
      }
  
      await lot.save();

      req.session.success = willPublish
        ? (newStart > new Date()
            ? '✅ Лот заплановано до публікації.'
            : '✅ Лот опубліковано.')
        : '📝 Лот збережено як чернетку (zielona sekcja).';
      
      if (!willPublish) {
        return res.redirect('/admin/lots?section=green');
      }
      
      // якщо старт у майбутньому — показуємо у новій секції
      if (newStart > new Date()) {
        return res.redirect('/admin/lots?section=green');
      }
      
      // інакше — звичайні опубліковані
      return res.redirect('/admin/lots?section=green');

    } catch (err) {
      console.error('Publish green lot error:', err);
      return res.status(500).send('Server error');
    }
  });

  function rerenderWithError(res, lotDoc, message){
    return (async () => {
     const lot = lotDoc.toObject ? lotDoc.toObject() : lotDoc; // ✅ тут була помилка посилання
  
      const inv = await Inventory.findOne({ lot: lot._id }).lean();
      const availableGroups = (Lot.schema.path('group').options.enum || []).filter(g => g !== 'green');
  
     let srcLink = lot.sourceLink || '';
      if (!srcLink && typeof lot.fullDescription === 'string' && lot.fullDescription.length) {
        const mLabel = lot.fullDescription.match(/\[Źródło produktu\]:\s*(https?:\/\/\S+)/i);
        if (mLabel && mLabel[1]) {
          srcLink = mLabel[1];
        } else {
          const mUrl = lot.fullDescription.match(/https?:\/\/\S+/);
          if (mUrl && mUrl[0]) srcLink = mUrl[0];
        }
      }
  
    const sourceLinkEffective = lot.sourceLink || srcLink || '';
  
      res.render('admin/green-publish', {
        lot,
        inv,
        availableGroups,
        defaults: {
          startTime: '',
          endTime: '',
          startingPrice: lot.startingPrice || 0,
          minBidStep:    lot.minBidStep || 1,
          retailPrice:   lot.retailPrice ?? ''
        },
        sourceLinkEffective,  // ✅ те, що очікує EJS
        error: message
      });
    })();
  }
module.exports = router;
