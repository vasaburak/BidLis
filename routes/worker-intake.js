// routes/worker-intake.js
const express = require('express');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const mongoose = require('mongoose'); // 👈 додали
const router = express.Router();
const sharp = require('sharp');


const Lot = require('../models/lot');
const Section = require('../models/Section');
// Надійно беремо вже скомпільовану модель або підтягуємо файл
let Inventory;
try { Inventory = mongoose.model('Inventory'); }
catch { Inventory = require('../models/Inventory'); }
const ensureRole = require('./middleware/ensureRole');

const uploadsDir = path.join(__dirname, '../uploads');

// Створюємо папку, якщо її немає
if (!fs.existsSync(uploadsDir)) {
    fs.mkdirSync(uploadsDir, { recursive: true });
}

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadsDir),
  filename: (req, file, cb) =>
    cb(null, Date.now() + '-' + Math.round(Math.random()*1e9) + path.extname(file.originalname || '.jpg'))
});

// приймаємо лише зображення, до 10МБ
function fileFilter (req, file, cb) {
  if (!file.mimetype || !file.mimetype.startsWith('image/')) {
    return cb(new Error('Dozwolone są tylko pliki graficzne'), false);
  }
  cb(null, true);
}

const upload = multer({
  storage,
  fileFilter,
  limits: { files: 10, fileSize: 10 * 1024 * 1024 } // 10 файлів по 10МБ
});


// ── 1) Сторінка з кнопкою "Додати новий лот"
router.get('/intake', ensureRole('worker','admin','manager'), (req, res) => {
  res.render('worker/intake-index');
});

router.get('/intake/new', ensureRole('worker','admin','manager'), async (req, res) => {
  const all = await Section.find({ active: true }).lean();
  const available = all.filter(s => s.occupied < s.capacity);
  available.sort((a,b)=>{
    const aL = (a.code.match(/^[A-Za-z]+/)||[''])[0];
    const bL = (b.code.match(/^[A-Za-z]+/)||[''])[0];
    const aN = parseInt((a.code.match(/\d+/)||['0'])[0],10);
    const bN = parseInt((b.code.match(/\d+/)||['0'])[0],10);
    return aL === bL ? aN - bN : aL.localeCompare(bL);
  });
  res.render('worker/intake-new', { error: null, bins: available });
});

// ── API: перевірка унікальності штрих‑коду
router.get('/api/barcodes/validate', ensureRole('worker','admin','manager'), async (req, res) => {
  try {
    const code = (req.query.code || '').trim();
    if (!code) return res.status(400).json({ ok: false, error: 'Brak kodu' });
    const exists = await Inventory.findOne({ barcode: code }).lean();
    if (exists) return res.status(409).json({ ok: false, error: 'Kod zajęty' });
    return res.json({ ok: true });
  } catch (e) {
    return res.status(500).json({ ok: false, error: 'Błąd serwera' });
  }
});
router.post(
  '/intake/create',
  ensureRole('worker','admin','manager'),
  upload.array('images', 10),
  async (req, res) => {
    let newLot = null;
    let binDoc = null;

    try {
      const {
        condition,
        conditionNotes,
        category,
        barcode: rawBarcode,
        binCode,
        sourceLink: rawSourceLink,
      
        // 👉 нове: розміри коробки (опціонально)
        packageLengthCm,
        packageWidthCm,
        packageHeightCm
      } = req.body;


      const barcode = (rawBarcode || '').trim() || null;
      


const images = [];

for (const file of (req.files || [])) {
  const inputPath = file.path;

  const newFilename = 'opt-' + path.basename(file.path);
  const outputPath = path.join(uploadsDir, newFilename);

  try {
    await sharp(inputPath)
      .resize(800)
      .jpeg({ quality: 70 })
      .toFile(outputPath);

    images.push('/uploads/' + newFilename);

    // 🔥 видаляємо оригінал
    fs.unlinkSync(inputPath);

  } catch (err) {
    console.error('❌ Sharp error:', err);

    // fallback (щоб нічого не зламалось)
    images.push('/uploads/' + path.basename(file.path));
  }
}


      // 👉 нормалізація чисел: підтримка "40,5", округлення до 0.1, фільтр > 0
const toNum = (v) => {
  if (v === undefined || v === null || v === '') return null;
  const s = String(v).replace(',', '.').trim();
  const n = Number(s);
  if (!Number.isFinite(n) || n <= 0) return null;
  const r = Math.round(n * 10) / 10;
  return r > 300 ? 300 : r; // опціонально обмежимо до 300 см
};

const dims = {
  lengthCm: toNum(packageLengthCm),
  widthCm:  toNum(packageWidthCm),
  heightCm: toNum(packageHeightCm)
};
const hasDims = !!(dims.lengthCm || dims.widthCm || dims.heightCm);

      // 0) Якщо barcode переданий — перевіряємо унікальність, але тут ще НЕ створюємо Inventory
      if (barcode) {
        const exists = await Inventory.findOne({ barcode }).lean();
        if (exists) throw new Error('Ten kod kreskowy jest już użyty');
      }
      console.log('[LOT enum group]=', (Lot.schema.path('group')?.options?.enum));
      console.log('[LOT endTime.required]=', (Lot.schema.path('endTime')?.options?.required));
      console.log('[LOT model file]=', require.resolve('../models/lot'));

// ✳️ Валідація sourceLink ДО створення
let sourceLink = (rawSourceLink || '').trim();
if (sourceLink) {
  let ok = false;
  if (sourceLink.length <= 500) {
    try {
      const u = new URL(sourceLink);
      ok = /^https?:$/.test(u.protocol);
    } catch {}
  }
  if (!ok) sourceLink = '';  // відкидаємо невалідний
}
 if (process.env.NODE_ENV !== 'production') {
   console.log('[intake] sourceLink incoming/validated =', rawSourceLink, '=>', sourceLink);
}

      // 1) Спроба створити як завжди
const baseDoc = {
  title: 'Bez nazwy',
  shortDescription: '',
  fullDescription: '',
  category: category || 'Inne',
  condition: condition || 'Jak nowy',
  group: 'green', // зелена секція
  startingPrice: 0,
  currentPrice: 0,
  minBidStep: 1,
  retailPrice: null,
  isPublished: false,
  startTime: null,
  endTime: null,
  location: { city: 'Warszawa', pickup: true, delivery: false },
  images,
  bids: [],
  sourceLink,
};

try {
  newLot = await Lot.create(baseDoc);
} catch (e) {
  const isSchemaMismatch =
    e?.name === 'ValidationError' &&
    (/is not a valid enum value for path `group`/.test(String(e)) ||
     /Path `endTime` is required/.test(String(e)));

  if (!isSchemaMismatch) throw e;

  // Фолбек: сире вставлення з унікальним lotNumber
  function genLotNumber() {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    let code = '';
    for (let i = 0; i < 6; i++) code += chars.charAt(Math.floor(Math.random() * chars.length));
    return 'LOT-' + code;
  }
  let lotNumber = null;
  for (let i = 0; i < 10; i++) {
    const candidate = genLotNumber();
    const exists = await Lot.collection.findOne({ lotNumber: candidate }, { projection: { _id: 1 } });
    if (!exists) { lotNumber = candidate; break; }
  }
  if (!lotNumber) throw new Error('Cannot generate unique lotNumber');

  const now = new Date();
  const ins = await Lot.collection.insertOne({
    ...baseDoc,
    lotNumber,
    createdAt: now,
    updatedAt: now
  });
  newLot = await Lot.findById(ins.insertedId);
}

if (newLot?._id) {
 
  const setPayload = { group: 'green', isPublished: false };
  if (sourceLink) setPayload.sourceLink = sourceLink;
  
  // 👉 додамо розміри тільки якщо заповнено хоча б одне поле
  if (hasDims) {
    // 👉 для логістики (InPost / Kurier)
    setPayload.length = dims.lengthCm;
    setPayload.width  = dims.widthCm;
    setPayload.height = dims.heightCm;
  
    // 👉 для UI / адмінки
    setPayload.packageSize = dims;
  }
  
    await Lot.updateOne(
      { _id: newLot._id },
      { $set: setPayload, $unset: { startTime: "", endTime: "" } },
      { strict: false } // 👈 критично: пробʼє навіть якщо кешована схема без цього поля
    );
  } else {
    throw new Error('Lot is not created');
  }





      // 3) НЕОБОВ’ЯЗКОВО: зайняти bin і створити Inventory, якщо binCode переданий
      if (binCode) {
        // Перевіряємо наявність місця
        binDoc = await Section.findOneAndUpdate(
          { code: binCode, active: true, $expr: { $lt: ['$occupied', '$capacity'] } },
          { $inc: { occupied: 1 } },
          { new: true }
        );

        if (!binDoc) {
          // Якщо не вдалося зайняти комірку — не падаємо, просто пишемо нотатку
          await Lot.updateOne(
            { _id: newLot._id },
            { $set: { fullDescription: ((newLot.fullDescription || '') + `\n[Magazyn] Uwaga: Nie udało się zająć komórki (${binCode}).`) } }
          );
        } else {
          // Створюємо Inventory (barcode може бути null)
          await Inventory.create({
            lot: newLot._id,
            barcode,
            section: binDoc.section,
            bin: binDoc.code,
            status: 'stored'
          });
        }
      }

      // 4) Нотатка зі складу (якщо є)
      if (conditionNotes) {
        await Lot.updateOne(
          { _id: newLot._id },
          { $set: { fullDescription: ((newLot.fullDescription || '') + `\n[Magazyn] Uwagi: ${conditionNotes}`) } }
        );
      }

      // ✅ Все ок: лот уже у «Зеленій секції» незалежно від інвентаризації/біну
      return res.redirect('/admin/lots?section=green');

    } catch (err) {
      console.error('Intake create error:', err);

      // Якщо на етапі після зайняття біну щось пішло не так — відкотимо ЛИШЕ occupied,
      // але лот, якщо створився, НЕ видаляємо (щоб залишився у «Зелених»)
      try { if (binDoc) await Section.updateOne({ _id: binDoc._id }, { $inc: { occupied: -1 } }); } catch {}

      // Якщо лот взагалі не створився — покажемо форму з помилкою як раніше
      if (!newLot) {
        const all = await Section.find({ active: true }).lean();
        const available = all
          .filter(s => s.occupied < s.capacity)
          .sort((a,b)=>{
            const aL = (a.code.match(/^[A-Za-z]+/)||[''])[0];
            const bL = (b.code.match(/^[A-Za-z]+/)||[''])[0];
            const aN = parseInt((a.code.match(/\d+/)||['0'])[0],10);
            const bN = parseInt((b.code.match(/\d+/)||['0'])[0],10);
            return aL === bL ? aN - bN : aL.localeCompare(bL);
          });

        return res.status(400).render('worker/intake-new', { error: err.message || 'Błąd', bins: available });
      }

      // Якщо лот вже створений — залишаємо його в «Зелених» і додаємо службову нотатку з помилкою
      try {
        await Lot.updateOne(
          { _id: newLot._id },
          { $set: { fullDescription: ((newLot.fullDescription || '') + `\n[Magazyn] Błąd podczas kompletacji: ${err.message || 'Nieznany błąd'}`) } }
        );
      } catch {}

      return res.redirect('/admin/lots?section=green');
        }
  }
);

module.exports = router;
