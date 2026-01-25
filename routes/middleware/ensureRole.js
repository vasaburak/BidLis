// routes/middleware/ensureRole.js
const isLoggedIn = require('./isLoggedIn');

function resolveRole(user) {
  if (!user) return undefined;

  // 1) Явна роль (рядок)
  if (user.role) return user.role;

  // 2) Адмін
  if (user.isAdmin === true) return 'admin';

  // 3) Масив ролей
  if (Array.isArray(user.roles) && user.roles.length) return user.roles[0];

  // 4) Новий прапорець складу
  if (user.isWorker === true) return 'worker';

  // 5) Сумісність зі старим прапорцем
  if (user.isStaff === true) return 'worker';

  // 6) Інші варіанти, якщо є
  if (user.isManager === true) return 'manager';

  return undefined;
}

module.exports = function ensureRole(...allowedRoles) {
  return [
    isLoggedIn,
    (req, res, next) => {
      const role = resolveRole(req.user);

      // прокидуємо роль у req.user, щоб було видно у в'юшках
      if (req.user && !req.user.role && role) req.user.role = role;

      if (!allowedRoles.length) return next();          // якщо список порожній — пропускаємо
      if (role && allowedRoles.includes(role)) return next();

      // 403 у HTML або JSON
      if (req.accepts('html')) return res.status(403).render('errors/403', { role: role || 'unknown' });
      return res.status(403).json({ ok: false, error: 'Forbidden', role: role || null });
    }
  ];
};