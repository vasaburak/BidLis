// routes/middleware/prelaunchGuard.js
const crypto = require('crypto');

function safeEq(a, b) {
  const A = Buffer.from(String(a || ''));
  const B = Buffer.from(String(b || ''));
  if (A.length !== B.length) return false;
  return crypto.timingSafeEqual(A, B);
}

/**
 * Увімкнути сайд-лок: PRIVATE_MODE=1
 * Доступ: Basic Auth (PRELAUNCH_USER / PRELAUNCH_PASS), або allowPaths / allowIPs
 */
module.exports = function prelaunchGuard(opts = {}) {
  const {
    allowPaths = ['/healthz', '/robots.txt', '/login', '/logout', '/register'],
    allowIPs = [],
  } = opts;

  return (req, res, next) => {
    if (process.env.PRIVATE_MODE !== '1') return next();

    // дозволити whitelist URL/ IP
    if (allowPaths.some(p => req.path.startsWith(p))) return next();
    if (allowIPs.includes(req.ip) || allowIPs.includes(req.headers['x-forwarded-for'])) return next();

    // Basic Auth
    const header = req.headers.authorization || '';
    const [type, payload] = header.split(' ');
    if (type === 'Basic' && payload) {
      const [u, p] = Buffer.from(payload, 'base64').toString().split(':');
      if (safeEq(u, process.env.PRELAUNCH_USER) && safeEq(p, process.env.PRELAUNCH_PASS)) {
        return next();
      }
    }

    res.set('WWW-Authenticate', 'Basic realm="Prelaunch", charset="UTF-8"');
    return res.status(401).send('Restricted');
  };
};
