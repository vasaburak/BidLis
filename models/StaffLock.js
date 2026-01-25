const mongoose = require('mongoose');

const staffLockSchema = new mongoose.Schema({
  invoice: { type: mongoose.Schema.Types.ObjectId, ref: 'Invoice', required: true, unique: true },
  staff:   { type: mongoose.Schema.Types.ObjectId, ref: 'User',    required: true },
  expiresAt: { type: Date, required: true } // TTL
}, { timestamps: true });

staffLockSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 }); // авто-очищення
module.exports = mongoose.models.StaffLock || mongoose.model('StaffLock', staffLockSchema);