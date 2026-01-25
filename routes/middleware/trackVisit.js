const { v4: uuidv4 } = require('uuid');
const Visit = require('../../models/Visit');

module.exports = async function trackVisit(req, res, next) {
  try {
    if (!req.session) return next();
    if (!req.session.sid) req.session.sid = uuidv4();

    const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
    const doc = new Visit({
      sessionId: req.session.sid,
      userId: req.user ? req.user._id : null,
      path: (req.originalUrl || '/').split('?')[0],
      ip,
      ua: req.headers['user-agent'] || ''
    });
    doc.save().catch(()=>{});
  } catch (_) {}
  next();
};