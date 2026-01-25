// config/analytics.js
module.exports = {
    PLATFORM_COMMISSION_RATE: parseFloat(process.env.ANALYTICS_PLATFORM_COMMISSION_RATE || '0.15'), // 15%
    SERVICE_FEE_PER_INVOICE: parseFloat(process.env.ANALYTICS_SERVICE_FEE_PER_INVOICE || '2'),       // 2 zł/інвойс
    PROFIT_TAX_RATE: parseFloat(process.env.ANALYTICS_PROFIT_TAX_RATE || '0.19'),                    // 19% (приклад CIT)
    VAT_RATE: parseFloat(process.env.ANALYTICS_VAT_RATE || '0.23'),                                   // 23% (PL)
    TAX_MODE: (process.env.ANALYTICS_TAX_MODE || 'simple')                                            // 'simple' | 'margin_vat'
  };