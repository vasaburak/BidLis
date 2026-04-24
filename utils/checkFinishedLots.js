console.log('🔥 checkFinishedLotsAndNotifyWinners START');
const Lot = require('../models/lot');
const User = require('../models/user');
const { sendWinnerNotification } = require('./mail/events');

async function checkFinishedLotsAndNotifyWinners() {
  const now = new Date();

  const finishedLots = await Lot.find({
    endTime: { $lt: now },
    winner: null,
    bids: { $exists: true, $not: { $size: 0 } }
  });

  for (const lot of finishedLots) {
    const winningBid = lot.bids[lot.bids.length - 1];
    if (!winningBid?.user?._id) continue;

    lot.winner = winningBid.user._id;

    lot.sectionDates = lot.sectionDates || {};
    lot.sectionDates.won_awaiting_customer = now;

    await lot.save();

    // 📨 EMAIL TYLKO RAZ
    if (!lot.winEmailSent) {
      const winnerUser = await User.findById(lot.winner);

      if (winnerUser?.email) {
        await sendWinnerNotification({
          user: winnerUser,
          lot
        });

        lot.winEmailSent = true;
        await lot.save();

        console.log('🏆 WINNER EMAIL SENT', {
          lotId: lot._id.toString(),
          email: winnerUser.email
        });
      }
    }
  }
}

module.exports = {
  checkFinishedLotsAndNotifyWinners
};
