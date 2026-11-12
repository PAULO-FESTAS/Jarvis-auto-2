const { cert } = require('firebase-admin/app');
(async () => {
  const { access_token: t } = await cert(require('./firebase-service-account.json')).getAccessToken();
  const r = await fetch('https://jarvis-bot258-default-rtdb.firebaseio.com/.settings/rules.json?access_token=' + t);
  console.log(await r.text());
  process.exit();
})();
