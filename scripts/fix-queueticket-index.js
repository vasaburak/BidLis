const mongoose = require('mongoose');

(async () => {
  const uri = process.env.MONGO_URI || 'mongodb://localhost:27017/bidlis';
  try {
    await mongoose.connect(uri);
    const col = mongoose.connection.db.collection('queuetickets');

    try {
      await col.dropIndex('invoice_1');
      console.log('✅ Dropped index invoice_1');
    } catch (e) {
      const msg = String(e.message||'');
      if (msg.includes('not found')) console.log('ℹ️ invoice_1 not found (already removed)');
      else console.warn('dropIndex warn:', msg);
    }

    await col.createIndex({ invoice: 1, day: 1 }, { unique: true });
    await col.createIndex({ day: 1, active: 1, scannedAt: 1 });
    await col.createIndex({ user: 1, day: 1, active: 1 });
    console.log('✅ Created proper indexes');
  } catch (e) {
    console.error('❌ Error:', e);
  } finally {
    await mongoose.disconnect();
  }
})();