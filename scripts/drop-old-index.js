// scripts/drop-old-index.js
const mongoose = require('mongoose');
require('dotenv').config();

// підключи свою модель (щоб знати точну назву колекції)
const QueueTicket = require('../models/QueueTicket');

async function main() {
  const uri = process.env.MONGODB_URI || 'mongodb://localhost:27017/bidlis';
  await mongoose.connect(uri);

  // Назва колекції з моделі
  const coll = mongoose.connection.collection('queuetickets');

  // Подивитись актуальні індекси
  const idx = await coll.indexes();
  console.log('Current indexes:', idx);

  // Якщо існує старий унікальний індекс по invoice+day — дропнемо
  try {
    await coll.dropIndex('invoice_1_day_1');
    console.log('Dropped index invoice_1_day_1');
  } catch (e) {
    console.warn('Nothing to drop or different name:', e.message);
  }

  // Синхронізувати індекси за актуальною схемою
  await QueueTicket.syncIndexes();
  console.log('syncIndexes() done');

  await mongoose.disconnect();
}

main().catch(e => { console.error(e); process.exit(1); });
