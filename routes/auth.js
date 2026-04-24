const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const fs = require('fs');
const path = require('path');
const sendVerificationCode = require('../utils/sms'); // для телефону
const User = require('../models/user'); // Підключення моделі User
const smsLimiter = require('./middleware/rateLimit');
const { sendRegistrationSuccess } = require('../utils/mail/events');

const usersFile = path.join(__dirname, '../data/users.json');
let users = require(usersFile);

function saveUsers() {
  fs.writeFileSync(usersFile, JSON.stringify(users, null, 2));
}
// ====== СТОРІНКА РЕЄСТРАЦІЇ ======
router.get('/register', (req, res) => {
  const { tempUser } = req.session;
  res.render('register', {
    name: tempUser?.name || '',
    email: tempUser?.email || '',
    phone: tempUser?.phone || '',
    error: null
  });
});
// ====== РЕЄСТРАЦІЯ ======
router.post('/register', smsLimiter, async (req, res) => {
  const { name, email, phone, password } = req.body;

  try {
    const existingUser = await User.findOne({
      $or: [{ email }, { phone }]
    });

    if (existingUser) {
      return res.render('register', {
        name, email, phone,
        error: 'Użytkownik z tym adresem e-mail lub numerem telefonu już istnieje.'
      });
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    const code = Math.floor(100000 + Math.random() * 900000).toString();
    const phoneNormalized = phone.replace(/\s+/g, '');

if (!/^\+\d{10,15}$/.test(phoneNormalized)) {
  return res.render('register', {
    name, email, phone,
    error: 'Nieprawidłowy numer telefonu (np. +48123456789)'
  });
}

    req.session.phoneVerification = {
      code,
      phone: phoneNormalized,
      expiresAt: Date.now() + 5 * 60 * 1000
    };
    
    req.session.tempUser = {
      name,
      email,
      phone: phoneNormalized,
      password: hashedPassword
    };
    req.session.lastSmsSentAt = Date.now();


await sendVerificationCode(phoneNormalized, code);
    res.render('verify-phone', { phone, error: null });
  } catch (err) {
    console.error('Błąd rejestracji:', err);
    res.render('register', {
      name, email, phone,
      error: 'Wystąpił błąd podczas rejestracji.'
    });
  }
});

router.get('/verify-phone', (req, res) => {
  const { tempUser } = req.session;
  if (!tempUser) return res.redirect('/register');
  res.render('verify-phone', { phone: tempUser.phone, error: null });
});

router.post('/verify-phone', async (req, res) => {
  
  req.session.phoneAttempts = (req.session.phoneAttempts || 0) + 1;

if (req.session.phoneAttempts > 5) {
  delete req.session.phoneVerification;
  delete req.session.tempUser;
  return res.render('register', {
    error: 'Zbyt wiele prób. Spróbuj ponownie później.'
  });
}
const { code } = req.body;
  const verification = req.session.phoneVerification;
  const tempUser = req.session.tempUser;

  if (!verification || !tempUser) {
    return res.redirect('/register');
  }

  // ⏰ код протух
  if (Date.now() > verification.expiresAt) {
    return res.render('verify-phone', {
      phone: verification.phone,
      error: 'Kod wygasł. Zarejestruj się ponownie.'
    });
  }

  // ❌ неправильний код
  if (code !== verification.code) {
    return res.render('verify-phone', {
      phone: verification.phone,
      error: 'Nieprawidłowy kod. Spróbuj ponownie.'
    });
  }

  // ✅ ВСЕ ОК — створюємо користувача
  const { name, email, phone, password } = tempUser;

  const newUser = new User({
    name,
    email,
    phone,
    password,
    verified: true
  });

  await newUser.save();
await sendRegistrationSuccess(newUser);

  // 🧹 чистимо сесію
  delete req.session.phoneVerification;
  delete req.session.tempUser;
  delete req.session.lastSmsSentAt;
  delete req.session.phoneAttempts;

  req.session.userId = newUser._id;
  req.session.user = newUser;

  const returnTo = req.session.returnTo || '/';
  delete req.session.returnTo;

  return res.redirect(returnTo);
});

router.post('/resend-code', smsLimiter, async (req, res) => {
  const user = req.session.tempUser;
  const lastSent = req.session.lastSmsSentAt || 0;
  const now = Date.now();

  if (!user || !user.phone) return res.redirect('/register');

  if (now - lastSent < 60000) {
    const secondsLeft = Math.ceil((60000 - (now - lastSent)) / 1000);
    return res.render('verify-phone', {
      phone: user.phone,
      error: `Możesz wysłać kod ponownie za ${secondsLeft} sek.`
    });
  }

  const newCode = Math.floor(100000 + Math.random() * 900000).toString();
  req.session.phoneVerification = {
    code: newCode,
    phone: user.phone,
    expiresAt: Date.now() + 5 * 60 * 1000
  };
  req.session.lastSmsSentAt = now;

  try {
    await sendVerificationCode(user.phone, newCode);
    res.render('verify-phone', { phone: user.phone, error: null });
  } catch (error) {
    console.error('Błąd ponownego wysyłania kodu:', error);
    res.render('error', {
      title: 'Błąd',
      message: 'Nie udało się ponownie wysłać kodu.',
      backTo: '/register'
    });
  }
});

router.get('/login', (req, res) => {
    // Якщо прийшли з захищеної сторінки — збережемо повернення
    if (req.query.returnTo) {
      req.session.returnTo = req.query.returnTo;
    } else if (!req.session.returnTo && req.headers.referer && !/\/login($|\?)/.test(req.headers.referer)) {
      req.session.returnTo = req.headers.referer;
    }
    res.render('login');
  });
  
router.post('/login', async (req, res) => {
  const { email, password } = req.body;

  try {
    const user = await User.findOne({ email }); // Пошук в MongoDB
    if (!user) {
      return res.
render('login', { error: 'Nie znaleziono użytkownika.', email });
    }
    const isMatch = await bcrypt.compare(password, user.password);    
    if (!isMatch) {
      return res.render('login', { error: 'Nieprawidłowe hasło.', email });
      
    }

req.session.userId = user._id;
req.session.user = user;
const returnTo = req.session.returnTo || '/';
delete req.session.returnTo;
res.redirect(returnTo);

  } catch (error) {
    console.error(error);
    res.send('Wystąpił błąd podczas logowania.');
  }
  

});


// ====== ЗАБУВ ПАРОЛЬ ======

router.get('/forgot-password', (req, res) => {
  res.render('forgot-password', { error: null, email: '' });
});

router.post('/forgot-password', async (req, res) => {
  const { email } = req.body;

  try {
    const user = await User.findOne({ email: email.toLowerCase() });

    if (!user) {
      return res.render('forgot-password', {
        error: 'Ten email nie jest zarejestrowany.',
        email
      });
    }

    const code = Math.floor(100000 + Math.random() * 900000).toString();
    req.session.resetCode = code;
    req.session.resetEmail = email.toLowerCase();

    console.log('Kod resetujący:', code);

    return res.render('verify-reset-code', {
      error: null,
      debugCode: code
    });
  } catch (err) {
    console.error('Błąd podczas resetowania hasła:', err);
    return res.render('forgot-password', {
      error: 'Wystąpił błąd. Spróbuj ponownie później.',
      email
    });
  }
});

router.get('/verify-reset-code', (req, res) => {
  res.render('verify-reset-code', {
    error: null,
    debugCode: req.session.resetCode || null
  });
});

router.post('/verify-reset-code', (req, res) => {
  const { code } = req.body;

  if (code === req.session.resetCode) {
    if (!req.session.resetEmail) {
      return res.render('verify-reset-code', {
        error: 'Sesja wygasła. Zacznij od nowa.',
        debugCode: null
      });
    }

    return res.redirect('/reset-password'); // важливо: redirect, не render
  }

  res.render('verify-reset-code', {
    error: 'Niepoprawny kod. Spróbuj ponownie.',
    debugCode: req.session.resetCode || null
  });
});


router.get('/reset-password', (req, res) => {
  if (!req.session.resetEmail) {
    return res.redirect('/forgot-password');
  }

  res.render('reset-password', { error: null });
});

router.post('/reset-password', async (req, res) => {

  const { password } = req.body;
  const email = req.session.resetEmail;

  if (!email) {
    return res.render('reset-password', {
      error: 'Sesja wygasła. Wprowadź e-mail jeszcze raz.'
    });
  }

  const user = await User.findOne({ email: email });
  if (!user) {
    return res.render('reset-password', {
      error: 'Użytkownik nie został znaleziony. Spróbuj ponownie.'
    });
  }

  user.password = await bcrypt.hash(password, 10);
  await user.save();

  delete req.session.resetCode;
  delete req.session.resetEmail;

  res.render('reset-password-success');
});

// ====== АДМІН-ПАНЕЛЬ ======
router.get('/admin/users', (req, res) => {
  if (!req.session.user || req.session.user.email !== 'admin@example.com') {
    return res.status(403).send('Brak dostępu.');
  }

  res.render('admin-users', { users });
});

router.post('/admin/delete-user', (req, res) => {
  if (!req.session.user || req.session.user.email !== 'admin@example.com') {
    return res.status(403).send('Brak dostępu.');
  }

  const { email } = req.body;
  users = users.filter((u) => u.email !== email);
  saveUsers();

  res.redirect('/admin/users');
});

router.get('/logout', (req, res) => {
  const returnTo = req.query.returnTo || '/';
  
  req.session.destroy(err => {
    if (err) {
      console.error(err);
      return res.redirect('/'); // fallback
    }
    res.redirect(returnTo);
  });
});
module.exports = router;
