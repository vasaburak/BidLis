const mongoose = require('mongoose');
const VisitSchema = new mongoose.Schema({
  sessionId: { type: String, index: true },
  userId:    { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  path:      { type: String, default: '/' },
  ip:        { type: String, default: '' },
  ua:        { type: String, default: '' }
}, { timestamps: true });

VisitSchema.index({ createdAt: -1 });
VisitSchema.index({ userId: 1, createdAt: -1 });
VisitSchema.index({ ip: 1, createdAt: -1 });
module.exports = mongoose.model('Visit', VisitSchema);