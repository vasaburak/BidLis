const axios = require('axios');
const payuConfig = require('../config/payu.config');

let cachedToken = null;
let tokenExpiresAt = 0;

async function getPayUToken() {
  const now = Date.now();
  if (cachedToken && now < tokenExpiresAt) {
    return cachedToken;
  }

  const res = await axios.post(
    payuConfig.oauthUrl,
    new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: payuConfig.clientId,
      client_secret: payuConfig.clientSecret
    }).toString(),
    {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
    }
  );

  if (!res.data.access_token) {
    throw new Error('No access_token from PayU');
  }

  cachedToken = res.data.access_token;
  tokenExpiresAt = now + (res.data.expires_in - 60) * 1000;

  return cachedToken;
}

async function createOrder({ description, amount, email, orderId }) {
  const token = await getPayUToken();

  const res = await axios.post(
    `${payuConfig.baseUrl}/api/v2_1/orders`,
    {
      notifyUrl: payuConfig.notifyUrl,
      continueUrl: `${payuConfig.appUrl}/payment-success/${orderId}`,
      customerIp: '127.0.0.1',
      merchantPosId: payuConfig.posId,
      description,
      currencyCode: 'PLN',
      totalAmount: Math.round(amount * 100),
      buyer: { email },
      products: [
        {
          name: description,
          unitPrice: Math.round(amount * 100),
          quantity: 1
        }
      ]
    },
    {
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      maxRedirects: 0,
      validateStatus: status => status >= 200 && status < 400
    }
  );

  // 🔥 НАЙВАЖЛИВІШЕ МІСЦЕ
  const redirectUri =
    res.data?.redirectUri ||
    res.headers?.location;

  if (!redirectUri) {
    console.error('❌ PAYU RAW RESPONSE:', {
      data: res.data,
      headers: res.headers
    });
    throw new Error('No redirectUri from PayU');
  }

  return {
    orderId: res.data?.orderId,
    redirectUri
  };
}

module.exports = { createOrder };
