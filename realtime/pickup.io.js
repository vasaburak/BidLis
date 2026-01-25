// realtime/pickup.io.js
const { dayKey } = require('../services/pickup');

let _io = null;
let _ns = null;

function ensureNS() {
  if (!_io) throw new Error('pickup.io not initialized. Call setupPickupIO(server) from app.js');
  if (!_ns) {
    _ns = _io.of('/pickup');
    _ns.on('connection', (socket) => {
      try {
        // кожен підключений одразу поточного "бізнес-дня"
        const dkey = dayKey();
        socket.join(`day:${dkey}`);

        // клієнт присилає свій userId
        socket.on('user.join', ({ userId }) => {
          if (userId) socket.join(`user:${String(userId)}`);
        });

        // клієнт (сторінка замовлення) може приєднатись до конкретного інвойсу
        socket.on('invoice.join', ({ invoiceId }) => {
          if (invoiceId) socket.join(`invoice:${String(invoiceId)}`);
        });

        // опційно: працівники/адміни дивляться загальну чергу
        socket.on('staff.join', () => {
          socket.join('staff');
        });
      } catch (e) {
        // не валимо з’єднання
      }
    });
  }
  return _ns;
}

function setupPickupIO(ioInstance) {
  _io = ioInstance;
  ensureNS();
}

// ===== Емітери (використовуй у роутерах) =====
function emitToUser(userId, event, payload) {
  try { ensureNS().to(`user:${String(userId)}`).emit(event, payload); } catch {}
}
function emitToOrder(invoiceId, event, payload) {
  try {
    const room = `invoice:${String(invoiceId)}`;
    ensureNS().to(room).emit(event, payload);
    // дублюємо на користувача, якщо у payload є userId (не обов’язково)
    if (payload && payload.userId) emitToUser(payload.userId, event, payload);
  } catch {}
}
function emitToStaff(event, payload) {
  try { ensureNS().to('staff').emit(event, payload); } catch {}
}
function emitToDay(dkey, event, payload) {
  try { ensureNS().to(`day:${String(dkey)}`).emit(event, payload); } catch {}
}

module.exports = {
  setupPickupIO,
  emitToUser,
  emitToOrder,
  emitToStaff,
  emitToDay,
};