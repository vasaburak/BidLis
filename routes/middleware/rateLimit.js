// routes/middleware/rateLimit.js
const rateLimit = require('express-rate-limit');

const smsLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 хв
  max: 5,
  message: 'Za dużo prób. Spróbuj ponownie później.'
});

module.exports = smsLimiter;