const { cert } = require('firebase-admin/app');
const sa = require('./firebase-service-account.json');
const URL = 'https://jarvis-bot258-default-rtdb.firebaseio.com';
const ts = (v, out = [], d = 0) => {
  if (typeof v === 'number' && v > 1e12 && v < 2e12) out.push(v);
  else if (v && typeof v === 'object' && d < 5) for (const x of Object.values(v)) ts(x, out, d + 1);
  return out;
};
(async () => {
  const { access_token: t } = await cert(sa).getAccessToken();
  const get = async p => (await fetch(`${URL}/${p}.json?access_token=${t}`)).json();
  const shallow = async p => (await fetch(`${URL}/${p}.json?shallow=true&access_token=${t}`)).json();
  const caminhos = ['comprovantes_oficiais','config_autosell','config_id','sim_status','vendas_pendentes','carteiras_limpas','nano','movimentos','ordens','sms_pedidos','sms_clientes','ussd_bot_users'];
  const centrais = Object.keys((await shallow('device_pairings')) || {});
  for (const c of centrais) for (const s of ['comprovantes_oficiais','numeros_recebidos_sms','vendas_pendentes']) caminhos.push(`device_pairings/${c}/${s}`);
  const f = x => x ? new Date(x).toISOString().slice(0,10) : '-';
  for (const p of caminhos) {
    const v = await get(p);
    if (!v || typeof v !== 'object') { if (!p.startsWith('device_pairings')) console.log(`${p}: vazio`); continue; }
    const filhos = Object.values(v);
    const todos = ts(v).sort((a,b)=>a-b);
    const campos = filhos[0] && typeof filhos[0] === 'object' ? Object.keys(filhos[0]).slice(0,12).join(',') : '-';
    console.log(`${p}: ${filhos.length} itens | de ${f(todos[0])} a ${f(todos[todos.length-1])} | campos: ${campos}`);
  }
  process.exit();
})();
