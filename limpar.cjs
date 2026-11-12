const fs = require('fs');
const { cert } = require('firebase-admin/app');
const sa = require('./firebase-service-account.json');
const U = 'https://jarvis-bot258-default-rtdb.firebaseio.com';
const APPLY = process.argv.includes('--apply');
let tok;

const url = (p, q = '') => `${U}/${p.map(encodeURIComponent).join('/')}.json?${q}access_token=${tok}`;
const get = async (p) => (await fetch(url(p))).json();
const keys = async (p) => Object.keys((await (await fetch(url(p, 'shallow=true&'))).json()) || {});
const del = async (p) => {
  const r = await fetch(url(p), { method: 'DELETE' });
  if (!r.ok) throw new Error(`${p.join('/')}: HTTP ${r.status}`);
};

const junkKey = (k) => /[{}]/.test(k);
const idReal = (id) => /^(?=[A-Z0-9_]*\d)[A-Z0-9_]{8,}$/.test(String(id || '').toUpperCase());

(async () => {
  tok = (await cert(sa).getAccessToken()).access_token;
  const alvos = [];

  // 1) raiz parada desde outubro
  for (const r of ['comprovantes_oficiais', 'vendas_pendentes', 'ussd_bot_users']) {
    if ((await keys([r])).length) alvos.push({ p: [r], m: 'raiz antiga (parada desde out/2026)' });
  }

  // 2) chaves com texto de código
  for (const raiz of ['comprovantes_usados', 'sms_pedidos', 'sms_clientes', 'pedidos_aprovados', 'carteiras']) {
    for (const k1 of await keys([raiz])) {
      if (junkKey(k1)) { alvos.push({ p: [raiz, k1], m: 'chave com texto de código' }); continue; }
      for (const k2 of await keys([raiz, k1])) {
        if (junkKey(k2)) alvos.push({ p: [raiz, k1, k2], m: 'chave com texto de código' });
      }
    }
  }

  // 3) lixo nos oficiais de cada central
  for (const c of await keys(['device_pairings'])) {
    const of = (await get(['device_pairings', c, 'comprovantes_oficiais'])) || {};
    for (const [k, v] of Object.entries(of)) {
      const id = v?.tx_id || v?.safe_key || k;
      if ((!v?.status || v.status === 'DISPONIVEL') && !idReal(id)) {
        alvos.push({ p: ['device_pairings', c, 'comprovantes_oficiais', k], m: 'SMS que não é comprovativo' });
      }
    }
  }

  const resumo = {};
  for (const a of alvos) (resumo[a.m] ||= []).push(a.p.join('/'));
  for (const [m, l] of Object.entries(resumo)) {
    console.log(`\n${m}: ${l.length}`);
    l.slice(0, 6).forEach((x) => console.log('  ' + x));
    if (l.length > 6) console.log(`  ... e mais ${l.length - 6}`);
  }
  console.log(`\nTotal: ${alvos.length} itens`);

  if (!APPLY) { console.log('\nSimulação. Nada foi apagado. Para apagar: node limpar.cjs --apply'); process.exit(); }

  const backup = {};
  for (const a of alvos) backup[a.p.join('/')] = await get(a.p);
  const f = `backup-limpeza-${Date.now()}.json`;
  fs.writeFileSync(f, JSON.stringify(backup));
  console.log(`\nBackup gravado em ${f} (contém dados reais, não compartilhe)`);

  for (const a of alvos) await del(a.p);
  console.log('Apagado.');
  process.exit();
})();
