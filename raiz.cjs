const { cert } = require('firebase-admin/app');
const sa = require('./firebase-service-account.json');
(async () => {
  const { access_token: t } = await cert(sa).getAccessToken();
  const r = await fetch(`https://jarvis-bot258-default-rtdb.firebaseio.com/.json?shallow=true&access_token=${t}`);
  console.log(Object.keys(await r.json()).join('\n'));
  process.exit();
})();
