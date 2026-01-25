// routes/middleware/isLoggedIn.js
module.exports = function isLoggedIn(req, res, next) {
  if (req.user) return next();

  const wantsHTML = req.accepts('html') && !req.xhr;

  // HTML GET → зберігаємо повернення і редіректимо на логін
  if (wantsHTML && req.method === 'GET') {
    const nextUrl = req.originalUrl || '/';
    req.session.returnTo = nextUrl;
    return res.redirect('/login?returnTo=' + encodeURIComponent(nextUrl));
  }

  // XHR/Fetch/API → 401 JSON
  if (req.xhr || req.headers['x-requested-with'] === 'XMLHttpRequest' || req.accepts('json')) {
    return res.status(401).json({ ok: false, error: 'Unauthorized' });
  }

  // Інше → просто на логін
  return res.redirect('/login');
};
