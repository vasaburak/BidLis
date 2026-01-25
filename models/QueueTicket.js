// models/QueueTicket.js
const mongoose = require('mongoose');

const QueueTicketSchema = new mongoose.Schema({
  user:      { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  invoice:   { type: mongoose.Schema.Types.ObjectId, ref: 'Invoice', required: true, index: true },
  day:       { type: String, required: true },   // 'YYYYMMDD' – ключ бізнес-дня
  number:    { type: Number, required: true },   // порядковий номер у черзі за день
  scannedAt: { type: Date, default: Date.now, index: true },
  active:    { type: Boolean, default: true, index: true }
}, { timestamps: true });

// ❗ ЄДИНИЙ унікальний індекс: один активний квиток на КОРИСТУВАЧА в межах ДНЯ
QueueTicketSchema.index({ user: 1, day: 1 }, { unique: true, name: 'user_1_day_1' });

// Корисні (неунікальні) індекси для черги та вибірок
QueueTicketSchema.index({ day: 1, active: 1, scannedAt: 1 }, { name: 'day_active_scannedAt' });
QueueTicketSchema.index({ user: 1, day: 1, active: 1 }, { name: 'user_day_active' });

// (неунікальний) допоміжний індекс, якщо інколи фільтруєш по інвойсу+дню
QueueTicketSchema.index({ invoice: 1, day: 1 }, { name: 'invoice_day' });

module.exports = mongoose.models.QueueTicket || mongoose.model('QueueTicket', QueueTicketSchema);