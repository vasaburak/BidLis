require('dotenv').config({ path: '.env.local' });
const { initMailer } = require('./utils/mail/mailer');
initMailer();


const express = require('express');
const mongoose = require('mongoose');
const session = require('express-session');
const path = require('path');
const crypto = require('crypto'); // [ADD] для безпечних порівнянь у приватному режимі

const attachUser = require('./routes/middleware/attachUser');
const trackVisit = require('./routes/middleware/trackVisit');

const authRoutes = require('./routes/auth');
const adminLotsRoutes = require('./routes/adminLots');
const lotsRoutes = require('./routes/lots');
const Lot = require('./models/lot');

const { ensureSections } = require('./utils/ensureSections');
console.log('[debug] typeof ensureSections =', typeof ensureSections);
const { initCron } = require('./cron');

// [CHANGE] Використовуємо ENV, але залишаємо твій fallback, щоб нічого не впало
const MONGO_URI = process.env.MONGO_URI || 'mongodb+srv://12345DFcz:12345DFcz@bidlis.z3pmwks.mongodb.net/bidlis?retryWrites=true&w=majority';

const User = require('./models/user');
const agreementsRouter = require('./routes/agreements');
require('./models/pickup.addons');


const paymentsRoutes = require('./routes/payments');
const invoiceRoutes = require('./routes/invoices');
const payuRoutes = require('./routes/payu');
const reviewsRouter = require('./routes/reviews');
const managementRoutes = require('./routes/management');

const favoriteLotsRoutes = require('./routes/favoriteLots');
const searchRoutes = require('./routes/search');
const categoryRouter = require('./routes/category');
const workerIntakeRoutes = require('./routes/worker-intake');
const adminGreenRequire = require('./routes/admin-green');
const adminKlientRouter = require('./routes/adminKlient');
const staffPickupRoutes = require('./routes/staff-pickup');
const queueRoutes = require('./routes/queue');
const analyticsRoutes = require('./routes/analytics');



// [ADD] Акуратний приватний режим без додаткових пакетів (вмикається PRIVATE_MODE=1)
function timingSafeEq(a, b) {
  const A = Buffer.from(String(a || ''));
  const B = Buffer.from(String(b || ''));
  if (A.length !== B.length) return false;
  return crypto.timingSafeEqual(A, B);
}
function prelaunchGuard(req, res, next) {
  if (process.env.PRIVATE_MODE !== '1') return next();

  // дозволені шляхи без авторизації (логін/реєстрація, статичні речі для SEO/health)
// Дозволяємо логін/реєстрацію, healthcheck, robots і статику для логіну

const allowPaths = [
  '/healthz',
  '/robots.txt',
  '/stripe/webhook',
  '/stripe/create-payment',
  '/stripe/create-group-payment',
  '/login',
  '/logout',
  '/register',
  '/favicon.ico',
  '/css',
  '/js',
  '/img',
  '/images',
  '/fonts'
];

  if (allowPaths.some(p => req.path.startsWith(p))) return next();

  // дозволені IP (через ALLOW_IPS=1.2.3.4,5.6.7.8)
  const allowIPs = (process.env.ALLOW_IPS || '').split(',').map(s => s.trim()).filter(Boolean);
  const ip = req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.ip;
  if (allowIPs.includes(ip)) return next();

  // Basic Auth
  const header = req.headers.authorization || '';
  const [type, payload] = header.split(' ');
  if (type === 'Basic' && payload) {
    const [u, p] = Buffer.from(payload, 'base64').toString().split(':');
    if (timingSafeEq(u, process.env.PRELAUNCH_USER) && timingSafeEq(p, process.env.PRELAUNCH_PASS)) {
      return next();
    }
  }
  res.set('WWW-Authenticate', 'Basic realm="Prelaunch", charset="UTF-8"');
  return res.status(401).send('Restricted');
}

// 🔹 Обробка завершених лотів
async function processExpiredLots() {
  const now = new Date();

  const expiredLots = await Lot.find({
    endTime: { $lt: now },
    visibilityExpires: { $exists: false }
  });

  for (const lot of expiredLots) {
    const usersWithBids = lot.bids.map(b => b.user._id.toString());
    const usersWithFavorites = await User.find({ favorites: lot._id }).select('_id');
    const favoriteIds = usersWithFavorites.map(u => u._id.toString());
    const allRelevantUserIds = [...new Set([...usersWithBids, ...favoriteIds])];

    if (allRelevantUserIds.length > 0) {
      const visibleUntil = new Date(Date.now() + 24 * 60 * 60 * 1000);
      lot.visibilityExpires = visibleUntil;
      await lot.save();
    }
  }
}

const app = express();
// === СЕСІЇ — ПОВИННІ ЙТИ РАНІШЕ ЗА ВСЕ, ЩО ЧИТАЄ req.session ===
app.use(session({
  secret: process.env.SESSION_SECRET || 'tajny-klucz',
  name: process.env.SESSION_NAME || 'bidlis.sid',
  resave: false,
  saveUninitialized: false,
  cookie: {
    maxAge: 30 * 60 * 1000,     // 30 хв
    httpOnly: true,
    sameSite: 'lax',
    // ВАЖЛИВО: щоб локально на http://localhost cookie не губився
    // У проді за HTTPS поставиш COOKIE_SECURE=1
    secure: process.env.COOKIE_SECURE === '1'
  }
}));

const stripeWebhookRouter = require('./routes/stripe-webhook');

// ✅ 1. Stripe webhook — ПЕРШИМ
app.use('/stripe/webhook', stripeWebhookRouter);


// [ADD] якщо будемо стояти за Nginx/OVH LB — коректні secure-cookie
app.set('trust proxy', 1);

// === View engine ===
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
const expressLayouts = require('express-ejs-layouts');
app.use(expressLayouts);
app.set('layout', false); // за замовчуванням не використовувати layout

// [ADD] robots.txt: блокуємо індексацію, коли PRIVATE_MODE=1
app.get('/robots.txt', (req, res) => {
  res.type('text/plain').send(
    process.env.PRIVATE_MODE === '1'
      ? 'User-agent: *\nDisallow: /'
      : 'User-agent: *\nAllow: /'
  );
});

// [ADD] простий healthcheck
app.get('/healthz', (req, res) => {
  res.json({ ok: true, uptime: process.uptime() });
});

// [ADD] Увімкнути приватний “замок” до всіх маршрутів
app.use(prelaunchGuard);

app.use(express.json()); // [ADD] якщо будуть JSON API

// === Парсери ===
app.use(express.urlencoded({ extended: true }));

// === Трекер відвідувань ===
app.use(trackVisit);


// === Витягуємо користувача із сесії у req/res.locals ===
app.use(async (req, res, next) => {
  if (req.session.userId) {
    try {
      const user = await User.findById(req.session.userId);
      if (user) {
        req.user = user;
        res.locals.user = user;
      } else {
        req.user = null;
        res.locals.user = null;
      }
    } catch (err) {
      console.error("Session user lookup error:", err);
      req.user = null;
      res.locals.user = null;
    }
  } else {
    req.user = null;
    res.locals.user = null;
  }

  res.locals.success = req.session?.success || null;
  res.locals.error = req.session?.error || null;
  delete req.session?.success;
  delete req.session?.error;

  next();
});

// Поточний URL у шаблонах
app.use((req, res, next) => {
  res.locals.currentUrl = req.originalUrl;
  next();
});

// Запамʼятовуємо returnTo лише для HTML-сторінок
app.use((req, res, next) => {
  const ignorePaths = ['/img', '/images', '/css', '/js', '/fonts', '/favicon.ico'];
  const shouldIgnore = ignorePaths.some(p => req.path.startsWith(p));

  if (
    !req.session.userId &&
    req.method === 'GET' &&
    req.headers.accept && req.headers.accept.includes('text/html') &&
    !shouldIgnore &&
    !req.path.includes('/login') &&
    !req.path.includes('/register') &&
    !req.path.includes('/logout')
  ) {
    req.session.returnTo = req.originalUrl;
  }
  next();
});

// === Публічні статичні файли ===
app.use(express.static('public'));

// === Роути рівня аутентифікації ===
app.use('/', authRoutes);
app.use(attachUser); // якщо потрібен додатковий attach
app.use(require('./routes/test-mail'));
// === Тематичні роути ===
app.use('/agreements', agreementsRouter);
app.use('/payments', paymentsRoutes);
app.use('/payu', payuRoutes);

app.use(require('./routes/payu-notify'));
app.use('/stripe', require('./routes/stripe-pay'));

app.use('/invoices', invoiceRoutes);
app.use('/', require('./routes/user')); // як було
app.use('/favorites', favoriteLotsRoutes);
app.use(require('./routes/bid-guard'));

app.use('/', queueRoutes);             // /qr/daily, /queue/enter, /queue/my ... [FIX] лишаємо ОДИН раз
app.use('/', staffPickupRoutes);       // /staff/*                         ... [FIX] лишаємо ОДИН раз

app.use('/', categoryRouter);
app.use('/admin/klient', adminKlientRouter);
app.use('/admin', adminLotsRoutes);
app.use('/lots', lotsRoutes);
app.use('/', searchRoutes);
app.use('/reviews', reviewsRouter);
app.use('/worker', workerIntakeRoutes);

// admin green
const adminGreenRouter =
  (typeof adminGreenRequire === 'function')
    ? adminGreenRequire
    : (adminGreenRequire?.default || adminGreenRequire?.router);

if (typeof adminGreenRouter !== 'function') {
  console.error('[admin-green] Invalid export type. Expected function Router, got:', typeof adminGreenRequire);
  throw new TypeError('admin-green router is not a middleware function');
}
app.use('/admin', adminGreenRouter);
app.use('/admin/analytics', analyticsRoutes);
app.use(require('./routes/adminBiddingSettings'));
app.use(managementRoutes); // без префікса

// Юридичні сторінки
app.use('/', require('./routes/legal')); // /faq тощо

// Завантаження
app.use('/uploads', express.static(path.join(__dirname, 'uploads'), {
  immutable: true,
  maxAge: '30d'
}));

// Головна
app.get('/', async (req, res) => {

const now = new Date();

// окремо тягнемо super лоти
const superLots = await Lot.find({
  endTime: { $gt: now },
  group: 'super'
})
.sort({ createdAt: -1 })
.limit(10);

// якщо треба інші лоти — можна окремо
const lots = await Lot.find({
  endTime: { $gt: now }
})
.sort({ createdAt: -1 })
.limit(20);

res.render('index', {
  lots,
  superLots
});
});

// Unauthorized helper
app.get('/unauthorized', (req, res) => {
  const nextUrl = req.query.next || req.headers.referer || req.originalUrl || '/';
  req.session.returnTo = nextUrl;
  res.redirect('/login?returnTo=' + encodeURIComponent(nextUrl));
});

// --- Box calculator: safe resolve + assert ---
const boxCalcPath = require.resolve(path.join(__dirname, 'routes', 'box-calculator.js')); // явний .js
console.log('[box-calculator] resolved to:', boxCalcPath);
const boxCalcMod = require(boxCalcPath);
const boxCalculatorRouter =
  (typeof boxCalcMod === 'function') ? boxCalcMod
  : (boxCalcMod && (boxCalcMod.default || boxCalcMod.router));

if (typeof boxCalculatorRouter !== 'function') {
  console.error('[box-calculator] wrong export type:', typeof boxCalcMod, 'keys:', boxCalcMod && Object.keys(boxCalcMod));
  throw new TypeError('box-calculator router is not a middleware function');
}
app.use(boxCalculatorRouter); // маршрути вже з /tools/...

// === Підключення Mongo + запуск CRON і таймера тільки після конекту ===
mongoose.connect(MONGO_URI)
  .then(async () => {
    console.log('Połączono z MongoDB');

    // Ідемпотентний автопосів складу
    try {
      const cfg = {
        letters: (process.env.WAREHOUSE_LETTERS || 'A,B').split(',').map(s => s.trim()).filter(Boolean),
        maxBins: Number(process.env.WAREHOUSE_MAXBINS || 100),
        capacity: Number(process.env.WAREHOUSE_CAPACITY || 10)
      };
      const r = await ensureSections(cfg);
      console.log('[Warehouse] ensureSections:', r, cfg);
    } catch (e) {
      console.warn('[Warehouse] ensureSections failed:', e?.message || e);
    }

    // Запускаємо планувальник після успішного конекту
    initCron();

    // [FIX] Перенесено сюди, щоб не бігало до підключення до БД
    setInterval(() => {
      processExpiredLots().catch(console.error);
    }, 60000);
  })
  .catch(err => {
    console.error('Błąd połączenia z MongoDB:', err);
    // не завершуємо процес — можеш додати process.exit(1) у проді
  });

// Захисний isLoggedIn (якщо десь потрібен)
function isLoggedIn(req, res, next) {
  if (req.user) return next();
  res.redirect('/login');
}

// 404 і 500 (у самий низ, ПЕРЕД блоком "if (require.main === module)")
app.use((req, res) => {
  // Без шаблону, простий fallback — щоб нічого не падало
  if (req.accepts('html')) return res.status(404).send('404 Not Found');
  if (req.accepts('json')) return res.status(404).json({ error: 'Not Found' });
  return res.status(404).type('text').send('Not Found');
});

app.use((err, req, res, next) => {
  console.error(err);
  if (res.headersSent) return next(err);
  // Без шаблону, простий fallback
  if (req.accepts('html')) return res.status(500).send('500 Server Error');
  if (req.accepts('json')) return res.status(500).json({ error: 'Server error' });
  return res.status(500).type('text').send('Server error');
});


// Слухаємо порт тільки при прямому запуску
if (require.main === module) {
  const PORT = process.env.PORT || 3000;
  app.listen(PORT, () => {
    console.log(`Serwer uruchomiony na http://localhost:${PORT}`);
  });
}

module.exports = app;
