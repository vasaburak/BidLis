/**
 * Central email sender (disabled for now)
 * All emails MUST go through this file
 */

let resendClient = null;

async function initMailer() {
  if (!process.env.RESEND_API_KEY) {
    console.warn('[MAIL] RESEND_API_KEY not set — mail disabled');
    return;
  }

  const { Resend } = require('resend');
  resendClient = new Resend(process.env.RESEND_API_KEY || process.env.pm2_RESEND_API_KEY);

  console.log('📧 Mailer initialized (Resend)');
}


async function sendEmail({ to, subject, html, attachments }) {
  if (!resendClient) {
    console.warn('[MAIL] sendEmail skipped — mailer not initialized');
    return;
  }

  try {
    const result = await resendClient.emails.send({
      from: 'BidLis <no-reply@bidlis.pl>',
      to,
      subject,
      html,
      attachments
    });

console.log('RESEND RESPONSE:', result);
console.log('📨 EMAIL SENT', {
  to,
  subject,
  id: result?.data?.id,
});


  } catch (err) {
    console.error('❌ EMAIL SEND ERROR', err);
  }
}


module.exports = {
  initMailer,
  sendEmail,
};
