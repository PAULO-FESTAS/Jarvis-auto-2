// Acrescenta às regras ATUAIS do Realtime Database o índice de "timestamp" nos comprovantes_oficiais
// (necessário à escuta por hora do bot). Não mexe em mais nada: as regras continuam abertas, porque
// o APK escreve sem autenticação.
//   node aplicar-indices.cjs           -> simulação (mostra o que mudaria)
//   node aplicar-indices.cjs --apply   -> guarda cópia das regras atuais e aplica
const fs = require('fs');
const { cert } = require('firebase-admin/app');
const sa = require('./firebase-service-account.json');
const U = 'https://jarvis-bot258-default-rtdb.firebaseio.com/.settings/rules.json';
const APPLY = process.argv.includes('--apply');

(async () => {
  const { access_token: t } = await cert(sa).getAccessToken();
  const r = await fetch(`${U}?access_token=${t}`);
  if (!r.ok) throw new Error('Não consegui ler as regras: HTTP ' + r.status);
  const texto = await r.text();
  const atuais = JSON.parse(texto.replace(/^\s*\/\/.*$/gm, ''));

  const novas = JSON.parse(JSON.stringify(atuais));
  const central = (((novas.rules ||= {}).device_pairings ||= {}).$centralCode ||= {});
  const oficiais = (central.comprovantes_oficiais ||= {});
  const indices = new Set(oficiais['.indexOn'] || []);
  indices.add('timestamp');
  oficiais['.indexOn'] = [...indices];

  if (JSON.stringify(atuais) === JSON.stringify(novas)) {
    console.log('O índice já existe. Nada a fazer.');
    process.exit();
  }
  console.log('Será acrescentado em rules.device_pairings.$centralCode.comprovantes_oficiais:');
  console.log('  ".indexOn": ["timestamp"]');

  if (!APPLY) {
    console.log('\nSimulação. Para aplicar: node aplicar-indices.cjs --apply');
    process.exit();
  }
  const copia = `rules-backup-${Date.now()}.json`;
  fs.writeFileSync(copia, texto);
  const w = await fetch(`${U}?access_token=${t}`, { method: 'PUT', body: JSON.stringify(novas, null, 2) });
  if (!w.ok) throw new Error('Falhou ao aplicar: HTTP ' + w.status + ' ' + (await w.text()));
  console.log('Aplicado. Cópia das regras anteriores em ' + copia);
  process.exit();
})().catch((e) => { console.error(e.message); process.exit(1); });
