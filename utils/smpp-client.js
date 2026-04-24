const smpp = require('smpp');

const session = smpp.connect(
  {
    host: 'smpp.sms-fly.pl',
    port: 29901
  },
  () => {
    console.log('🔌 TCP connected to SMS-Fly');
  }
);

session.on('error', err => {
  console.error('❌ SMPP ERROR:', err.message);
});

session.on('close', () => {
  console.log('🔌 SMPP connection closed');
});

session.bind_transceiver(
  {
    system_id: '48572570566',
    password: 'bwyYy4km',
    interface_version: 0x34,
    addr_ton: 0,
    addr_npi: 0
  },
  pdu => {
    if (pdu.command_status !== 0) {
      console.error('❌ BIND FAILED:', pdu.command_status);
      return session.close();
    }

    console.log('✅ SMPP bind_transceiver OK');

    session.submit_sm(
      {
        source_addr_ton: 5,          // alphanumeric
        source_addr_npi: 0,
        source_addr: 'BidLis',

        dest_addr_ton: 1,            // international
        dest_addr_npi: 1,
        destination_addr: '48572570566',

        data_coding: 0,              // GSM7
        short_message: 'Test SMS SMPP BidLis'
      },
      pdu => {
        if (pdu.command_status === 0) {
          console.log('📨 SMS accepted, message_id:', pdu.message_id);
        } else {
          console.error('❌ SMS submit FAILED:', pdu.command_status);
        }

        session.close();
      }
    );
  }
);

