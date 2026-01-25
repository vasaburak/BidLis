// setWorker.js
const mongoose = require('mongoose');
const User = require('./models/user');

const MONGO_URI = process.env.MONGO_URI || 'mongodb://localhost:27017/bidlis'; // підстав свій

async function main() {
  const email = process.argv[2];
  if (!email) {
    console.log('Usage: node setWorker.js user@example.com');
    process.exit(1);
  }
  await mongoose.connect(MONGO_URI);
  const u = await User.findOne({ email });
  if (!u) {
    console.log('User not found:', email);
    process.exit(2);
  }
  u.isWorker = true;
  // для сумісності, якщо десь ще перевіряється isStaff:
  u.isStaff = true;
  await u.save();
  console.log('OK: set worker for', email);
  process.exit(0);
}

main().catch(e => {
  console.error(e);
  process.exit(3);
});