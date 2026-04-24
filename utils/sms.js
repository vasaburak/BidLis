const smpp = require('smpp');
const Setting = require('../models/Setting');

async function getSmppConfig() {
  const settings = await Setting.find({
    key: {
      $in: [
        'SMPP_HOST',
        'SMPP_PORT',
        'SMPP_USERNAME',
        'SMPP_PASSWORD'
      ]
    }
  }).lean();

  const map = {};
  for (const s of settings) {
    map[s.key] = s.value;
  }

  return {
    host: map.SMPP_HOST,
    port: Number(map.SMPP_PORT),
    username: map.SMPP_USERNAME,
    password: map.SMPP_PASSWORD
  };
}

async function sendVerificationCode(phone, code) {

  const cfg = await getSmppConfig();

  if (!cfg.host || !cfg.username || !cfg.password) {
    throw new Error('❌ SMPP config missing in DB');
  }

  const message = `Twój kod BidLis: ${code}`;

  return new Promise((resolve, reject) => {
    const session = smpp.connect(
      { host: cfg.host, port: cfg.port },
      () => console.log('🔌 SMPP connected')
    );

    session.on('error', err => {
      console.error('❌ SMPP ERROR:', err.message);
      reject(err);
    });

    session.bind_transceiver(
      {
        system_id: cfg.username,
        password: cfg.password,
        interface_version: 0x34,
        addr_ton: 0,
        addr_npi: 0
      },
      pdu => {
        if (pdu.command_status !== 0) {
          session.close();
          return reject(new Error('❌ SMPP bind failed'));
        }

        session.submit_sm(
          {
            source_addr_ton: 5,
            source_addr_npi: 0,
            source_addr: 'BidLis',

            dest_addr_ton: 1,
            dest_addr_npi: 1,
            destination_addr: phone.replace('+', ''),

            data_coding: 0,
            short_message: message
          },
          pdu => {
            session.close();

            if (pdu.command_status === 0) {
              console.log('📨 SMS sent SMPP, id:', pdu.message_id);
              resolve({ success: true, id: pdu.message_id });
            } else {
              reject(new Error('❌ SMPP submit failed'));
            }
          }
        );
      }
    );
  });
}

module.exports = sendVerificationCode;
