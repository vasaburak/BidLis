// scripts/seed-sections.js
const mongoose = require('mongoose');
const path = require('path');

// Підтягуємо модель Section по відносному шляху
const Section = require(path.join(__dirname, '..', 'models', 'Section'));

// !!! Вкажи свій URI, якщо немає змінної оточення
const URI = process.env.MONGO_URI || 'mongodb://localhost:27017/bidlis';

async function run(){
  try {
    await mongoose.connect(URI, {});
    console.log('Connected to DB:', URI);

    // Які літери створювати (можеш додати C,D,E…)
    const letters = ['A','B']; // розшириш пізніше: ['A','B','C','D', 'E', ...]
    const maxBins = 100;       // кількість комірок на букву
    const capacity = 10;       // місткість кожної комірки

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

    if (ops.length) {
      const res = await Section.bulkWrite(ops);
      console.log('Seed result:', {
        upserted: res.upsertedCount,
        matched: res.matchedCount,
        modified: res.modifiedCount
      });
    }

    await mongoose.disconnect();
    console.log('Done.');
  } catch (e) {
    console.error('Seed error:', e);
    process.exit(1);
  }
}

run();