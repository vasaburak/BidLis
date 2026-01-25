// utils/ensureSections.js
const Section = require('../models/Section');

/**
 * Ідемпотентний посів секцій/ячейок. Можна викликати на кожен старт.
 * НІЧОГО не видаляє, лише додає відсутні.
 */
async function ensureSections({
  letters = ['A','B'], // розшириш: ['A','B','C','D', ...]
  maxBins = 100,       // A1..A100, B1..B100
  capacity = 10        // місткість кожної ячейки
} = {}) {
  const ops = [];
  for (const L of letters) {
    for (let i = 1; i <= maxBins; i++) {
      const code = `${L}${i}`;
      ops.push({
        updateOne: {
          filter: { code },
          update: {
            $setOnInsert: {
              section: L,
              bin: code,
              code,
              capacity,
              occupied: 0,
              active: true
            }
          },
          upsert: true
        }
      });
    }
  }
  if (!ops.length) return { upsertedCount: 0, matchedCount: 0, modifiedCount: 0 };
  const res = await Section.bulkWrite(ops);
  return {
    upsertedCount: res.upsertedCount || 0,
    matchedCount: res.matchedCount || 0,
    modifiedCount: res.modifiedCount || 0
  };
}

module.exports = { ensureSections };