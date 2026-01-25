const mongoose = require('mongoose');

const auditLogSchema = new mongoose.Schema({
  type:   { type: String, required: true },    // QUEUE_JOIN, ORDER_LOCK, SCAN_ITEM_OK, ...
  user:   { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  invoice:{ type: mongoose.Schema.Types.ObjectId, ref: 'Invoice' },
  meta:   { type: Object, default: {} },
  ip:     String,
  ua:     String,
  at:     { type: Date, default: Date.now }
}, { timestamps: true });

auditLogSchema.index({ invoice: 1, at: -1 });
auditLogSchema.index({ user: 1, at: -1 });
auditLogSchema.index({ type: 1, at: -1 });

module.exports = mongoose.models.AuditLog || mongoose.model('AuditLog', auditLogSchema);