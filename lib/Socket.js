// lib/Socket.js
// Універсальний шім під старі імпорти: require('../lib/Socket')
// Після ініціалізації у server.js можна робити: Socket.emit(...), Socket.to(...).emit(...), Socket.of('/ns')...

let _io = null;

// Встановити інстанс socket.io.Server
function setIO(ioInstance) { _io = ioInstance; }

// Отримати інстанс (якщо треба)
function getIO() { return _io; }

// Безпечний емульований namespace/room, щоб нічого не падало до ініціалізації
const _dummy = {
  emit: () => {},
  to: () => _dummy,
  in: () => _dummy,
  of: () => _dummy,
  on: () => {},
};

// Глобальна емісія
function emit(event, payload) {
  try { (_io || _dummy).emit(event, payload); } catch {}
}

// Емісія в кімнату
function to(room) {
  try { return (_io || _dummy).to(String(room)); } catch { return _dummy; }
}

// Отримати namespace
function of(ns) {
  try { return (_io || _dummy).of(String(ns)); } catch { return _dummy; }
}

// Для зворотної сумісності, якщо десь викликають Socket.get()
function get() { return getIO(); }

module.exports = { setIO, getIO, emit, to, of, get };
