// cron.js
const cron = require('node-cron');
const { checkUnpaidLotsAndApplyDebt } = require('./utils/debtChecker');


const { checkFinishedLotsAndNotifyWinners } =require('./utils/checkFinishedLots');

function initCron() {
  cron.schedule('* * * * *', async () => {
    try {
      console.log('🕐 CRON: Перевірка боргів...');
      await checkUnpaidLotsAndApplyDebt();

      console.log('🏁 CRON: Перевірка завершених лотів...');
      await checkFinishedLotsAndNotifyWinners();

    } catch (e) {
      console.error('CRON error:', e);
    }
  });

  console.log('✅ CRON запущено');
}

module.exports = { initCron };
