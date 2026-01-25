const mongoose = require('mongoose');

const inventorySchema = new mongoose.Schema({
  lot: { type: mongoose.Schema.Types.ObjectId, ref: 'Lot', required: true, index: true },
  barcode: { type: String, default: null, trim: true },
  section: { type: String, required: true }, // назва секції (якщо у тебе в Section є поле section)
  bin: { type: String, required: true },     // код комірки (напр. A12)
  status: { type: String, enum: ['stored','picked','shipped','delivered','returned'], default: 'stored' },
  notes: { type: String, default: '' }
}, { timestamps: true });

// Унікальність лише коли barcode != null
inventorySchema.index(
  { barcode: 1 },
  { unique: true, partialFilterExpression: { barcode: { $type: 'string' } } }
);

module.exports = mongoose.models.Inventory || mongoose.model('Inventory', inventorySchema);
