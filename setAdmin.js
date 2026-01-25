const mongoose = require('mongoose');
const User = require('./models/user'); // перевір шлях, якщо треба — зміни

mongoose.connect('mongodb+srv://12345DFcz:12345DFcz@bidlis.z3pmwks.mongodb.net/bidlis?retryWrites=true&w=majority', {
  useNewUrlParser: true,
  useUnifiedTopology: true
})
  .then(() => {
    return User.findByIdAndUpdate(
      '68190f75a8fb92022a257ad1', // <- ID користувача
      { isAdmin: true },
      { new: true }
    );
  })
  .then(user => {
    console.log('Роль оновлено:', user);
    mongoose.connection.close();
  })
  .catch(err => {
    console.error('Помилка:', err);
    mongoose.connection.close();
  });