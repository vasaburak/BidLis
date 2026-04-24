const express = require('express');
const router = express.Router();

const { sendEmail } = require('../utils/mail/mailer');

router.get('/test-mail', async (req, res) => {
  try {
    await sendEmail({
      to: 'vasi.burak131313@gmail.com',
      subject: 'BidLis – test email',
      html: '<h1>Test email works ✅</h1><p>Mailer OK</p>',
    });

    res.send('✅ Test email triggered, check logs');
  } catch (err) {
    console.error('TEST MAIL ERROR:', err);
    res.status(500).send('❌ Test email failed');
  }
});

module.exports = router;
