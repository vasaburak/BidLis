function generateInvoiceId(lotId) {
    const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const shortId = lotId.toString().slice(-6);
    const randomPart = Math.random().toString(36).substring(2, 10).toUpperCase();
    return `${datePart}-${shortId}-${randomPart}`;
  }
  
  module.exports = { generateInvoiceId };