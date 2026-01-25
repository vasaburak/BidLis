// models/Counter.js
const mongoose = require('mongoose');

const CounterSchema = new mongoose.Schema({
  key: { type: String, required: true, unique: true, index: true }, // ← саме це поле
  seq: { type: Number, required: true, default: 0 }
}, { timestamps: true });

module.exports = mongoose.models.Counter || mongoose.model('Counter', CounterSchema);