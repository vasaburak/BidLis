// routes/box-calculator.js
'use strict';
const express = require('express');

function createRouter() {
  const router = express.Router();

  // Якщо маєш свій мідлвар доступу — розкоментуй/підстав
  // const ensureRole = require('./middleware/ensureRole');
  // const guard = ensureRole('admin','manager');
  const guard = (req, res, next) => next(); // без обмежень за замовчуванням

  // 5 дефолтних коробок (внутрішні розміри, см). Можеш змінити на свої.
  const DEFAULT_BOX_TYPES = [
    { id: 'S',  name: 'Small',  L: 30,  W: 20,  H: 15 },
    { id: 'M',  name: 'Medium', L: 40,  W: 30,  H: 25 },
    { id: 'L',  name: 'Large',  L: 60,  W: 40,  H: 40 },
    { id: 'XL', name: 'XL',     L: 80,  W: 50,  H: 50 },
    { id: 'TV', name: 'TV Box', L: 120, W: 20,  H: 80 },
  ];

  // GET: сторінка калькулятора
  router.get('/tools/box-calculator', guard, (req, res) => {
    res.render('tools/box-calculator', { boxes: DEFAULT_BOX_TYPES });
  });

  // POST: обчислення
  router.post('/tools/box-calculator/compute', guard, express.json(), (req, res) => {
    try {
      const payload = req.body || {};
      let items = Array.isArray(payload.items) ? payload.items : [];
      let boxes = Array.isArray(payload.boxes) && payload.boxes.length ? payload.boxes : DEFAULT_BOX_TYPES;

      // Санітизація
      items = items.map((p, idx) => toParcel(p, idx)).filter(Boolean);
      boxes = boxes.map(toBox).filter(Boolean);

      if (!items.length) return res.status(400).json({ ok: false, error: 'Dodaj co najmniej jedną paczkę.' });
      if (!boxes.length) return res.status(400).json({ ok: false, error: 'Brak zdefiniowanych pudełek.' });
// 1) Коробки можна не сортувати, але для стабільності відсортуємо за об'ємом (зростанням)
boxes.sort((a,b) => a.V - b.V);

// 2) Посилки — від найбільшої до найменшої (щоб спершу упакувати “важких”)
const remaining = [...items].sort((a,b) => b.V - a.V);

// 3) Головна мета — мінімум коробок.
// На кожній ітерації симулюємо пакування у КОЖНУ коробку і беремо ту,
// яка вмістить НАЙБІЛЬШУ кількість предметів (tie-breaker: менший об'єм коробки, потім більший fill).
const plan = [];
while (remaining.length) {
  let best = null;

  for (const box of boxes) {
    const sim = packIntoOneBox(remaining, box);
    if (!sim.items.length) continue;

    const packedCount = sim.items.length;

    if (
      !best ||
      packedCount > best.count ||
      (packedCount === best.count && (
        box.V < best.box.V ||                                  // менший бокс при рівній кількості
        (box.V === best.box.V && sim.fill > best.result.fill)  // або краща заповненість
      ))
    ) {
      best = { box, result: sim, count: packedCount };
    }
  }

  if (!best) break; // нічого не влазить — виходимо

  // зафіксували обрану коробку та видаляємо запаковані предмети з пулу
  removePacked(remaining, best.result.items.map(x => x._idx));
  plan.push({ box: best.box, items: best.result.items, fill: best.result.fill });
}

const unpacked = remaining.map(minimalView);

      return res.json({
        ok: true,
        summary: summarizePlan(plan, unpacked),
        plan: plan.map(viewBox),
        unpacked,
      });
    } catch (e) {
      console.error('[box-calculator] compute error:', e);
      return res.status(500).json({ ok: false, error: 'Server error' });
    }
  });

  // === helpers (локальні, щоб не світити в глобальному модулі) ===
  function toNum(v) {
    if (v === undefined || v === null || v === '') return null;
    const n = Number(String(v).replace(',', '.'));
    return Number.isFinite(n) && n > 0 ? n : null;
  }
  function normalizeDims(obj) {
    const L = toNum(obj.L) || toNum(obj.length) || toNum(obj.l) || null;
    const W = toNum(obj.W) || toNum(obj.width)  || toNum(obj.w) || null;
    const H = toNum(obj.H) || toNum(obj.height) || toNum(obj.h) || null;
    return (!L || !W || !H) ? null : { L, W, H };
  }
  function toParcel(p, idx) {
    const dims = normalizeDims(p);
    if (!dims) return null;
    return { _idx: typeof p._idx === 'number' ? p._idx : idx, L: dims.L, W: dims.W, H: dims.H, V: dims.L*dims.W*dims.H };
  }
  function toBox(b) {
    const dims = normalizeDims(b);
    if (!dims) return null;
    return { id: b.id || String(b.name || 'BOX'), name: b.name || (b.id ? String(b.id) : 'BOX'),
      L: dims.L, W: dims.W, H: dims.H, V: dims.L*dims.W*dims.H };
  }
  function canFit(item, box) {
    const perms = [
      [item.L, item.W, item.H],[item.L, item.H, item.W],
      [item.W, item.L, item.H],[item.W, item.H, item.L],
      [item.H, item.L, item.W],[item.H, item.W, item.L]
    ];
    return perms.some(([l,w,h]) => l <= box.L && w <= box.W && h <= box.H);
  }
  function orientForBase(item, box) {
    const perms = [
      [item.L, item.W, item.H],[item.L, item.H, item.W],
      [item.W, item.L, item.H],[item.W, item.H, item.L],
      [item.H, item.L, item.W],[item.H, item.W, item.L]
    ].map(([l,w,h]) => ({ l,w,h }));
    const valid = perms.filter(p => p.h <= box.H && p.l <= box.L && p.w <= box.W);
    if (!valid.length) return null;
    valid.sort((a,b) => (a.h - b.h) || ((b.l*b.w) - (a.l*a.w)) || (b.l - a.l));
    return valid[0];
  }
  function packIntoOneBox(pool, box) {
    const items = pool.filter(i => canFit(i, box)).map(i => ({ i, o: orientForBase(i, box) })).filter(x => x.o);
    items.sort((a,b) => (b.o.l*b.o.w) - (a.o.l*a.o.w));
    const placed = [];
    let usedW = 0, shelfH = 0, usedL_onShelf = 0;
    for (const x of items) {
      const { l, w, h } = x.o;
      if (usedL_onShelf + l > box.L) { usedW += shelfH; shelfH = 0; usedL_onShelf = 0; }
      if (usedW + Math.max(shelfH, w) > box.W) { break; }
      placed.push({ _idx: x.i._idx, L: x.i.L, W: x.i.W, H: x.i.H, l, w, h });
      usedL_onShelf += l;
      shelfH = Math.max(shelfH, w);
    }
    const boxVol = box.V;
    const itemsVol = placed.reduce((s, p) => s + (p.L*p.W*p.H), 0);
    const fill = boxVol ? Math.round((itemsVol/boxVol)*100) : 0;
    return { items: placed, fill };
  }
  function removePacked(pool, idxs) {
    const set = new Set(idxs);
    for (let i = pool.length - 1; i >= 0; i--) if (set.has(pool[i]._idx)) pool.splice(i, 1);
  }
  function minimalView(it) { return { idx: it._idx, L: it.L, W: it.W, H: it.H, V: it.V }; }
  function viewBox(entry) {
    return {
      box: { id: entry.box.id, name: entry.box.name, L: entry.box.L, W: entry.box.W, H: entry.box.H },
      fill: entry.fill,
      items: entry.items.map(p => ({ idx: p._idx, L: p.L, W: p.W, H: p.H }))
    };
  }
  function summarizePlan(plan, unpacked) {
    const byType = {};
    for (const p of plan) { const k = p.box.id; if (!byType[k]) byType[k] = { id: p.box.id, name: p.box.name, count: 0 }; byType[k].count += 1; }
    const list = Object.values(byType).sort((a,b) => a.name.localeCompare(b.name));
    return { boxesUsed: list, totalBoxes: plan.length, unpackedCount: unpacked.length };
  }

  return router;
}

const router = createRouter();
console.log('[box-calculator] export typeof =', typeof router);

module.exports = router; // 👈 прямий експорт функції (Router)