const mongoose = require('mongoose');

const userSchema = new mongoose.Schema({
  name: String,

  // Унікальні контакти
  email: { type: String, unique: true, required: true, trim: true },
  phone: { type: String, unique: true, required: true, trim: true ,},

  // Пароль
  password: String,
  verified: { type: Boolean, default: false },

  // Ролі/прапорці (існуюче залишаємо)
  isAdmin: { type: Boolean, default: false },
  // 💰 Баланс гаманця (PLN)
  balance: { type: Number, default: 0, min: 0 },
  
  // 🔹 Нові службові стани для адмін-панелі
  isBanned: { type: Boolean, default: false, index: true },        // повний бан (не може логінитись/діяти)
  biddingBlocked: { type: Boolean, default: false, index: true },  // заборона робити ставки (перегляд сайту дозволено)
  isDeleted: { type: Boolean, default: false, index: true },       // м’яке видалення
  deletedAt: { type: Date, default: null },
  deletedSnapshot: {                                               // куди зберігаємо старі email/phone
    email: String,
    phone: String,
    name: String
  },

  // Профіль (у тебе в роутах використовується address — додаємо, щоб не падало)
  address: { type: String, default: '' },

  // Статистика/активність (опційно оновлюєш у майбутньому)
  lastLoginAt: { type: Date, default: null },
  lastBidAt: { type: Date, default: null },

  // “Білий список” активних (ручна відмітка адміном)
  whiteListedActive: { type: Boolean, default: false },

  // Посилання на лоти — залишаємо як було
  agreedLots: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Lot' }],
  favorites:  [{ type: mongoose.Schema.Types.ObjectId, ref: 'Lot' }],
  bids:       [{ type: mongoose.Schema.Types.ObjectId, ref: 'Lot' }],
  wonLots:    [{ type: mongoose.Schema.Types.ObjectId, ref: 'Lot' }],

  // Вбудовані (застарілі) борги — НЕ чіпаємо, але краще користуйся колекцією Debt
  debts: [{
    lotId: { type: mongoose.Schema.Types.ObjectId, ref: 'Lot' },
    amount: Number,
    isPaid: { type: Boolean, default: false },
    date: Date
  }],

  // Платіжні прапорці (як було)
  paymentMethodConfirmed: { type: Boolean, default: false },
  paymentMethodType: {
    type: String,
    enum: ['card', 'blik', 'przelew', ''],
    default: ''
  },
  paymentDetails: { type: Object, default: {} }
}, {
  timestamps: true // ⬅️ дуже важливо: для фільтрів “сьогодні/тиждень/місяць”
});

// Корисні індекси
userSchema.index({ createdAt: -1 });
userSchema.index({ email: 1 }, { unique: true, sparse: true });
userSchema.index({ phone: 1 }, { unique: true, sparse: true });

module.exports = mongoose.model('User', userSchema);
