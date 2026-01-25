const mongoose = require('mongoose');

const debtSchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  lotId: { type: mongoose.Schema.Types.ObjectId, ref: 'Lot', required: true },
  amount: { type: Number, required: true },
  isPaid: { type: Boolean, default: false },
  type: { type: String, enum: ['penalty', 'shipping', 'other'], default: 'penalty' },
  description: { type: String, default: 'Kara za nieopłacony lot' },
  isConfirmedByAdmin: { type: Boolean, default: false, index: true },
  paidAt: { type: Date, default: null },   // ⬅️ додано
  createdAt: { type: Date, default: Date.now }
}, { timestamps: true });

module.exports = mongoose.model('Debt', debtSchema);