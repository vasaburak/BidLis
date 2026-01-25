// utils/sms.js
require('dotenv').config();

async function sendVerificationCode(to, code) {
  console.log(`(TEST MODE) Kod weryfikacyjny dla ${to}: ${code}`);
  return Promise.resolve(); // не надсилаємо SMS реально
}

module.exports = sendVerificationCode;