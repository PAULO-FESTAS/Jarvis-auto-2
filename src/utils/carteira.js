// src/utils/carteira.js
// Tudo o que as regras da carteira precisam: ler, ajustar, saber se é admin e quem foi respondido.
// No fim: ver todas as carteiras e limpar (comandos .carteiras e .limparcarteiras).
import { ref, get, set, remove, chave, fmtMt } from "./comprovativos.js";
import { getGestao } from "./gestao.js";
import { listarGrupos, grupoPorIndice } from "./grupos.js";

const arred = (n) => Math.round(n * 100) / 100;
const limpar = (j) => String(j || "").replace(/:[0-9]+/, "");

// Lê a carteira de um membro. Devolve o registo ou null se não existir.
export async function lerCarteira(central, jid) {
  return (await get(ref(null, `carteiras/${central}/${chave(jid)}`))).val();
}

// Soma (delta > 0) ou retira (delta < 0) saldo da carteira de um membro.
// Fica registado como movimento "AJUSTE". O saldo nunca fica abaixo de zero.
// Devolve { ok: true, total } ou { erro }.
export async function ajustarCarteira(central, { jid, remoteJid, delta, por }) {
  const cRef = ref(null, `carteiras/${central}/${chave(jid)}`);
  let aplicou = false;

  const tr = await cRef.transaction((a) => {
    aplicou = false;
    // A 1ª chamada do Firebase vem sem o valor guardado (null). Para retirar saldo, devolver
    // null faz o servidor enviar o valor real e repetir (undefined cancelaria por engano).
    if (a === null && delta < 0) return null;
    const c = a
      ? { ...a }
      : { remetente: jid, remoteJid, total: 0, itens: [], criadoEm: Date.now() };
    const novo = arred((Number(c.total) || 0) + delta);
    if (novo < 0) return undefined; // cancela, nada é gravado
    aplicou = true;
    if (novo === 0) return null; // carteira vazia: apaga o registo
    c.total = novo;
    c.movimentos = [
      ...(c.movimentos || []),
      { tipo: "AJUSTE", valor: delta, por: por || null, em: Date.now() },
    ];
    c.atualizadoEm = Date.now();
    return c;
  });

  if (!tr.committed || !aplicou) {
    return { erro: "O membro não tem saldo suficiente para retirar esse valor." };
  }
  return { ok: true, total: Number(tr.snapshot.val()?.total) || 0 };
}

// Diz se `jid` é administrador do grupo no WhatsApp.
export async function ehAdminGrupo(socket, remoteJid, jid) {
  const alvo = limpar(jid);
  if (!alvo) return false;

  const meta = await socket.groupMetadata(remoteJid);
  return (meta?.participants || []).some(
    (p) =>
      (p.admin === "admin" || p.admin === "superadmin") &&
      [p.id, p.jid, p.lid, p.phoneNumber].map(limpar).includes(alvo),
  );
}

// Devolve o JID de quem escreveu a mensagem respondida (ou null se não for uma resposta).
export function jidCitado(webMessage) {
  const ctx = webMessage?.message?.extendedTextMessage?.contextInfo;
  const jid = ctx?.quotedMessage ? ctx?.participant : null;
  return jid ? limpar(jid) : null;
}

// =====================================================================
// VER TODAS AS CARTEIRAS E LIMPAR (.carteiras e .limparcarteiras)
// =====================================================================
const soNumero = (n) => String(n || "").replace(/\D/g, "").replace(/^258(?=\d{9}$)/, "");
const COPIA_DIAS = 7;
const COPIA_MS = COPIA_DIAS * 24 * 60 * 60 * 1000;

// Onde o comando atua.
//  - Grupo de vendas: só esse grupo.
//  - Grupo de gestão: o grupo nº N, ou "todos". Sem argumento: ver = todos; limpar = erro (obrigatorio).
// Devolve { alvo: null | [jid], nome } ou { erro }.
export async function escopoCarteiras(central, remoteJid, arg, { obrigatorio = false } = {}) {
  const a = String(arg || "").toLowerCase();

  if (getGestao(central) !== remoteJid) {
    if (obrigatorio && a !== "todos") {
      return { erro: "Use .limparcarteiras todos (limpa este grupo) ou responda à mensagem de um membro." };
    }
    return { alvo: [remoteJid], nome: "este grupo" };
  }

  if (!a || a === "todos") {
    if (obrigatorio && a !== "todos") return { erro: 'Indique o grupo ou "todos". Ex: .limparcarteiras 2' };
    return { alvo: null, nome: "todos os grupos" };
  }
  const g = Number(a) ? await grupoPorIndice(central, Number(a)) : null;
  if (!g) return { erro: `O grupo "${arg}" não existe. Use .grupo para ver a lista.` };
  return { alvo: [g.jid], nome: g.nome || String(arg) };
}

async function coletar(central, alvo, jidMembro = null) {
  const todas = (await get(ref(null, `carteiras/${central}`))).val() || {};
  const membro = jidMembro ? limpar(jidMembro) : null;
  return Object.entries(todas)
    .filter(([, c]) => (Number(c?.total) || 0) > 0)
    .filter(([, c]) => !alvo || alvo.includes(c.remoteJid))
    .filter(([, c]) => !membro || limpar(c.remetente) === membro)
    .map(([k, c]) => ({ k, ...c }));
}

// Descreve o membro: telefone real (o WhatsApp novo usa IDs "@lid"), com o nome se existir, e 👑 se for admin.
async function descreverMembro(socket, cache, remoteJid, jid) {
  if (!cache.has(remoteJid)) {
    let parts = [];
    try {
      parts = (await socket.groupMetadata(remoteJid))?.participants || [];
    } catch {
      /* segue sem a lista */
    }
    cache.set(remoteJid, parts);
  }
  const alvo = limpar(jid);
  const p = cache.get(remoteJid).find((x) => [x.id, x.lid, x.jid, x.phoneNumber].map(limpar).includes(alvo));
  const bruto = String(jid).endsWith("@s.whatsapp.net") ? String(jid).split("@")[0] : "";
  const tel = soNumero(String(p?.phoneNumber || p?.jid || (String(p?.id).endsWith("@s.whatsapp.net") ? p.id : bruto)).split("@")[0]);
  const nome = p?.name || p?.notify || null;
  const base = nome ? (tel ? `${nome} (${tel})` : nome) : tel || "Membro (número oculto)";
  return p?.admin ? `${base} 👑` : base;
}

// Apaga cópias de segurança com mais de 7 dias.
async function limparCopiasAntigas(central) {
  try {
    const todas = (await get(ref(null, `carteiras_limpas/${central}`))).val() || {};
    for (const [k, c] of Object.entries(todas)) {
      if ((Number(c?.expiraEm) || 0) < Date.now()) await remove(ref(null, `carteiras_limpas/${central}/${k}`));
    }
  } catch (e) {
    console.error("[carteira] erro ao apagar cópias antigas:", e);
  }
}

export async function textoCarteiras(central, socket, alvo = null) {
  await limparCopiasAntigas(central);
  const lista = await coletar(central, alvo);
  if (!lista.length) return "👛 *Nenhuma carteira com saldo.*";

  const grupos = await listarGrupos(central);
  const cache = new Map();
  const porGrupo = new Map();
  for (const c of lista) {
    if (!porGrupo.has(c.remoteJid)) porGrupo.set(c.remoteJid, []);
    porGrupo.get(c.remoteJid).push(c);
  }

  const L = ["👛 *Carteiras*"];
  let geral = 0;
  for (const [jid, cs] of porGrupo) {
    cs.sort((a, b) => b.total - a.total);
    const total = arred(cs.reduce((t, c) => t + Number(c.total), 0));
    geral += total;

    const i = grupos.findIndex((g) => g.jid === jid);
    let nome = getGestao(central) === jid ? "Administração" : grupos[i]?.nome;
    if (!nome) {
      try {
        nome = (await socket.groupMetadata(jid))?.subject;
      } catch {
        /* sem nome */
      }
    }
    L.push("", `🏷️ *${i >= 0 ? `${i + 1}. ` : ""}${nome || "Grupo sem nome"}* — ${cs.length} cliente(s), ${fmtMt(total)}`);
    for (const c of cs.slice(0, 15)) {
      L.push(`• ${await descreverMembro(socket, cache, jid, c.remetente)} — ${fmtMt(c.total)}`);
    }
    if (cs.length > 15) L.push(`… e mais ${cs.length - 15}`);
  }
  L.push("", `💰 Total: *${fmtMt(arred(geral))}* em ${lista.length} carteira(s)`);
  return L.join("\n");
}

// Apaga as carteiras do alvo (ou só a de `jidMembro`). Antes guarda uma cópia que expira em 7 dias,
// em carteiras_limpas/{central}/{data}, para recuperar o saldo se foi engano.
export async function limparCarteiras(central, { alvo = null, jidMembro = null, por = null } = {}) {
  await limparCopiasAntigas(central);
  const lista = await coletar(central, alvo, jidMembro);
  if (!lista.length) return { carteiras: 0, total: 0, expiraEm: null };

  const agora = Date.now();
  const copia = {};
  for (const c of lista) copia[c.k] = c;
  await set(ref(null, `carteiras_limpas/${central}/${agora}`), {
    por: por || null,
    em: agora,
    expiraEm: agora + COPIA_MS,
    carteiras: copia,
  });

  let total = 0;
  for (const c of lista) {
    await remove(ref(null, `carteiras/${central}/${c.k}`));
    total += Number(c.total) || 0;
  }
  return { carteiras: lista.length, total: arred(total), expiraEm: agora + COPIA_MS };
}
