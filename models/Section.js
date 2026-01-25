// models/Section.js
const mongoose = require('mongoose');

const SectionSchema = new mongoose.Schema({
  section: { type: String, required: true },  // "A"
  bin:     { type: String, required: true },  // "A1"
  code:    { type: String, unique: true },    // "A1" (унікальний код ячейки)
  capacity:{ type: Number, default: 10 },
  occupied:{ type: Number, default: 0 },
  active:  { type: Boolean, default: true }
}, { timestamps: true });

SectionSchema.index({ section:1, bin:1 }, { unique:true });

module.exports = mongoose.model('Section', SectionSchema);