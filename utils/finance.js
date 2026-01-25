// utils/finance.js
function toNum(v){ return typeof v === 'number' ? v : 0; }

function computeFinancials({
  grossRevenue,       // сума totals.totalAmount
  deliveryRevenue,    // сума totals.deliveryFee
  invoiceCount,       // кількість інвойсів
  cogsSum = 0,        // собівартість, якщо зберігаєте (invoice.costOfGoods чи lot.purchasePrice); інакше 0
  commissionRate = 0.15,
  serviceFeePerInvoice = 2,
  profitTaxRate = 0.19,
  vatRate = 0.23,
  taxMode = 'simple'  // 'simple' | 'margin_vat'
}) {
  grossRevenue = toNum(grossRevenue);
  deliveryRevenue = toNum(deliveryRevenue);
  invoiceCount = toNum(invoiceCount);
  cogsSum = toNum(cogsSum);

  const platformCommission = grossRevenue * commissionRate;
  const serviceFee = invoiceCount * serviceFeePerInvoice;

  // «Net sales» без доставки (доставка не є виручкою магазину)
  const netSales = Math.max(0, grossRevenue - deliveryRevenue);

  // Маржа (до операційних витрат/податків)
  const marginBeforeFees = Math.max(0, netSales - cogsSum);

  // VAT на маржу (схема комісійних/вживаних товарів). Якщо ви не на маржинальній схемі — ставте taxMode='simple'
  const vatOnMargin = (taxMode === 'margin_vat')
    ? Math.max(0, marginBeforeFees * vatRate)
    : 0;

  // Операційний результат до податку на прибуток:
  const operatingProfitBeforeTax = Math.max(0, marginBeforeFees - platformCommission - serviceFee - vatOnMargin);

  // Податок на прибуток (спрощено, без урахування інших витрат/пільг)
  const profitTax = Math.max(0, operatingProfitBeforeTax * profitTaxRate);

  const netIncome = Math.max(0, operatingProfitBeforeTax - profitTax);

  return {
    platformCommission,
    serviceFee,
    vatOnMargin,
    netSales,
    marginBeforeFees,
    operatingProfitBeforeTax,
    profitTax,
    netIncome
  };
}

module.exports = { computeFinancials };