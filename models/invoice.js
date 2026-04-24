// /models/invoice.js
const mongoose = require('mongoose');
const { Schema, Types } = mongoose; // ✅ беремо і Schema, і Types з mongoose

// ✅ оголошуємо перелік статусів, які ти використовуєш нижче
const StatusEnum = [
  'PENDING_PICK',
  'IN_PROGRESS',
  'READY_FOR_PICKUP',
  'DELIVERED',
  'CANCELED'
];

const invoiceSchema = new Schema({
  invoiceId: { type: String, required: true, unique: true },

  user: { type: Types.ObjectId, ref: 'User', required: true },
  lot:  { type: Types.ObjectId, ref: 'Lot' },
  lots: [{ type: Types.ObjectId, ref: 'Lot' }],
  paidDebts: [{ type: Types.ObjectId, ref: 'Debt' }],
  isGroupInvoice: { type: Boolean, default: false },

  status: { type: String, enum: ['paid', 'unpaid'], default: 'unpaid' },

  paymentMethod: { type: String, default: '' },
  paymentMethodType: {
    type: String,
    enum: ['blik', 'card', 'przelew', 'cash', 'other'],
    default: 'other'
  },
  paymentDetails: {
    // ⚠️ у вкладених схемах поле "type" задаємо як { type: String }
    type: {
      type: String,
      enum: ['card', 'przelew', 'blik', 'cash', 'other'],
      default: 'other'
    },
    maskedInfo:   { type: String, default: '' },
    transactionId:{ type: String, default: '' }
  },

  paymentDate: { type: Date },

  deliveryMethod: {
    type: String,
    enum: ['courier', 'pickup', 'InPost', 'DPD', 'BidLisExpress', 'GLS', 'other'],
    required: true
  },
  deliveryPrice:  { type: Number, required: true },
  shippingPrice:  { type: Number, required: true },

  deliveryDetails: {
    address:        { type: String, default: 'Brak' },
    service:        { type: String, default: 'Brak' },
    trackingNumber: { type: String, default: '' },
    price:          { type: Number, default: 0 }
  },

  // ✅ ключове поле для сканів/ручних позначок
  pickedLotIds: [{ type: Types.ObjectId, ref: 'Lot', index: true }],

  pickupStatus: { type: String, enum: StatusEnum, default: 'PENDING_PICK', index: true },

  statusHistory: [{
    status: { type: String, enum: StatusEnum },
    by:     { type: Types.ObjectId, ref: 'User' },
    note:   String,
    at:     { type: Date, default: Date.now }
  }],

  pickupCode: { type: String },

  totals: {
    bidTotal:     Number,
    auctionFee:   Number,
    lotFee:       Number,
    deliveryFee:  Number,
    tax:          Number,
    debt:         Number,
    subTotal:     Number,
    totalAmount:  Number
  }
}, { timestamps: true, strict: true });

// ✅ захист від повторної реєстрації моделі при hot-reload
module.exports = mongoose.models.Invoice || mongoose.model('Invoice', invoiceSchema);
