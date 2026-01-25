const mongoose = require('mongoose');

(async () => {
  const uri = process.env.MONGO_URI || 'mongodb://localhost:27017/bidlis';
  try {
    await mongoose.connect(uri);
    const col = mongoose.connection.db.collection('queuetickets');
    const idx = await col.indexes();
    console.log('🔎 queuetickets indexes:\n', idx);
  } catch (e) {
    console.error(e);
  } finally {
    await mongoose.disconnect();
  }
})();