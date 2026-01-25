const mongoose = require('mongoose');

const siteSettingsSchema = new mongoose.Schema({
  // 🔒 1) Заборона ставок без доданого способу оплати
  requirePaymentMethodForBids: { type: Boolean, default: true },

  // 🔒 2) Правило балансу (мін. поріг)
  requireSufficientBalanceForBids: { type: Boolean, default: true },

  // Параметри балансу
  minBalanceForBids: { type: Number, default: 20 },     // нижче цього — не можна ставити
  topUpTargets:      { type: [Number], default: [50, 100] }, // “доповнити до 50 / 100”
  currency:          { type: String, default: 'PLN' }
}, { timestamps: true });

// singleton helper
siteSettingsSchema.statics.get = async function() {
  let doc = await this.findOne();
  if (!doc) doc = await this.create({});
  return doc;
};

const MODEL = 'SiteSettings';
try { mongoose.deleteModel(MODEL); } catch (_) {}
module.exports = mongoose.model(MODEL, siteSettingsSchema);