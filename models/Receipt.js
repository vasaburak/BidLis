const mongoose = require('mongoose');

const receiptSchema = new mongoose.Schema({
  lot: { type: mongoose.Schema.Types.ObjectId, ref: 'Lot', required: true },

  buyerName: String,
  buyerEmail: String,
buyerPhone: String,
lotNumber: String,
lotTitle: String,


  price: Number,
  vat: Number,
  serviceFee: Number,
  delivery: Number,
  debt: Number,
  total: Number,

  receiptNumber: String,
  issuedAt: { type: Date, default: Date.now },
receiptSent: {
  type: Boolean,
  default: false
}
,
  pdfPath: String,
  sentAt: Date
}, { timestamps: true });


module.exports = mongoose.model('Receipt', receiptSchema);
