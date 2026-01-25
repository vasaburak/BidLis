const ejs = require('ejs');
const path = require('path');
const puppeteer = require('puppeteer');
const nodemailer = require('nodemailer');
const Invoice = require('../models/invoice');
module.exports = async function sendInvoiceToWinner(invoice) {
  try {
    if (!invoice?.user?.email) return;

    const templatePath = path.join(__dirname, '../views/pdf/invoice-template.ejs');
    const html = await ejs.renderFile(templatePath, {
      invoice,
      logoUrl: 'https://i.ibb.co/kxGynyk/bidlis-logo.png'
    });

    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    const page = await browser.newPage();
    await page.setContent(html, { waitUntil: 'networkidle0' });
    const pdfBuffer = await page.pdf({ format: 'A4' });
    await browser.close();

    const transporter = nodemailer.createTransport({
      service: 'gmail',
      auth: {
        user: 'vasylburiachynskyi012@gmail.com',
        pass: 'nwyx nkcn ocjm rmuy'
      }
    });

    const isGroup = invoice.lots?.length > 0;

    await transporter.sendMail({
      from: '"BidLis Aukcje" <vasylburiachynskyi012@gmail.com>',
      to: invoice.user.email,
      subject: isGroup
        ? `Twoja faktura grupowa (${invoice.invoiceId})`
        : `Twoja faktura za wygrany lot: ${invoice.lot.title}`,
      text: isGroup
        ? `Dziękujemy za płatność. W załączniku znajduje się faktura grupowa za ${invoice.lots.length} lotów.`
        : `Dziękujemy za płatność. W załączniku znajduje się faktura za lot "${invoice.lot.title}".`,
      attachments: [{
        filename: `faktura-${invoice.invoiceId}.pdf`,
        content: pdfBuffer
      }]
    });

    console.log(`✅ PDF wysłano до: ${invoice.user.email}`);
  } catch (err) {
    console.error('❌ Błąd wysyłki faktury:', err);
  }
};
