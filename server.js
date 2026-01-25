const app = require('./app');
const http = require('http');

// 1) HTTP-сервер поверх Express
const server = http.createServer(app);

// 2) Socket.IO
const { Server } = require('socket.io');
const io = new Server(server, {
  cors: { origin: true, credentials: true }
});

// 3) Прив’язка до шіму старих імпортів (controllers/analyticsController.js тощо)
require('./lib/Socket').setIO(io);

// 4) Неймспейс /pickup (наш реальний realtime)
const pickupRealtime = require('./realtime/pickup.io');
pickupRealtime.setupPickupIO(io);

// 5) Стартуємо ОДИН раз
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log('Server listening on', PORT);
});