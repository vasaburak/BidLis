const mongoose = require('mongoose');
const path = require('path');
const fs = require('fs');
const sharp = require('sharp');

const Lot = require('../models/lot');

require('dotenv').config();

async function run() {
  await mongoose.connect(process.env.MONGO_URI);

const lots = await Lot.find({});

  console.log('🔍 Lots found:', lots.length);

for (const lot of lots) {
  let updatedImages = [];

  for (const img of lot.images) {
const filePath = path.join(process.cwd(), img.replace('/uploads', 'uploads'));

    // ❗ якщо файла нема — залишаємо як є
    if (!fs.existsSync(filePath)) {
      console.log('⚠️ Missing but kept:', img);
      updatedImages.push(img);
      continue;
    }

    const newFilename = 'opt-' + path.basename(img);
const newPath = path.join(process.cwd(), 'uploads', newFilename);
    try {
      await sharp(filePath)
        .resize(800)
        .jpeg({ quality: 70 })
        .toFile(newPath);

      updatedImages.push('/uploads/' + newFilename);

    } catch (err) {
      console.log('❌ Error:', err);
      updatedImages.push(img);
    }
  }

  lot.images = updatedImages;
  await lot.save();

  console.log('✅ Safe optimized lot:', lot._id);
}

  console.log('🔥 DONE');
  process.exit();
}

run();
