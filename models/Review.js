// models/Review.js
const mongoose = require('mongoose');

const ReviewSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    userName: { type: String, required: true },
    rating: { type: Number, min: 1, max: 5, required: true },
    text: { type: String, trim: true, required: true, maxlength: 2000 },
    photoUrl: { type: String, default: null },
    status: { type: String, enum: ['pending', 'approved', 'rejected'], default: 'approved' },
    isEdited: { type: Boolean, default: false },
    editedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    editedAt: { type: Date, default: null }
  },
  { timestamps: true }
);

// ВАЖЛИВО: використовуй module.exports (НЕ exports = ...)
// 3-й аргумент фіксує ім'я колекції 'reviews'
module.exports = mongoose.model('Review', ReviewSchema, 'reviews');