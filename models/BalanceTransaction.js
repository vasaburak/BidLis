const mongoose = require('mongoose');

const balanceTxSchema = new mongoose.Schema({
  user:   { type: mongoose.Schema.Types.ObjectId, ref: 'User', index: true, required: true },
  type:   { type: String, enum: ['topup', 'debit_debt', 'withdraw'], required: true },
  amount: { type: Number, required: true, min: 0 }, // завжди додатня величина
  currency: { type: String, default: 'PLN' },
  balanceBefore: { type: Number, required: true, min: 0 },
  balanceAfter:  { type: Number, required: true, min: 0 },

  // опційні метадані
  meta: {
    debtId: { type: mongoose.Schema.Types.ObjectId, ref: 'Debt' },
    note:   { type: String }
  }
}, { timestamps: true });

balanceTxSchema.index({ user: 1, createdAt: -1 });

const MODEL = 'BalanceTransaction';
try { mongoose.deleteModel(MODEL); } catch (_) {}
module.exports = mongoose.model(MODEL, balanceTxSchema);