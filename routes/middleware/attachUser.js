// routes/middleware/attachUser.js
module.exports = function attachUser(req, res, next) {
    const u = req.session && req.session.user ? req.session.user : null;
  
    if (u) {
      // Обережно визначаємо роль із різних полів
      const role =
        u.role ||
        (u.isAdmin && 'admin') ||
        (u.isManager && 'manager') ||
        (Array.isArray(u.roles) && u.roles[0]) ||
        (u.isWorker && 'worker') ||
        undefined;
  
      req.user = u;
      if (role && !req.user.role) req.user.role = role; // щоб ensureRole бачив role
      res.locals.user = req.user;                        // щоб у EJS був <%= user %>
    } else {
      res.locals.user = null;
    }
    next();
  };
