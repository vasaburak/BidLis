module.exports = function paymentReceiptTemplate({ lot, user }) {
  const b = lot.paymentBreakdown;

  return `
  <div style="font-family: Arial, sans-serif; max-width: 640px; margin: auto; padding: 20px; color: #333;">
    <h2 style="color:#003366;">BidLis – Potwierdzenie płatności</h2>

    <p>Dziękujemy za dokonanie płatności w serwisie <strong>BidLis</strong>.</p>

    <hr />

    <p><strong>Numer licytacji:</strong> ${lot.lotNumber}</p>
    <p><strong>Tytuł:</strong> ${lot.title}</p>
    <p><strong>Data płatności:</strong> ${new Date(lot.paidAt).toLocaleString('pl-PL')}</p>
    <p><strong>Status:</strong> <span style="color:green;"><strong>OPŁACONE</strong></span></p>

    <hr />

    <h3>Szczegóły płatności</h3>

    <table width="100%" cellpadding="8" cellspacing="0" style="border-collapse: collapse;">
      <tr>
        <td>Wygrana licytacja</td>
        <td align="right">${b.price.toFixed(2)} zł</td>
      </tr>
      <tr>
        <td>Prowizja</td>
        <td align="right">${b.commission.toFixed(2)} zł</td>
      </tr>
      <tr>
        <td>Opłata serwisowa</td>
        <td align="right">${b.serviceFee.toFixed(2)} zł</td>
      </tr>
      ${b.debt > 0 ? `
      <tr>
        <td>Zadłużenie</td>
        <td align="right">${b.debt.toFixed(2)} zł</td>
      </tr>` : ''}
      <tr>
        <td>Dostawa</td>
        <td align="right">${b.delivery.toFixed(2)} zł</td>
      </tr>
      <tr style="border-top:2px solid #000;">
        <td><strong>Razem do zapłaty</strong></td>
        <td align="right"><strong>${b.total.toFixed(2)} zł</strong></td>
      </tr>
    </table>

    <hr />

    <p>
      Kupujący:<br/>
      ${user.name || ''}<br/>
      ${user.email}
    </p>

    <p style="font-size:12px; color:#777;">
      To potwierdzenie płatności nie jest fakturą VAT.
    </p>

    <p style="margin-top:30px;">
      Pozdrawiamy,<br/>
      <strong>Zespół BidLis</strong>
    </p>
  </div>
  `;
};

