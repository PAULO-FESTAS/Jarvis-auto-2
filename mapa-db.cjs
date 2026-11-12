const { cert } = require('firebase-admin/app');
const sa = require('./firebase-service-account.json');
const URL = 'https://jarvis-bot258-default-rtdb.firebaseio.com';
const cred = cert(sa);
const mask = v => typeof v === 'string' ? v.replace(/\d/g,'#').slice(0,60)
  : typeof v === 'number' ? '#' : v && typeof v==='object'
  ? Object.fromEntries(Object.entries(v).slice(0,12).map(([k,x])=>[k,mask(x)])) : v;
(async () => {
  const { access_token: t } = await cred.getAccessToken();
  const get = async (p,q='') => (await fetch(`${URL}/${p}.json?${q}access_token=${t}`)).json();
  async function walk(p, d) {
    const keys = await get(p,'shallow=true&');
    if (!keys || typeof keys !== 'object') return;
    const ks = Object.keys(keys);
    console.log(`${'  '.repeat(d)}${p||'/'} (${ks.length} chaves)`);
    if (d >= 2) {
      const s = await get(`${p}/${ks[0]}`);
      console.log(`${'  '.repeat(d+1)}exemplo ${ks[0]}:`, JSON.stringify(mask(s)));
      return;
    }
    for (const k of ks.slice(0,8)) await walk(`${p}/${k}`.replace(/^\//,''), d+1);
  }
  await walk('', 0);
  process.exit();
})();
