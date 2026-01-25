function getDeliveryPrice(deliveryMethod, deliveryDetails = {}) {
  if (typeof deliveryDetails.price === 'number') {
    return deliveryDetails.price;
  }

  switch (deliveryMethod) {
    case 'InPost — 14.99 zł': return 14.99;
    case 'DPD — 19.99 zł': return 19.99;
    case 'GLS — 17.49 zł': return 17.49;
    case 'BidLis Express — Warszawa (20 zł, następny dzień)': return 20;
    case 'pickup':
    default: return 0;
  }
}

module.exports = { getDeliveryPrice };
