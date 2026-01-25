const mongoose = require('mongoose');

const signatureSchema = new mongoose.Schema({
  invoice: { type: mongoose.Schema.Types.ObjectId, ref: 'Invoice', required: true, unique: true },
  user:    { type: mongoose.Schema.Types.ObjectId, ref: 'User',    required: true },
  image:   { type: String, required: true }, // data:image/png;base64,....
  signedAt:{ type: Date, default: Date.now },
  meta:    { ip: String, ua: String }
}, { timestamps: true });

module.exports = mongoose.models.Signature || mongoose.model('Signature', signatureSchema);