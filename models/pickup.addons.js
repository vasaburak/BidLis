
// models/pickup.addons.js
const mongoose = require('mongoose');
const Invoice  = require('./invoice');
const User     = require('./user');

const STATUSES = ['PENDING_PICK','IN_PROGRESS','READY_FOR_PICKUP','DELIVERED','CANCELED','ERROR'];

// поля для Invoice (як у тебе було)
Invoice.schema.add({
  pickupStatus: { type: String, enum: STATUSES, default: 'PENDING_PICK', index: true },
  pickupCode:   { type: String, index: true, sparse: true },
  pickedLotIds: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Lot' }],
  statusHistory: [{
    status: String,
    at:     { type: Date, default: Date.now },
    by:     { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    note:   String
  }],
  signature: { type: mongoose.Schema.Types.ObjectId, ref: 'Signature' }
});

// Ролі/права для User.
// isStaff залишаємо для старих місць, але головна роль тепер — worker/admin.
User.schema.add({
  isWorker: { type: Boolean, default: false, index: true },
  isAdmin:  { type: Boolean, default: false, index: true },
  isStaff:  { type: Boolean, default: false } // backward-compat; не обов'язково, але хай буде
});



// 🔹 Додаємо спосіб отримання замовлення (pickup/delivery) — тільки якщо поля ще нема
if (!Invoice.schema.path('deliveryMethod')) {
  Invoice.schema.add({
    deliveryMethod: { type: String, enum: ['pickup', 'delivery'], default: 'delivery', index: true }
  });
}

module.exports = { STATUSES };