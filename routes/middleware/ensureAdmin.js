// routes/middleware/ensureAdmin.js
function isAuthenticated(req) {
    return (req.isAuthenticated && req.isAuthenticated()) || !!req.user;
  }
  
  module.exports = function ensureAdmin(req, res, next) {
    // Не залогінений → редірект на логін із поверненням
    if (!isAuthenticated(req)) {
      const nextUrl = encodeURIComponent(req.originalUrl || '/');
      return res.redirect(`/login?next=${nextUrl}`);
    }
  
    // Є користувач, але не адмін → 403 EJS
    const role = req.user?.role || (req.user?.isAdmin ? 'admin' : 'user');
    const isAdmin = role === 'admin' || req.user?.isAdmin === true;
  
    if (!isAdmin) {
      res.status(403);
      if (req.accepts('html')) {
        return res.render('errors/403', { role });
      }
      return res.json({ error: 'forbidden' });
    }
  
    // Адмін → пропускаємо
    return next();
  };