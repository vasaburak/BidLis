// cron.js
const cron = require('node-cron');
const { checkUnpaidLotsAndApplyDebt } = require('./utils/debtChecker');

// Ініціалізація cron-задач
function initCron() {
  // Виконується щохвилини
  cron.schedule('* * * * *', async () => {
    try {
      console.log('🕐 CRON: Перевірка боргів...');
      await checkUnpaidLotsAndApplyDebt();
    } catch (e) {
      console.error('CRON error:', e);
    }
  });

  console.log('✅ CRON запущено');
}

module.exports = { initCron };