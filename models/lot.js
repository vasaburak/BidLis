const mongoose = require('mongoose');

const lotSchema = new mongoose.Schema({
  title: String,
  shortDescription: String,
  fullDescription: String,
  category: String,
  condition: String,



  sourceLink: {
    type: String,
    trim: true,
    maxlength: 500,
    validate: {
      validator: v => !v || /^https?:\/\//i.test(v),
      message: 'sourceLink must start with http:// or https://'
    }
  },

  // Публікація: за замовчуванням НЕ опубліковано (щоб intake не публікував)
  isPublished: { type: Boolean, default: false },

  startTime: { type: Date, default: null, required: false },
  endTime:   { type: Date, default: null, required: false },
  
  group: {
    type: String,
    enum: ['none', 'super', 'daily', 'premium', 'green'],
    default: 'none'
  },


  startingPrice: Number,
  minBidStep: Number,
  currentPrice: Number,
  shippingPrice: Number,
  shippingService: String,

  retailPrice: {
    type: Number,
    required: false
  },

  lotNumber: {
    type: String,
    unique: true,
    default: () => {
      const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
      let code = '';
      for (let i = 0; i < 6; i++) code += chars.charAt(Math.floor(Math.random() * chars.length));
      return 'LOT-' + code;
    }
  },

winner: {
  type: mongoose.Schema.Types.ObjectId,
  ref: 'User',
  default: null
},

winnerNotified: { type: Boolean, default: false },

// ✅ ЧИ ВЖЕ ВІДПРАВЛЕНИЙ EMAIL ПРО ВИГРАШ
winEmailSent: {
  type: Boolean,
  default: false
},

paid: { type: Boolean, default: false },

  paymentMethodType: {
    type: String,
    enum: ['blik', 'card', 'przelew', 'cash', 'other'],
    default: null
  },
  invoiceReady: { type: Boolean, default: false },
  
  orderStatus: { type: String, default: '' },

  deliveryMethod: {
    type: String,
    default: 'pickup'
  },
 
  deliveryDetails: {
    trackingNumber: String,
    fullName: String,
    address: String,
city: String,
    apt: String,
    postalCode: String,
    notes: String,
    service: String,
    price: Number
  },

  sectionDates: {
    published:                { type: Date },
    scheduled_publication:    { type: Date },
    green:                    { type: Date },
    won_awaiting_customer:    { type: Date },
    awaiting_payment_confirm: { type: Date },
    awaiting_pickup_ready:    { type: Date },
    ready_for_pickup_list:    { type: Date },
    picked_up:                { type: Date },
    awaiting_courier:         { type: Date },
    in_transit:               { type: Date },
    delivered:                { type: Date },
    unsold:                   { type: Date },
  
    // ➕ нові:
    return_unprocessed:       { type: Date },
    return_processed:         { type: Date }
  },


  groupToken: {
    type: String,
    default: null
  },
  isPrimaryInGroup: {
    type: Boolean,
    default: false
  },

  paymentStatus: {
    type: String,
    enum: ['unpaid', 'pending', 'paid', 'awaiting_admin_confirmation'],
    default: 'unpaid'
  },

  /** Старт «вікна» оплати (для повторної оплати) */
  paymentWindowStartedAt: { type: Date, default: null },

  /** Скільки днів даємо на ПОвторну оплату (якщо null — вживатимемо дефолт) */
  paymentWindowDays: { type: Number, default: null },   // ⬅️ ДОДАЛИ

  /** Лічильник повторних спроб (для аналітики/UI) */
  paymentRetryCount: { type: Number, default: 0 },

  /** Мітка сценарію */

  returnType: { type: String, default: '' },

  returnInfo: {
    state: {
      type: String,
      enum: ['unprocessed', 'processed', null],
      default: null
    },
    startedAt:   { type: Date, default: null },
    startedBy:   { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    processedAt: { type: Date, default: null },
    processedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    refundRef:   { type: String, default: '' },  // опціонально: ідентифікатор рефанду в платіжці
    note:        { type: String, default: '' }   // опціонально: службова примітка
  },

  isCollected: { type: Boolean, default: false },

  deliveryStatus: {
    type: String,
    enum: ['not_selected', 'selected'],
    default: 'not_selected'
  },

  isRestored: { type: Boolean, default: false },

  shippingSelected: { type: Boolean, default: false },
  penaltyApplied: { type: Boolean, default: false },

  debtsHistory: [{
    amount: Number,
    date: Date,
    isDebtPaid: { type: Boolean, default: false }
  }],
  
paymentBreakdown: {
  price: { type: Number, default: 0 },
  serviceFee: { type: Number, default: 0 },
  delivery: { type: Number, default: 0 },
  vat: { type: Number, default: 0 },
  debt: { type: Number, default: 0 },
  total: { type: Number, default: 0 }
},

  invoice: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Invoice',
    default: null
  },

  location: {
    city: String,
    pickup: Boolean,
    delivery: Boolean
  },

  images: [String],
// 📦 РОЗМІРИ ЛОТУ (ВАЖЛИВО)
length: { type: Number, default: null },
width: { type: Number, default: null },
height: { type: Number, default: null },

packageSize: {
  lengthCm: { type: Number, default: null },
  widthCm: { type: Number, default: null },
  heightCm: { type: Number, default: null }
},

  maxAutoBid: {
    user: {
      name: String,
      userId: mongoose.Schema.Types.ObjectId
    },
    amount: Number
  },

  proxyBids: [{
    userId: mongoose.Schema.Types.ObjectId,
    name: String,
    maxAmount: Number,
    currentBid: Number,
    date: { type: Date, default: Date.now }
  }],

  views: [{
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    ip: String,
    viewedAt: { type: Date, default: Date.now }
  }],

  viewedBy: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User'
  }],

  viewedAnonymous: [String],

  visibilityExpires: {
    type: Date,
    default: null
  },

  hideFor: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User'
  }],
  

  date: { type: Date, default: Date.now },

bids: [{
  amount: { type: Number, required: true },
  user: {
    _id: { type: mongoose.Schema.Types.ObjectId, required: true },
    name: { type: String, required: true }
  },
  date: { type: Date, default: Date.now },
  paymentDeadline: { type: Date },

  // 🔔 чи вже відправляли email "тебе перебили"
  outbidNotified: {
    type: Boolean,
    default: false
  }
}]

}, {
  timestamps: true 
});

// ── Генерація номера лота
function generateLotNumber() {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let code = '';
  for (let i = 0; i < 6; i++) code += chars.charAt(Math.floor(Math.random() * chars.length));
  return 'LOT-' + code;
}

// ── Присвоєння унікального номера перед збереженням
lotSchema.pre('save', async function(next) {
  if (!this.lotNumber) {
    let unique = false;
    while (!unique) {
      const candidate = generateLotNumber();
      const existing = await mongoose.models.Lot.findOne({ lotNumber: candidate });
      if (!existing) {
        this.lotNumber = candidate;
        unique = true;
      }
    }
  }
  next();
});

/** ─────────────────────────────────────────────────────────
 *  ВАЖЛИВО: якщо лот у "Зеленій" секції, він завжди чернетка без дат
 *  (перекриває будь-які інші дефолти/хуки)
 *  ───────────────────────────────────────────────────────── */
function enforceGreenDraft(doc) {
  if (doc && doc.group === 'green') {
    doc.isPublished = false;
    doc.startTime = null;
    doc.endTime = null;
  }
}
lotSchema.pre('validate', function(next){ enforceGreenDraft(this); next(); });
lotSchema.pre('save',      function(next){ enforceGreenDraft(this); next(); });


// Замість Map-хука — об'єктний варіант
lotSchema.pre('save', function(next) {
  if (!this.sectionDates) this.sectionDates = {};
  if (this.group === 'green' && !this.sectionDates.green) {
    this.sectionDates.green = new Date();
    this.markModified('sectionDates');
  }
  next();
});


// ── Індекси
lotSchema.index({ paid: 1, endTime: 1, winner: 1, penaltyApplied: 1 });
lotSchema.index({ group: 1, isPublished: 1, createdAt: -1 });

// Індекс по всім вкладеним полям sectionDates (працює і для діапазонів дат)
lotSchema.index({ 'sectionDates.$**': 1 }, { sparse: true });
lotSchema.index({ 'sectionDates.published': -1 });
lotSchema.index({ 'sectionDates.won_awaiting_customer': -1 });
lotSchema.index({ 'sectionDates.awaiting_payment_confirm': -1 });
lotSchema.index({ 'sectionDates.ready_for_pickup_list': -1 });
lotSchema.index({ 'sectionDates.in_transit': -1 });
lotSchema.index({ 'sectionDates.delivered': -1 });
lotSchema.index({ 'sectionDates.unsold': -1 });
// для активних
lotSchema.index({ endTime: 1, isPublished: 1, startTime: 1 });
lotSchema.index({ 'sectionDates.published': 1 }); // fallback "опубліковано"
lotSchema.index({ 'returnInfo.state': 1 }, { sparse: true });
lotSchema.index({ 'sectionDates.return_unprocessed': -1 }, { sparse: true });
lotSchema.index({ 'sectionDates.return_processed': -1 }, { sparse: true });

// додай інші, якими реально користуєшся у фільтрах

// ✅ Примусово оновлюємо модель, щоб не бралась стара схема з кешу
const MODEL_NAME = 'Lot';
try { mongoose.deleteModel(MODEL_NAME); } catch (_) {}
module.exports = mongoose.model(MODEL_NAME, lotSchema);

// (опційно, корисний рантайм-чек у деві)
if (process.env.NODE_ENV !== 'production') {
  const Lot = module.exports;

  const enumVals = Lot.schema.path('group')?.options?.enum || [];
  const endTimeReq = !!Lot.schema.path('endTime')?.options?.required;
  const hasSourceLink = !!Lot.schema.path('sourceLink');   // 👈 перевіряємо наявність поля
  if (!enumVals.includes('green') || endTimeReq === true || !hasSourceLink) {
     console.error('[FATAL] Loaded Lot schema is wrong:', { enumVals, endTimeReq });
    throw new Error('Lot schema mismatch (missing "green" or endTime required or NO sourceLink)');
   }
}
