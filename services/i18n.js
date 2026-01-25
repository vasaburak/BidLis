const ua = require('../i18n/ua.json');
const pl = require('../i18n/pl.json');

function t(lang, key, fallback) {
  const dict = lang === 'pl' ? pl : ua;
  return (dict && dict[key]) || fallback || key;
}

module.exports = { t };