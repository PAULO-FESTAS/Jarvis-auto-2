// src/utils/comprovativos.js
// Processo completo: comprovativo -> validação -> carteira -> pedido -> venda concluída.
import { getDatabase } from "firebase-admin/database";
import { PREFIX } from "../config.js";
import {
  initFirebase,
  enviarComando,
  escutarStatusPedido,
  resolveDeviceByNumber,
} from "../services/firebase.js";
import { registrarCompra, mensagemSucesso } from "./rankings.js";
import { getActiveDevices, getCentral } from "./centrals.js";
import { TIPOS_OPCIONAIS, autoTipoLigado } from "./autoTipos.js";
import { enviarSaldo } from "./saldo.js";
import { getConfig, setConfigPath } from "./centralConfig.js";
import { getGestao } from "./gestao.js";
import { lerTabela, salvarProduto, removerProduto } from "./produtos.js";
import { lerContas, lerSuporte } from "./contas.js";
import { reservarSim, devolverSim, devolverEnvio, aoAtualizarLimites } from "./limites.js";
import { assinarOficiais } from "./oficiaisBus.js";

// Re-exports: os comandos que já existem continuam a importar daqui.
export { lerTabela };
export const salvarItemTabela = salvarProduto;
export const removerItemTabela = removerProduto;
export {
  lerContas,
  salvarContas,
  formatarContas,
  operadoraDe,
  lerSuporte,
  salvarSuporte,
  formatarSuporte,
} from "./contas.js";
export { liberarComprovativo, destruirComprovativo, idValido } from "./recibos.js";
export { enviarSaldo } from "./saldo.js";

// Camada fina sobre o firebase-admin (a mesma conexão que o firebase.js já usa).
const db = null; // não usado, só mantém a assinatura ref(db, caminho)
export const ref = (_db, caminho) => getDatabase(initFirebase()).ref(caminho);
export const get = (r) => r.get();
export const set = (r, valor) => r.set(valor);
export const update = (r, valor) => r.update(valor);
export const remove = (r) => r.remove();
const runTransaction = (r, fn) => r.transaction(fn);
const limitToLast = (n) => ({ ultimos: n });
const query = (r, filtro) => r.limitToLast(filtro.ultimos);
const onChildAdded = (q, callback) => q.on("child_added", callback);

// ===== CONFIGURAÇÃO =====
export const CAMINHO_OFICIAIS = (c) => `device_pairings/${c}/comprovantes_oficiais`; // SMS "Recebeste" lidos pelo APK
const CAMPOS_TEXTO = ["raw_text", "rawText", "texto", "body"]; // campo com o texto do SMS
const STATUS_DISPONIVEL = "DISPONIVEL"; // comprovativo ainda não usado
export const STATUS_USADO = "USADO"; // AJUSTAR se o APK usar outro nome para "já usado"
const JANELA_MS = 10 * 60 * 1000; // espera máxima pelo SMS oficial
const NUMERO_MS = 10 * 60 * 1000; // um número enviado antes do comprovativo vale 10 min
const LIMITE_MB = 10 * 1024; // cada envio ao aparelho leva no máximo 10 GB
const TEMPO_APK_MS = 3 * 60 * 1000; // sem resposta do APK depois disto: avisa a gestão (ajuste ao tempo normal)
const ESCUTA_MS = 30 * 60 * 1000; // quanto tempo continuar a escutar o APK (permite sucesso tardio)
const FUSO = "Africa/Maputo";
const TIPOS_AUTOMATICOS = ["diario", "stock"]; // os únicos enviados ao aparelho
const BOT = "👻";
// ========================

const RX_NUM = /(?<!\d)(?:258)?(8[2-8]\d{7})(?!\d)/g;
const RX_DESTINO = /(?:para(?:\s+conta)?|\bto)\s+(?:258)?(8[2-8]\d{7})/i;
const RX_CONTEUDO = /(?:Conte[uú]do|Content)\s*:\s*(?:258)?(8[2-8]\d{7})(?!\d)/i;
const RX_RECEBIDO = /receb(?:este|eu)|received/i;
// Divisão por números, uma por linha: "846000001, 10gb"  (1 GB = 1024 MB)
const RX_DIVISAO = /(?<!\d)(?:258)?(8[2-8]\d{7})(?!\d)\s*[,;:=\-–]\s*(\d+(?:[.,]\d+)?)\s*(gb|g|mb)\b/gi;

// IDs (texto em maiúsculas): M-Pesa ("CONFIRMADO DJ39LSYN2KV" / "DIF6LKYL2NA CONFIRMED") e e-Mola ("PP261003.1047.P43149")
const RX_IDS = [
  /CONFIRMADO\s+((?=[A-Z0-9]*\d)[A-Z0-9]{8,})/g,
  /\b((?=[A-Z0-9]*\d)[A-Z0-9]{8,})\s+CONFIRMED\b/g,
  /\b(PP\d{6}\.\d{4}\.[A-Z]\d+)/g,
];
// Detalhes (valor e conta de destino) lidos do texto do cliente.
const RX_DETALHE = [
  /Confirmado\s+([A-Z0-9]+)\.\s+Transferiste\s+([\d.,]+)\s*MT.*?para\s+(\d{9,})/gis,
  /([A-Z0-9]+)\s+Confirmed\.\s+([\d.,]+)\s*MT\s+sent.*?to\s+(\d{9,})/gis,
  /ID\s+da\s+transac[aã]o\s+([A-Z0-9.]+)\.\s+Transferiste\s+([\d.,]+)\s*MT\s+para\s+conta\s+(\d{9,})/gis,
  /Transaction\s+ID\s+([A-Z0-9.]+)\.\s+You\s+transfer+ed\s+([\d.,]+)\s*MT\s+to\s+(\d{9,})/gis,
];

export const chave = (id) => String(id).replace(/[.#$\[\]\/]/g, "_");
const lerTexto = (r) => CAMPOS_TEXTO.map((c) => r?.[c]).find(Boolean) || "";
export const canalDoId = (id) => (String(id).startsWith("PP") ? "e-Mola" : "M-Pesa");
const tipoDoId = (id) => (canalDoId(id) === "e-Mola" ? "e" : "m");
const arred = (n) => Math.round(n * 100) / 100;
const semPrefixo = (n) => String(n).replace(/^258(?=\d{9}$)/, "");
const num = (s) => parseFloat(String(s).replace(/,(?=\d{3}(\D|$))/g, "").replace(",", "."));

// ---------- exigência do comprovativo oficial (.id on/off) ----------
// Central (VD) a que o grupo está vinculado, ou null se o grupo não tiver central.
const centralDe = (remoteJid) => getCentral(remoteJid)?.centralCode || null;

export async function exigeOficial(remoteJid) {
  const central = centralDe(remoteJid);
  if (!central) return true;
  return getConfig(central, "id")?.[chave(remoteJid)] !== false;
}

export async function definirExigeOficial(remoteJid, ligado) {
  const central = centralDe(remoteJid);
  if (!central) throw new Error("Este grupo não está vinculado a nenhuma central.");
  await setConfigPath(central, ["id", chave(remoteJid)], !!ligado);
 }

// ---------- formatação ----------
const milhar = (n) => String(Math.round(Number(n))).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
const fmtMb = (n) => `${milhar(n)} MB`;
export const fmtMt = (n) => `${Number(n).toFixed(2)} MT`;
const fmtGb = (mb) =>
  mb == null
    ? "?"
    : mb % 1024 === 0
      ? `${mb / 1024} GB`
      : `${Number((mb / 1024).toFixed(2))} GB`;

function dataHora(ms) {
  const partes = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: FUSO,
      day: "numeric",
      month: "numeric",
      year: "2-digit",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    })
      .formatToParts(new Date(ms))
      .map((p) => [p.type, p.value]),
  );
  return {
    data: `${partes.day}/${partes.month}/${partes.year}`,
    hora: `${partes.hour}:${partes.minute} ${partes.dayPeriod}`,
  };
}

const TIPOS = {
  diario: "Diária",
  semanal: "Semanal",
  mensal: "Mensal",
  ilimitado: "Ilimitado",
  stock: "Stock",
  saldo: "Saldo",
};
const tipoLabel = (t) => TIPOS[t] || (t ? String(t) : "—");

function linhasIds(vs) {
  const ordem = [...vs].sort((a, b) => (a.tipo === b.tipo ? 0 : a.tipo === "m" ? -1 : 1));
  const total = { m: 0, e: 0 };
  ordem.forEach((v) => total[v.tipo]++);
  const visto = { m: 0, e: 0 };
  return ordem.map((v) => {
    visto[v.tipo]++;
    const n = total[v.tipo] > 1 ? visto[v.tipo] : "";
    return `🔎 ID${v.tipo}${n}: *${v.id}*`;
  });
}

function linhasContas(vs) {
  const com = vs.filter((v) => v.account);
  if (!com.length) return [];
  if (vs.length === 1) return [`💳 Conta: *${com[0].account}*`];
  return vs.map((v, i) => (v.account ? `💳 Conta ${i + 1}: *${v.account}*` : null)).filter(Boolean);
}

const linhasNumeros = (ds) =>
  ds.length === 1
    ? [`📱 Número: *${ds[0].numero}*`]
    : ds.map((d) => `📱 Número: *${d.numero}*${d.mb ? ` — ${fmtGb(d.mb)}` : ""}`);

function linhaProduto(item) {
  if (item.megas) return `📊 Dados: *${fmtMb(item.megas)}*`;
  if (item.tipo === "saldo") return `💳 Saldo: *${item.nome}*`;
  if (item.tipo === "ilimitado") return `💎 Pacote: *${item.nome}*`;
  return `📦 Pacote: *${item.nome}*`;
}

const descricaoItem = (item) =>
  item.megas ? fmtMb(item.megas) : item.tipo === "saldo" ? `${item.nome} de saldo` : item.nome;

function msgAprovado({ info, item, valor, destinos, extras = [] }) {
  const vs = info?.vouchers || [];
  return [
    `${BOT} 🔔 *Pedido aprovado!*`,
    "",
    ...linhasIds(vs),
    ...linhasContas(vs),
    `📅 Data: *${dataHora(Date.now()).data}*`,
    `💰 Valor: *${fmtMt(valor)}*`,
    `📦 Tipo: *${tipoLabel(item.tipo)}*`,
    linhaProduto(item),
    ...linhasNumeros(destinos),
    ...extras,
    "",
    "⏳ O seu pedido foi recebido com sucesso!",
    "Aguarde enquanto o sistema realiza a transferência.",
    "Será notificado assim que estiver concluído. 🙏",
  ].join("\n");
}

const msgPedirNumero = (item, total) =>
  [
    "📱 *Aguardando o número!*",
    "",
    `💰 Valor: *${fmtMt(total)}*`,
    `📦 Pacote: *${descricaoItem(item)}*`,
    "",
    `📲 Envie apenas o número no qual pretende receber ${descricaoItem(item)}.`,
    "",
    "Vários números? Um por linha, com os GB:",
    "846000001, 10gb",
    "847000002, 20gb",
  ].join("\n");

const msgDivisaoInvalida = (linhas) =>
  ["⚠️ *Divisão inválida!*", "", ...linhas.filter((l) => l !== "")].join("\n");

// ---------- nome do grupo ----------
let socketAtual = null;
export function definirSocket(socket) {
  socketAtual = socket;
}

const nomesGrupos = new Map();
const NOME_MS = 60 * 60 * 1000;

async function nomeDoGrupo(jid) {
  const guardado = nomesGrupos.get(jid);
  if (guardado && Date.now() - guardado.em < NOME_MS) return guardado.nome;
  try {
    const nome = (await socketAtual?.groupMetadata(jid))?.subject;
    if (nome) {
      nomesGrupos.set(jid, { nome, em: Date.now() });
      return nome;
    }
  } catch {
    /* segue com o ID do grupo */
  }
  return jid;
}

export async function avisarGestao(central, enviar, remoteJid, linhas, mencoes = []) {
  console.warn("[comprovativos] aviso de vendas:", linhas.join(" | "));
  const grupo = getGestao(central);
  if (!grupo) {
    console.error(`[comprovativos] central ${central} SEM grupo de gestão: o aviso acima não foi enviado a ninguém.`);
    return null;
  }
  try {
    const origem = await nomeDoGrupo(remoteJid);
    await enviar(
      grupo,
      ["⚠️ *Aviso de vendas*", "", `🏷️ Origem: ${origem}`, ...linhas].join("\n"),
      mencoes,
    );
    return true;
  } catch (e) {
    console.error("[comprovativos] não consegui avisar o grupo de gestão:", e);
    return false;
  }
}

export async function avisarDuplicado(central, id, remoteJid, enviar) {
  let reg = null;
  try {
    reg = (await get(ref(db, `comprovantes_usados/${central}/${chave(id)}`))).val();
  } catch {
    /* segue sem detalhes */
  }
  const mencoes = [];
  const linhas = ["⚠️ *Comprovativo duplicado!*", "", `🔎 ID: *${id}*`, "❌ Esta transação já foi processada!", ""];
  if (reg?.registadoPor) {
    linhas.push(`👤 Registado por: @${String(reg.registadoPor).split("@")[0]}`);
    mencoes.push(reg.registadoPor);
  }
  if (reg?.usadoEm) {
    const t = dataHora(reg.usadoEm);
    linhas.push(`🕐 Hora: *${t.hora}* de *${t.data}*`);
  }
  linhas.push("", "📞 Caso haja algum engano, entre em contacto com o administrador.");
  await enviar(remoteJid, linhas.join("\n"), mencoes);
}

function mencionarSuporte(lista) {
  if (!lista.length) return { texto: "Administradores", jids: [] };
  return {
    texto: lista.map((m) => `@${m.numero} (${m.designacao})`).join(" "),
    jids: lista.map((m) => `${m.numero}@s.whatsapp.net`),
  };
}

// ---------- leitura de mensagens ----------
export function extrairIds(texto) {
  const t = String(texto || "").toUpperCase();
  const ids = [];
  for (const rx of RX_IDS) {
    for (const m of t.matchAll(rx)) if (!ids.includes(m[1])) ids.push(m[1]);
  }
  return ids;
}

export const extrairId = (texto) => extrairIds(texto)[0] || null;

export function extrairComprovativos(texto) {
  const t = String(texto || "");
  const lista = extrairIds(t).map((id) => ({ id, tipo: tipoDoId(id), amount: null, account: null }));
  for (const rx of RX_DETALHE) {
    for (const m of t.matchAll(rx)) {
      const id = m[1].toUpperCase().replace(/\.$/, "");
      let v = lista.find((x) => x.id === id);
      if (!v) {
        v = { id, tipo: tipoDoId(id), amount: null, account: null };
        lista.push(v);
      }
      v.amount = num(m[2]);
      v.account = semPrefixo(m[3]);
    }
  }
  return lista;
}

export function extrairDivisao(texto) {
  const lista = [];
  for (const m of String(texto || "").matchAll(RX_DIVISAO)) {
    const q = Number(m[2].replace(",", "."));
    const mb = /^mb$/i.test(m[3]) ? q : q * 1024;
    lista.push({ numero: m[1], mb: Math.round(mb) });
  }
  return lista;
}

const extrairDestino = (t) => t.match(RX_DESTINO)?.[1] || null;
const extrairConteudo = (t) => t.match(RX_CONTEUDO)?.[1] || null;

function extrairNumeros(texto, excluir) {
  const divisao = extrairDivisao(texto);
  if (divisao.length) return divisao;
  const n = [...texto.matchAll(RX_NUM)].map((m) => m[1]).find((x) => !excluir.includes(x));
  return n ? [{ numero: n, mb: null }] : null;
}

export function extrairValor(textoSms) {
  const t = String(textoSms || "");
  const m =
    t.match(/(?:receb(?:este|eu)|received)\s+(\d[\d,]*(?:\.\d+)?)\s*MT/i) ||
    t.match(/(?<![A-Za-z0-9.,])(\d[\d,]*(?:\.\d+)?)\s*MT\b/i);
  if (!m) return null;
  const n = Number(m[1].replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
}

export async function buscarRecibo(central, id) {
  const base = CAMINHO_OFICIAIS(central);
  const alvo = id.toUpperCase();

  const direto = await get(ref(db, `${base}/${chave(id)}`));
  let candidatos;
  if (direto.exists()) {
    candidatos = [[direto.key, direto.val()]];
  } else {
    const snap = await get(ref(db, base).orderByChild("timestamp").limitToLast(300));
    candidatos = Object.entries(snap.val() || {});
  }

  const achado = candidatos.find(([, r]) => {
    const texto = lerTexto(r);
    const ids = [r.tx_id, r.safe_key, r.txId]
      .filter(Boolean)
      .map((x) => String(x).toUpperCase());
    return (
      RX_RECEBIDO.test(texto) &&
      (ids.includes(alvo) || ids.includes(chave(alvo)) || texto.toUpperCase().includes(alvo))
    );
  });

  if (!achado) return null;
  const [chaveOficial, r] = achado;
  return {
    chaveOficial,
    texto: lerTexto(r),
    status: r.status || null,
    amount: r.amount_mt ?? null,
  };
}

const numerosAvulsos = new Map();
const chaveNum = (remoteJid, jid) => `${remoteJid}|${jid}`;

function guardarNumero(remoteJid, jid, destinos) {
  numerosAvulsos.set(chaveNum(remoteJid, jid), { destinos, em: Date.now() });
}

function levarNumero(remoteJid, jid) {
  const k = chaveNum(remoteJid, jid);
  const v = numerosAvulsos.get(k);
  numerosAvulsos.delete(k);
  return v && Date.now() - v.em <= NUMERO_MS ? v.destinos : null;
}

// ---------- carteira ----------
const carteiraRef = (central, jid) => ref(db, `carteiras/${central}/${chave(jid)}`);

async function creditarCarteira(central, jid, remoteJid, valor, ids) {
  let antes = 0;
  const tr = await runTransaction(carteiraRef(central, jid), (a) => {
    antes = Number(a?.total) || 0;
    const c = a ? { ...a } : { remetente: jid, remoteJid, total: 0, criadoEm: Date.now() };
    c.total = arred((Number(c.total) || 0) + valor);
    c.movimentos = [...(c.movimentos || []), { tipo: "ENTRADA", valor, ids, em: Date.now() }];
    c.atualizadoEm = Date.now();
    return c;
  });
  return { antes, saldo: Number(tr.snapshot.val()?.total) || 0 };
}

async function devolverCarteira(central, jid, remoteJid, valor) {
  await runTransaction(carteiraRef(central, jid), (a) => {
    const c = a ? { ...a } : { remetente: jid, remoteJid, total: 0, criadoEm: Date.now() };
    c.total = arred((Number(c.total) || 0) + valor);
    c.movimentos = [...(c.movimentos || []), { tipo: "ESTORNO", valor, em: Date.now() }];
    c.atualizadoEm = Date.now();
    return c;
  });
}

async function marcarIds(central, ids, patch) {
  for (const id of ids) {
    await update(ref(db, `comprovantes_usados/${central}/${chave(id)}`), patch);
  }
}

// ---------- venda concluída ----------
export async function concluirVenda(central, { jid, remoteJid, produto, enviar }) {
  let stats = null;
  try {
    stats = await registrarCompra(central, remoteJid, jid, produto);
  } catch (e) {
    console.error("[comprovativos] erro ao registrar ranking:", e);
  }
  const texto = stats
    ? mensagemSucesso(stats, jid)
    : "✅ *Transação concluída com sucesso!*\n\nObrigado pela preferência! 🙏";
  await enviar(remoteJid, texto, [jid]);
  return stats;
}

export function produtoDaTabela(item) {
  if (!item) return null;
  if (item.tipo === "saldo") {
    const qtd = parseFloat(String(item.nome).replace(/[^\d.,]/g, "").replace(",", "."));
    return Number.isFinite(qtd) ? { tipo: "saldo", qtd } : null;
  }
  if (item.tipo === "ilimitado") return { tipo: "top", nome: item.nome };
  if (item.megas) return { tipo: "mb", qtd: Number(item.megas) };
  return null;
}

// ---------- disparo automático (.autosell) ----------
export async function autosellLigado(remoteJid) {
  const central = centralDe(remoteJid);
  if (!central) return true;
  return getConfig(central, "autosell")?.[chave(remoteJid)] !== false;
}

export async function definirAutosell(remoteJid, ligado) {
  const central = centralDe(remoteJid);
  if (!central) throw new Error("Este grupo não está vinculado a nenhuma central.");
  await setConfigPath(central, ["autosell", chave(remoteJid)], !!ligado);
}

// ---------- pedidos aprovados ----------
const caminhoPedido = (central, msgId) => `pedidos_aprovados/${central}/${chave(msgId)}`;

async function moverPedido(central, msgId, de, para, extra = {}) {
  if (!msgId) return null;
  const pRef = ref(db, caminhoPedido(central, msgId));
  let mudou = false;
  const tr = await runTransaction(pRef, (a) => {
    mudou = false;
    if (a === null) return null;
    if (!de.includes(a.status)) return undefined;
    mudou = true;
    return { ...a, ...extra, status: para, atualizadoEm: Date.now() };
  });
  return tr.committed && mudou ? tr.snapshot.val() : null;
}

export async function concluirPorReacao(central, { remoteJid, msgId, enviar, por }) {
  const atual = (await get(ref(db, caminhoPedido(central, msgId)))).val();
  if (!atual || atual.remoteJid !== remoteJid) return { ok: false };

  const ped = await moverPedido(central, msgId, ["AGUARDANDO", "NA_FILA"], "CONCLUIDO_MANUAL", {
    concluidoPor: por || null,
  });
  if (!ped) return { ok: false };
  await remove(ref(db, `fila_pedidos/${central}/${chave(msgId)}`));

  await marcarIds(central, ped.ids || [], { status: "ENTREGUE" });
  if (ped.produto) {
    await concluirVenda(central, { jid: ped.jid, remoteJid, produto: ped.produto, enviar });
  } else {
    await enviar(remoteJid, "✅ *Transação concluída com sucesso!*\n\nObrigado pela preferência! 🙏", [ped.jid]);
  }
  return { ok: true };
}

const semAcento = (t) => String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const RX_ERRO_OPERADORA = /transferencia de megas nao permitida/;
const erroOperadora = (st) => RX_ERRO_OPERADORA.test(semAcento(JSON.stringify(st)));
const textoErro = (st) => String(st?.motivoErro || st?.ussdResponseText || JSON.stringify(st));

// ---------- pedido ----------
function resolverDestinos(lista, item) {
  const megas = Number(item.megas) || 0;
  if (lista.length === 1 && lista[0].mb == null) {
    return { destinos: [{ numero: lista[0].numero, mb: megas || null }] };
  }
  const exemplo = ["", "Um por linha, com os GB:", "846000001, 10gb", "847000002, 20gb"];
  if (!megas) {
    return { erro: true, linhas: ["Este pacote não permite divisão por números.", ...exemplo] };
  }
  if (lista.some((d) => d.mb == null)) {
    return { erro: true, linhas: ["Informe os GB de cada número.", ...exemplo] };
  }
  const soma = lista.reduce((t, d) => t + d.mb, 0);
  if (soma !== megas) {
    const dif = megas - soma;
    return {
      erro: true,
      linhas: [
        `📦 Pacote: ${fmtGb(megas)}`,
        `📊 Pedido: ${fmtGb(soma)}`,
        "",
        dif > 0
          ? `Faltam ${fmtGb(dif)} para completar o pacote.`
          : `Excede o pacote em ${fmtGb(-dif)}.`,
        "Envie os números novamente, com os GB corretos.",
      ],
    };
  }
  return { destinos: lista };
}

function partir(destinos) {
  const saida = [];
  for (const d of destinos) {
    let resto = d.mb;
    while (resto > LIMITE_MB) {
      saida.push({ numero: d.numero, mb: LIMITE_MB });
      resto -= LIMITE_MB;
    }
    saida.push({ numero: d.numero, mb: resto });
  }
  return saida;
}

// ---------------------------------------------------------------------------
// FILA DE PEDIDOS, NOVA TENTATIVA E RETOMADA AO LIGAR
// (este bloco entra no comprovativos.js no lugar do antigo criarPedido)
//
// Como funciona:
//  - Sem pacote em nenhum chip de nenhum aparelho do grupo -> o pedido vai para a FILA
//    (fila_pedidos/{central}/{pedido}). O cliente não recebe aviso da fila.
//  - A fila é processada sozinha: logo que um administrador atualiza megas, saldo ou limites,
//    à meia-noite (limites reiniciam) e a cada 1 minuto. Do pedido mais antigo para o mais novo.
//  - Passados 10 min na fila, a gestão é lembrada (uma vez por pedido).
//  - Se o aparelho der erro, tenta o outro SIM e depois os outros aparelhos do grupo.
//    Só depois chama a gestão.
//  - Cada envio fica gravado no pedido (pedidos_aprovados/.../envios). Ao ligar, o bot retoma
//    os pedidos que estavam em andamento.
// ---------------------------------------------------------------------------

const LEMBRETE_FILA_MS = 10 * 60 * 1000; // lembra a gestão dos pedidos parados na fila
const caminhoFila = (central, msgId) => `fila_pedidos/${central}/${chave(msgId)}`;
const marcarEnvio = (central, msgId, orderId, patch) =>
  update(ref(db, `${caminhoPedido(central, msgId)}/envios/${orderId}`), patch);

async function acharAparelho(central, num) {
  try {
    return await resolveDeviceByNumber(central, num);
  } catch {
    return null;
  }
}

// Reserva o SIM de cada bloco num dos aparelhos do grupo (por ordem de preferência).
// Devolve { ok: true, num, reservas } ou { ok: false, algumExiste, motivos }.
async function reservarTudo(central, aparelhos, lista) {
  let algumExiste = false;
  const motivos = [];

  for (const num of aparelhos) {
    let dev;
    try {
      dev = await resolveDeviceByNumber(central, num);
    } catch (e) {
      motivos.push(`Dispositivo ${num}: ${String(e.message)}`);
      continue;
    }
    if (!dev) {
      motivos.push(`Dispositivo ${num}: não encontrado`);
      continue;
    }
    algumExiste = true;

    const tentativa = [];
    let erro = null;
    for (const d of lista) {
      const r = reservarSim(central, num, d.mb);
      if (r.erro) {
        erro = r.erro;
        break;
      }
      tentativa.push({ ...r, d });
    }
    if (erro) {
      for (const x of tentativa) devolverSim(central, num, x.sim, x.d.mb);
      motivos.push(`Dispositivo ${num}: ${erro}`);
      continue;
    }

    return { ok: true, num, reservas: tentativa };
  }

  return { ok: false, algumExiste, motivos };
}

// Avisos da gestão depois de reservar: troca de chip e "restam 2 envios".
async function avisosReserva(central, enviar, remoteJid, num, reservas, comTroca = true) {
  for (const r of reservas) {
    if (comTroca && r.trocou) {
      await avisarGestao(central, enviar, remoteJid, [
        `🔁 Troca de chip no dispositivo ${num}: SIM ${r.trocou.de + 1} → SIM ${r.trocou.para + 1}`,
        `Motivo: ${r.trocou.motivo}`,
      ]);
    }
    if (r.restam === 2) {
      await avisarGestao(central, enviar, remoteJid, [
        `⚠️ Dispositivo ${num}, SIM ${r.sim + 1}: restam apenas 2 envios.`,
        `Atualize com ${PREFIX}atualizar chips ${num}`,
      ]);
    }
  }
}

// Chama a gestão para um envio manual.
async function pedirAdmin(central, ctx, d, motivo) {
  const { msgId, ids, enviar, remoteJid } = ctx;
  await moverPedido(central, msgId, ["EM_ANDAMENTO"], "AGUARDANDO");
  await avisarGestao(central, enviar, remoteJid, [
    ...(ids.length ? [`🔎 ID: ${ids.join(", ")}`] : []),
    `📱 Número: ${d.numero}`,
    `📊 Dados: ${fmtMb(d.mb)}`,
    `⚠️ Motivo: ${motivo}`,
    `Faça manualmente e reaja com ✅ ao "Pedido aprovado".`,
    "Se o APK concluir depois, o pedido conclui sozinho.",
  ]);
}

// Conclui a venda quando todos os envios do pedido estão feitos.
async function concluirSeCompleto(central, ctx) {
  const ped = (await get(ref(db, caminhoPedido(central, ctx.msgId)))).val();
  if (!ped) return;

  const envios = Object.values(ped.envios || {}).filter((e) => e.estado !== "SUBSTITUIDO");
  if (!envios.length || envios.some((e) => e.estado !== "OK")) return;

  const fechou = await moverPedido(central, ctx.msgId, ["EM_ANDAMENTO", "AGUARDANDO"], "CONCLUIDO");
  if (!fechou) return;

  await marcarIds(central, ped.ids || [], { status: "ENTREGUE" });
  const mbOk = envios.reduce((t, e) => t + (Number(e.mb) || 0), 0);
  await concluirVenda(central, {
    jid: ped.jid,
    remoteJid: ped.remoteJid,
    produto: { tipo: "mb", qtd: mbOk },
    enviar: ctx.enviar,
  });
}

async function sucesso(central, ctx, orderId) {
  await marcarEnvio(central, ctx.msgId, orderId, { estado: "OK" });
  await concluirSeCompleto(central, ctx);
}

// Tenta enviar de novo noutro SIM ou aparelho. `tentados` = lista de "aparelho:sim" já usados.
// Só chama a gestão quando não houver mais nenhuma opção.
async function reenviar(central, ctx, d, tentados, motivo, anterior) {
  for (const num of ctx.aparelhos) {
    const excluir = tentados
      .filter((t) => t.startsWith(`${num}:`))
      .map((t) => Number(t.split(":")[1]));
    if (excluir.includes(0) && excluir.includes(1)) continue;
    if (!(await acharAparelho(central, num))) continue;

    const r = reservarSim(central, num, d.mb, excluir);
    if (r.erro) continue;

    await avisosReserva(central, ctx.enviar, ctx.remoteJid, num, [{ ...r, d }], false);
    return enviarUm(central, ctx, d, num, r.sim, tentados, anterior);
  }

  return pedirAdmin(central, ctx, d, motivo);
}

// Envia UM bloco ao aparelho `num`, no SIM `sim`, e fica a escutar a resposta.
async function enviarUm(central, ctx, d, num, sim, tentados, anterior) {
  const dev = await acharAparelho(central, num);
  if (!dev) {
    devolverSim(central, num, sim, d.mb);
    return reenviar(
      central,
      ctx,
      d,
      [...tentados, `${num}:0`, `${num}:1`],
      `dispositivo ${num} não encontrado`,
      anterior,
    );
  }

  let orderId;
  try {
    orderId = await enviarComando(central, {
      targetDeviceId: dev.deviceId,
      clientePhone: d.numero,
      megasAmount: d.mb,
      valorPago: d.valor,
      ussdMethod: "*162#",
      isManual: true,
      targetSimSlot: sim,
    });
  } catch (e) {
    devolverSim(central, num, sim, d.mb);
    return reenviar(central, ctx, d, [...tentados, `${num}:${sim}`], String(e.message), anterior);
  }

  const envio = {
    numero: d.numero,
    mb: d.mb,
    valor: d.valor,
    dispositivo: num,
    sim,
    tentados,
    estado: "ENVIADO",
  };
  await marcarEnvio(central, ctx.msgId, orderId, envio);
  if (anterior) await marcarEnvio(central, ctx.msgId, anterior, { estado: "SUBSTITUIDO" });

  escutarEnvio(central, ctx, orderId, envio);
  return orderId;
}

// Escuta a resposta do APK para um envio.
function escutarEnvio(central, ctx, orderId, d) {
  const { enviar, remoteJid } = ctx;
  let avisado = false; // a gestão já foi chamada por falta de resposta
  let fim = false; // o envio já teve resultado final
  let parar = () => {};

  const timer = setTimeout(async () => {
    if (fim || avisado) return;
    avisado = true;
    try {
      await pedirAdmin(central, ctx, d, `sem resposta do APK há ${TEMPO_APK_MS / 60000} min`);
    } catch (e) {
      console.error("[comprovativos] erro no timeout:", e);
    }
  }, TEMPO_APK_MS);

  parar = escutarStatusPedido(
    central,
    orderId,
    async (st) => {
      if (fim) return;
      try {
        if (st.status === "SUCESSO" || st.status === "CONCLUIDO") {
          fim = true;
          clearTimeout(timer);
          parar();
          await sucesso(central, ctx, orderId);
        } else if (st.status === "FALHA" || st.status === "ERRO") {
          fim = true;
          clearTimeout(timer);
          parar();

          if (erroOperadora(st)) {
            // Considerado enviado, mas não conta nos limites de envio (os megas ficam descontados).
            devolverEnvio(central, d.dispositivo, d.sim);
            await avisarGestao(central, enviar, remoteJid, [
              `📱 Número: ${d.numero}`,
              `📊 Dados: ${fmtMb(d.mb)}`,
              "⚠️ Erro da operadora (considerado enviado, não conta nos limites):",
              textoErro(st),
            ]);
            await sucesso(central, ctx, orderId);
          } else if (avisado) {
            // A gestão já foi chamada antes: só devolve os megas, sem tentar de novo.
            devolverSim(central, d.dispositivo, d.sim, d.mb);
          } else {
            devolverSim(central, d.dispositivo, d.sim, d.mb);
            await marcarEnvio(central, ctx.msgId, orderId, { estado: "FALHOU" });
            await reenviar(
              central,
              ctx,
              d,
              [...(d.tentados || []), `${d.dispositivo}:${d.sim}`],
              st.motivoErro || "desconhecido",
              orderId,
            );
          }
        }
      } catch (e) {
        console.error("[comprovativos] erro ao tratar o status do pedido:", e);
      }
    },
    ESCUTA_MS,
  );
}

// Envia todos os blocos de um pedido (já com o SIM reservado em `reservas`).
async function despachar(central, ctx, num, reservas) {
  await marcarIds(central, ctx.ids, { status: "EM_ANDAMENTO", pacote: ctx.item.nome });

  const orderIds = [];
  for (const { d, sim } of reservas) {
    const id = await enviarUm(central, ctx, d, num, sim, [], null);
    if (id) orderIds.push(id);
  }
  if (orderIds.length) await marcarIds(central, ctx.ids, { pedidoId: orderIds.join(",") });
}

async function criarPedido(central, o) {
  const { remoteJid, jid, item, valor, destinos, enviar, info = null, extras = [], mencoes = [] } = o;
  const ids = (info?.vouchers || []).map((v) => v.id);
  const produto = produtoDaTabela(item);
  const aprovado = () =>
    enviar(remoteJid, msgAprovado({ info, item, valor, destinos, extras }), mencoes);

  const registar = async (enviada, status) => {
    let msgId = enviada?.key?.id;
    if (!msgId) {
      console.warn("[comprovativos] sem o id da mensagem do pedido: a reação ✅ não funciona neste pedido");
      msgId = `sem-id-${Date.now()}`;
    }
    await set(ref(db, caminhoPedido(central, msgId)), {
      jid,
      remoteJid,
      valor,
      ids,
      produto: produto || null,
      pacote: item.nome,
      status,
      criadoEm: Date.now(),
    });
    return msgId;
  };

  const manual = async (titulo, detalhes = []) => {
    let sup = { texto: "Administradores", jids: [] };
    try {
      sup = mencionarSuporte(await lerSuporte(central));
    } catch (e) {
      console.error("[comprovativos] erro ao ler o suporte:", e);
    }
    await marcarIds(central, ids, { status: "MANUAL", pacote: item.nome });
    await registar(await aprovado(), "AGUARDANDO");
    await avisarGestao(
      central,
      enviar,
      remoteJid,
      [
        `📋 ${titulo}`,
        `💰 Valor: ${fmtMt(valor)}`,
        `📦 Tipo: ${tipoLabel(item.tipo)} — ${descricaoItem(item)}`,
        ...destinos.map((d) => `📱 Número: ${d.numero}${d.mb ? ` — ${fmtGb(d.mb)}` : ""}`),
        ...detalhes,
        `👤 ${sup.texto}`,
        `Depois de atender, reaja com ✅ ao "Pedido aprovado" (ou use ${PREFIX}record).`,
      ],
      sup.jids,
    );
  };

  // ---- saldo automático (.auto saldo <aparelho> on): envia o saldo pelo *111# ----
  if (item.tipo === "saldo") {
    const qtd = produto?.qtd;
    const aparelhosSaldo = getActiveDevices(remoteJid).filter((n) => autoTipoLigado(central, n, "saldo"));
    if (
      !aparelhosSaldo.length ||
      !(await autosellLigado(remoteJid)) ||
      !(qtd > 0) ||
      destinos?.length !== 1
    ) {
      return manual("Pedido manual para atender");
    }

    const numero = destinos[0].numero;
    await marcarIds(central, ids, { status: "EM_ANDAMENTO", pacote: item.nome });
    const msgId = await registar(await aprovado(), "EM_ANDAMENTO");

    // Falhou (ou nenhum aparelho serve): passa a manual, para a gestão atender.
    const manualSaldo = async (motivo) => {
      await moverPedido(central, msgId, ["EM_ANDAMENTO"], "AGUARDANDO");
      await marcarIds(central, ids, { status: "MANUAL", pacote: item.nome });
      let sup = { texto: "Administradores", jids: [] };
      try {
        sup = mencionarSuporte(await lerSuporte(central));
      } catch (e) {
        console.error("[comprovativos] erro ao ler o suporte:", e);
      }
      await avisarGestao(
        central,
        enviar,
        remoteJid,
        [
          ...(ids.length ? [`🔎 ID: ${ids.join(", ")}`] : []),
          `💰 Valor: ${fmtMt(valor)}`,
          `💳 Saldo: ${item.nome}`,
          `📱 Número: ${numero}`,
          `⚠️ Motivo: ${motivo}`,
          `👤 ${sup.texto}`,
          `Faça manualmente e reaja com ✅ ao "Pedido aprovado".`,
        ],
        sup.jids,
      );
    };

    const concluirSaldo = async () => {
      const ped = await moverPedido(central, msgId, ["EM_ANDAMENTO", "AGUARDANDO"], "CONCLUIDO");
      if (!ped) return; // já foi concluído à mão
      await marcarIds(central, ids, { status: "ENTREGUE" });
      await concluirVenda(central, { jid, remoteJid, produto, enviar });
    };

    const motivos = [];
    for (const num of aparelhosSaldo) {
      const r = await enviarSaldo(central, {
        remoteJid,
        dispositivo: num,
        numero,
        valor: qtd,
        enviar,
        silencioso: true,
        aoConcluir: concluirSaldo,
        aoFalhar: manualSaldo,
      });
      if (r?.ok) return;
      motivos.push(r?.erro || `Dispositivo ${num}: falhou`);
    }
    return manualSaldo(motivos.join(" | "));
  }

  if (!TIPOS_AUTOMATICOS.includes(item.tipo) && !TIPOS_OPCIONAIS.includes(item.tipo)) {
    return manual("Pedido manual para atender");
  }
  if (!(await autosellLigado(remoteJid))) {
    return manual(`Disparo automático desligado (${PREFIX}autosell off)`);
  }

  const megasPacote = Number(item.megas) || 0;
  const isSms = info?.sms === true;

  const falhaGeral = async (motivo) => {
    if (!isSms) {
      await devolverCarteira(central, jid, remoteJid, valor);
    }
    await avisarGestao(central, enviar, remoteJid, [
      ...(ids.length ? [`🔎 ID: ${ids.join(", ")}`] : []),
      `💰 Valor: ${fmtMt(valor)}`,
      `⚠️ Motivo: ${motivo}`,
      ...(isSms ? [] : [`↩️ ${fmtMt(valor)} voltaram para a carteira do cliente`]),
    ]);
  };
  if (!megasPacote) {
    return TIPOS_AUTOMATICOS.includes(item.tipo)
      ? falhaGeral("pacote automático sem MB definido na tabela")
      : manual("Pacote sem MB definido na tabela (não dá para enviar sozinho)");
  }

  const doGrupo = getActiveDevices(remoteJid);
  if (!doGrupo.length) return falhaGeral("grupo sem aparelho definido (use .usarcell)");

  // Só os aparelhos do grupo com este tipo ligado (.auto <tipo> <aparelho> on)
  const numerosAparelho = doGrupo.filter((n) => autoTipoLigado(central, n, item.tipo));
  if (!numerosAparelho.length) {
    return manual(`Envio automático de ${item.tipo} desligado (${PREFIX}auto ${item.tipo} <aparelho> on)`);
  }

  const blocos = partir(destinos);
  let restoValor = valor;
  const lista = blocos.map((d, i) => {
    const ultimo = i === blocos.length - 1;
    const v = ultimo ? restoValor : arred(valor * (d.mb / megasPacote));
    restoValor = arred(restoValor - v);
    return { ...d, valor: v };
  });

  const r = await reservarTudo(central, numerosAparelho, lista);

  if (!r.ok) {
    if (!r.algumExiste) return falhaGeral(r.motivos.join("; "));

    // Sem megas, saldo ou limite em nenhum chip: o pedido vai para a fila.
    // O cliente só recebe o "Pedido aprovado" normal, sem aviso da fila.
    await marcarIds(central, ids, { status: "NA_FILA", pacote: item.nome });
    const msgId = await registar(await aprovado(), "NA_FILA");
    await set(ref(db, caminhoFila(central, msgId)), {
      msgId,
      jid,
      remoteJid,
      valor,
      ids,
      lista,
      pacote: item.nome,
      tipo: item.tipo,
      motivo: r.motivos.join(" | "),
      criadoEm: Date.now(),
    });
    return;
  }

  let msgId;
  try {
    await avisosReserva(central, enviar, remoteJid, r.num, r.reservas);
    msgId = await registar(await aprovado(), "EM_ANDAMENTO");
  } catch (e) {
    // O WhatsApp falhou antes de o pedido existir: devolve os megas que tinham sido reservados.
    for (const x of r.reservas) devolverSim(central, r.num, x.sim, x.d.mb);
    throw e;
  }
  const ctx = { msgId, jid, remoteJid, valor, ids, item, enviar, aparelhos: numerosAparelho };
  await despachar(central, ctx, r.num, r.reservas);
}

// ---------- fila ----------
const filaEmCurso = new Set();

// Tenta enviar os pedidos da fila, do mais antigo para o mais novo.
// Um pedido que ainda não cabe fica à espera e os seguintes são tentados.
export async function processarFila(central, enviar) {
  if (filaEmCurso.has(central)) return;
  filaEmCurso.add(central);
  try {
    const todos = (await get(ref(db, `fila_pedidos/${central}`))).val() || {};
    const pedidos = Object.entries(todos).sort(
      (a, b) => (a[1].criadoEm || 0) - (b[1].criadoEm || 0),
    );

    for (const [k, f] of pedidos) {
      const aparelhos = getActiveDevices(f.remoteJid).filter(
        (n) => !f.tipo || autoTipoLigado(central, n, f.tipo),
      );
      if (!aparelhos.length) continue;

      const r = await reservarTudo(central, aparelhos, f.lista || []);
      if (!r.ok) continue;

      await remove(ref(db, `fila_pedidos/${central}/${k}`));
      const andamento = await moverPedido(central, f.msgId, ["NA_FILA"], "EM_ANDAMENTO");
      if (!andamento) {
        // Foi concluído à mão enquanto esperava: desfaz a reserva.
        for (const x of r.reservas) devolverSim(central, r.num, x.sim, x.d.mb);
        continue;
      }

      await avisosReserva(central, enviar, f.remoteJid, r.num, r.reservas);
      const ctx = {
        msgId: f.msgId,
        jid: f.jid,
        remoteJid: f.remoteJid,
        valor: f.valor,
        ids: f.ids || [],
        item: { nome: f.pacote },
        enviar,
        aparelhos,
      };
      await despachar(central, ctx, r.num, r.reservas);
    }
  } catch (e) {
    console.error("[comprovativos] erro ao processar a fila:", e);
  } finally {
    filaEmCurso.delete(central);
  }
}

// Lembra a gestão (uma vez por pedido) dos pedidos parados na fila há mais de 10 min.
async function lembrarFila(central, enviar) {
  const todos = (await get(ref(db, `fila_pedidos/${central}`))).val() || {};

  const porGrupo = new Map();
  for (const [k, f] of Object.entries(todos)) {
    if (f.lembrado || Date.now() - (f.criadoEm || 0) < LEMBRETE_FILA_MS) continue;
    if (!porGrupo.has(f.remoteJid)) porGrupo.set(f.remoteJid, []);
    porGrupo.get(f.remoteJid).push([k, f]);
  }

  for (const [remoteJid, lista] of porGrupo) {
    const linhas = lista.map(([, f]) => {
      const numeros = [...new Set((f.lista || []).map((x) => x.numero))].join(", ");
      return `📦 ${f.pacote} — 💰 ${fmtMt(f.valor)} — 📱 ${numeros}`;
    });

    await avisarGestao(central, enviar, remoteJid, [
      `⏳ ${lista.length > 1 ? `${lista.length} pedidos na fila` : "Pedido na fila"} há mais de ${LEMBRETE_FILA_MS / 60000} min`,
      "",
      ...linhas,
      "",
      `⚠️ Motivo: ${lista[0][1].motivo || "sem megas ou limite"}`,
      `Atualize os megas ou limites (${PREFIX}atualizar chips) e a fila é enviada sozinha.`,
    ]);

    for (const [k] of lista) {
      await update(ref(db, `fila_pedidos/${central}/${k}`), { lembrado: true });
    }
  }
}

// ---------- retomar ao ligar ----------
// Ao ligar o bot, volta a escutar os pedidos que estavam em andamento.
async function retomarPedidos(central, enviar) {
  const todos = (await get(ref(db, `pedidos_aprovados/${central}`))).val() || {};

  for (const [k, p] of Object.entries(todos)) {
    if (p.status !== "EM_ANDAMENTO") continue;

    const ctx = {
      msgId: k,
      jid: p.jid,
      remoteJid: p.remoteJid,
      valor: p.valor,
      ids: p.ids || [],
      item: { nome: p.pacote },
      enviar,
      aparelhos: getActiveDevices(p.remoteJid),
    };

    const todosEnvios = Object.entries(p.envios || {});

    // Pedido antigo (sem registo dos envios): não dá para retomar, a gestão confere.
    if (!todosEnvios.length) {
      const mudou = await moverPedido(central, k, ["EM_ANDAMENTO"], "AGUARDANDO");
      if (mudou) {
        await avisarGestao(central, enviar, p.remoteJid, [
          ...(ctx.ids.length ? [`🔎 ID: ${ctx.ids.join(", ")}`] : []),
          `💰 Valor: ${fmtMt(p.valor)}`,
          "⚠️ Pedido que estava em andamento quando o bot reiniciou.",
          `Confira e reaja com ✅ ao "Pedido aprovado" se já foi enviado.`,
        ]);
      }
      continue;
    }

    const enviados = todosEnvios.filter(([, e]) => e.estado === "ENVIADO");
    if (!enviados.length) {
      await concluirSeCompleto(central, ctx);
      continue;
    }

    for (const [orderId, e] of enviados) {
      escutarEnvio(central, ctx, orderId, {
        numero: e.numero,
        mb: e.mb,
        valor: e.valor,
        dispositivo: e.dispositivo,
        sim: e.sim,
        tentados: e.tentados || [],
      });
    }
  }
}

// ---------- .usar ----------
export async function usarCarteira(
  central,
  { jid, remoteJid, valor, destinos = null, numero = null, enviar, porAdmin = false, auto = false, info = null },
) {
  const tabela = (await lerTabela(remoteJid)) || {};
  const cRef = carteiraRef(central, jid);

  // SE FOR DISPARO AUTOMÁTICO DE SMS, IGNORA A VALIDAÇÃO E O DÉBITO DA CARTEIRA
  const isSmsAuto = auto && info?.sms === true;

  if (!isSmsAuto) {
    const saldo = Number((await get(cRef)).val()?.total) || 0;
    if (saldo <= 0) {
      return { erro: porAdmin ? "O membro não tem fundos na carteira." : "Você não tem fundos na carteira." };
    }
  }

  const item = tabela[String(valor)];
  if (!item) {
    const saldoAtual = isSmsAuto ? valor : Number((await get(cRef)).val()?.total) || 0;
    const validos = Object.keys(tabela)
      .map(Number)
      .filter((v) => v <= saldoAtual)
      .sort((a, b) => b - a)
      .slice(0, 5);
    return {
      erro:
        `O valor ${valor} MT não existe na tabela.` +
        (validos.length
          ? ` Valores que a carteira cobre: ${validos.join(", ")} MT.`
          : ` A carteira ainda não cobre nenhum pacote.`),
    };
  }

  if (!isSmsAuto) {
    const saldo = Number((await get(cRef)).val()?.total) || 0;
    if (saldo < valor) {
      return { erro: `Saldo insuficiente. Carteira: ${saldo} MT, pedido: ${valor} MT.` };
    }
  }

  const lista = destinos || (numero ? [{ numero, mb: null }] : null);
  if (!lista) return { erro: `Informe o número. Ex: ${PREFIX}usar ${valor} 846000001` };

  const r = resolverDestinos(lista, item);
  if (r.erro) return { erro: r.linhas.filter(Boolean).join("\n"), divisao: true, linhas: r.linhas };

  let debitou = true;
  let restante = 0;

  if (!isSmsAuto) {
    debitou = false;
    const tr = await runTransaction(cRef, (a) => {
      debitou = false;
      if (a === null) return null;
      if ((Number(a.total) || 0) < valor) return undefined;
      debitou = true;
      const c = { ...a };
      c.total = arred(c.total - valor);
      c.movimentos = [
        ...(c.movimentos || []),
        {
          tipo: "USO",
          valor,
          numero: r.destinos.map((d) => d.numero).join(","),
          por: porAdmin ? "ADMIN" : "MEMBRO",
          em: Date.now(),
        },
      ];
      c.atualizadoEm = Date.now();
      return c.total <= 0 ? null : c;
    });
    if (!tr.committed || !debitou) {
      return { erro: "Saldo insuficiente. Ele pode ter sido usado agora há pouco." };
    }
    restante = Number(tr.snapshot.val()?.total) || 0;
  }

  const dono = `@${jid.split("@")[0]}`;
  const extras = auto
    ? []
    : porAdmin
      ? [`👛 Debitado da carteira de ${dono} (restante: ${restante} MT)`]
      : [`👛 Saldo restante na carteira: ${restante} MT`];

  await criarPedido(central, {
    remoteJid,
    jid,
    item,
    valor,
    destinos: r.destinos,
    enviar,
    info,
    extras,
    mencoes: porAdmin ? [jid] : [],
  });

  return { ok: true };
}

export async function enviarMb(central, { jid, remoteJid, mb, numero, enviar }) {
  const tabela = (await lerTabela(remoteJid)) || {};
  const achado = Object.entries(tabela)
    .filter(([, i]) => Number(i.megas) === mb)
    .sort((a, b) => Number(a[0]) - Number(b[0]))[0];

  if (!achado) {
    const proximos = Object.values(tabela)
      .map((i) => Number(i.megas))
      .filter(Boolean)
      .sort((a, b) => Math.abs(a - mb) - Math.abs(b - mb))
      .slice(0, 6)
      .sort((a, b) => a - b);
    return {
      erro:
        `${mb} MB não existe na tabela.` +
        (proximos.length ? ` Valores mais próximos: ${proximos.join(", ")} MB.` : ""),
    };
  }

  return usarCarteira(central, {
    jid,
    remoteJid,
    valor: Number(achado[0]),
    numero,
    enviar,
    porAdmin: true,
  });
}

const caminhoAguardando = (central, remoteJid, jid) =>
  `aguardando_numero/${central}/${chave(`${remoteJid}_${jid}`)}`;

const normalizar = (p) => ({
  ...p,
  ids: p.ids || (p.id ? [{ id: p.id, tipo: tipoDoId(p.id), amount: null, account: null }] : []),
});
const chavePend = (p) => chave(p.ids[0].id);
const pendRoot = (central) => `comprovantes_pendentes/${central}`;

async function listarPendentes(central) {
  const todos = (await get(ref(db, pendRoot(central)))).val() || {};
  return Object.values(todos).map(normalizar).filter((p) => p.ids.length);
}

const emCurso = new Set();

async function tentar(central, p, enviar, primeira) {
  p = normalizar(p);
  const k = `${central}|${chavePend(p)}`;
  if (emCurso.has(k)) return;
  emCurso.add(k);
  try {
    await tentarInterno(central, p, enviar, primeira);
  } finally {
    emCurso.delete(k);
  }
}

async function tentarInterno(central, p, enviar, primeira) {
  const pendRef = ref(db, `${pendRoot(central)}/${chavePend(p)}`);
  if (!(await get(pendRef)).exists()) return;
  const exige = await exigeOficial(p.remoteJid);

  const recibos = [];
  const faltam = [];
  for (const v of p.ids) {
    let recibo = await buscarRecibo(central, v.id);
    if (!recibo && !exige && v.amount) {
      recibo = { chaveOficial: null, texto: "", status: null, amount: v.amount };
    }
    if (recibo) recibos.push({ v, recibo });
    else faltam.push(v);
  }

  if (faltam.length) {
    if (primeira && !p.avisadoEspera) {
      await update(pendRef, { avisadoEspera: true });
      await avisarGestao(central, enviar, p.remoteJid, [
        ...linhasIds(faltam),
        "⏳ Em espera: aguardando o SMS oficial no aparelho (expira em 10 min)",
      ]);
    }
    return;
  }

  await remove(pendRef);
  await finalizar(central, p, recibos, enviar);
}

async function finalizar(central, p, recibos, enviar) {
  const jid = p.remetente || p.remoteJid;
  const idsTxt = p.ids.map((v) => v.id);

  const valores = [];
  for (const { v, recibo } of recibos) {
    if (recibo.chaveOficial) {
      const trava = await runTransaction(
        ref(db, `${CAMINHO_OFICIAIS(central)}/${recibo.chaveOficial}/status`),
        (atual) => (atual === null || atual === STATUS_DISPONIVEL ? STATUS_USADO : undefined),
      );
      if (!trava.committed) {
        await avisarDuplicado(central, v.id, p.remoteJid, enviar);
        return;
      }
    }
    const valor = extrairValor(recibo.texto) ?? (Number(recibo.amount) || null);
    const reserva = await runTransaction(
      ref(db, `comprovantes_usados/${central}/${chave(v.id)}`),
      (atual) =>
        atual === null || (p.liberado && atual.status === "PAUSADO")
          ? {
              id: v.id,
              canal: canalDoId(v.id),
              valor,
              registadoPor: jid,
              origem: "GRUPO",
              semOficial: !recibo.chaveOficial,
              usadoEm: Date.now(),
              status: "RESERVADO",
            }
          : undefined,
    );
    if (!reserva.committed) {
      await avisarDuplicado(central, v.id, p.remoteJid, enviar);
      return;
    }
    valores.push(valor);
  }

  if (valores.some((x) => !x)) {
    await marcarIds(central, idsTxt, { status: "MANUAL", motivo: "valor ilegível" });
    await avisarGestao(central, enviar, p.remoteJid, [
      ...linhasIds(p.ids),
      "⚠️ Motivo: valor ilegível no SMS",
    ]);
    return;
  }

  const total = arred(valores.reduce((s, x) => s + x, 0));
  const tabela = (await lerTabela(p.remoteJid)) || {};
  const precos = Object.keys(tabela).map(Number).sort((a, b) => a - b);

  if (!precos.length) {
    await marcarIds(central, idsTxt, { status: "MANUAL", motivo: "tabela vazia" });
    await avisarGestao(central, enviar, p.remoteJid, [
      ...linhasIds(p.ids),
      `💰 Valor: ${fmtMt(total)}`,
      "⚠️ Motivo: tabela de preços vazia",
    ]);
    return;
  }

  const vouchers = p.ids.map((v, i) => ({
    ...v,
    account: v.account || extrairDestino(recibos[i].recibo.texto) || null,
  }));
  const info = { vouchers };
  const conteudo = recibos.map((r) => extrairConteudo(r.recibo.texto)).find(Boolean);

  let saldo;
  let antes;
  try {
    ({ antes, saldo } = await creditarCarteira(central, jid, p.remoteJid, total, idsTxt));
  } catch (e) {
    await marcarIds(central, idsTxt, { status: "MANUAL", motivo: String(e.message) });
    await avisarGestao(central, enviar, p.remoteJid, [
      ...linhasIds(p.ids),
      `💰 Valor: ${fmtMt(total)}`,
      `⚠️ Motivo: erro ao guardar na carteira (${String(e.message)})`,
    ]);
    return;
  }
  await marcarIds(central, idsTxt, { status: "CARTEIRA" });

  const item = tabela[String(total)];

  if (!item) {
    const abaixo = [...precos].reverse().find((v) => v <= saldo);
    const linhas = [
      "💰 *Pagamento parcial recebido!*",
      "",
      ...linhasIds(p.ids),
      `💰 Valor: *${fmtMt(total)}*`,
      `👛 Carteira: *${fmtMt(saldo)}*`,
      "",
      "O valor não consta na nossa tabela de preços e foi adicionado à sua carteira.",
    ];
    if (abaixo) {
      linhas.push(
        `Verifique a tabela (${PREFIX}tabela) e complete o pagamento, ou use uma parte do valor:`,
        `💡 ${PREFIX}usar ${abaixo} 846000001`,
      );
    } else {
      linhas.push(`Verifique a tabela (${PREFIX}tabela) e complete o pagamento.`);
    }
    await enviar(p.remoteJid, linhas.join("\n"));
    return;
  }

  if (antes > 0) {
    levarNumero(p.remoteJid, jid);
    await enviar(
      p.remoteJid,
      [
        "👛 *Pagamento adicionado à carteira!*",
        "",
        ...linhasIds(p.ids),
        `💰 Valor: *${fmtMt(total)}*`,
        `👛 Carteira: *${fmtMt(saldo)}*`,
        "",
        "Como a sua carteira já tinha saldo, o valor foi adicionado a ela.",
        "Escolha o pacote com:",
        `💡 ${PREFIX}usar ${total} 846000001`,
      ].join("\n"),
    );
    return;
  }

  const destinos = p.destinos || levarNumero(p.remoteJid, jid) || (conteudo ? [{ numero: conteudo, mb: null }] : null);
  const aguardar = async (linhasErro = null) => {
    await set(ref(db, caminhoAguardando(central, p.remoteJid, jid)), {
      jid,
      remoteJid: p.remoteJid,
      valor: total,
      info,
      criadoEm: Date.now(),
    });
    await enviar(
      p.remoteJid,
      linhasErro ? msgDivisaoInvalida(linhasErro) : msgPedirNumero(item, total),
    );
  };

  if (!destinos) return aguardar();

  const r = await usarCarteira(central, {
    jid,
    remoteJid: p.remoteJid,
    valor: total,
    destinos,
    enviar,
    auto: true,
    info,
  });
  if (r.divisao) return aguardar(r.linhas);
  if (r.erro) {
    await avisarGestao(central, enviar, p.remoteJid, [
      ...linhasIds(p.ids),
      `💰 Valor: ${fmtMt(total)}`,
      `⚠️ Motivo: ${r.erro}`,
      "O valor ficou na carteira do cliente.",
    ]);
  }
}

export async function tratarMensagem({ central, texto, jid, remoteJid, enviar }) {
  const contas = (await lerContas(central)).map((c) => String(c.numero));
  const vouchers = extrairComprovativos(texto);
  const excluir = [...contas, ...vouchers.map((v) => v.account).filter(Boolean)];
  const destinos = extrairNumeros(texto, excluir);

  if (!vouchers.length) {
    if (!destinos) return false;
    if (!extrairDivisao(texto).length && texto.trim().length > 40) return false;

    const awRef = ref(db, caminhoAguardando(central, remoteJid, jid));
    const aw = (await get(awRef)).val();
    if (aw) {
      const r = await usarCarteira(central, {
        jid,
        remoteJid,
        valor: aw.valor,
        destinos,
        enviar,
        auto: true,
        info: aw.info,
      });
      if (r.divisao) {
        await enviar(remoteJid, msgDivisaoInvalida(r.linhas));
        return true;
      }
      await remove(awRef);
      if (r.erro) {
        await avisarGestao(central, enviar, remoteJid, [
          `💰 Valor: ${fmtMt(aw.valor)}`,
          `⚠️ Motivo: ${r.erro}`,
        ]);
      }
      return true;
    }

    const p = (await listarPendentes(central)).find((x) => x.remetente === jid && x.remoteJid === remoteJid);
    if (p) {
      await update(ref(db, `${pendRoot(central)}/${chavePend(p)}`), { destinos });
      await tentar(central, { ...p, destinos }, enviar, false);
      return true;
    }

    guardarNumero(remoteJid, jid, destinos);
    return false;
  }

  if (!contas.length) {
    let novos = 0;
    for (const v of vouchers) {
      const reserva = await runTransaction(
        ref(db, `comprovantes_usados/${central}/${chave(v.id)}`),
        (atual) =>
          atual === null
            ? {
                id: v.id,
                canal: canalDoId(v.id),
                registadoPor: jid,
                origem: "GRUPO",
                usadoEm: Date.now(),
                status: "MANUAL",
                motivo: "sem conta cadastrada",
              }
            : undefined,
      );
      if (reserva.committed) novos++;
      else await avisarDuplicado(central, v.id, remoteJid, enviar);
    }
    if (novos) {
      await avisarGestao(central, enviar, remoteJid, [
        ...linhasIds(vouchers),
        ...(destinos ? destinos.map((d) => `📱 Número: ${d.numero}`) : []),
        "⚠️ Motivo: nenhuma conta de pagamento cadastrada (use .addpayments)",
      ]);
    }
    return true;
  }

  const fora = vouchers.find((v) => v.account && !contas.includes(v.account));
  if (fora) {
    await enviar(
      remoteJid,
      [
        "🚫 *Comprovativo inválido!*",
        "",
        `🔎 ID: *${fora.id}*`,
        "❌ Este comprovativo não foi enviado para uma das nossas contas de pagamento.",
        "",
        "📞 Verifique o número de destino e tente novamente.",
      ].join("\n"),
    );
    return true;
  }

  for (const v of vouchers) {
    if ((await get(ref(db, `comprovantes_usados/${central}/${chave(v.id)}`))).exists()) {
      await avisarDuplicado(central, v.id, remoteJid, enviar);
      return true;
    }
  }

  const destinosFinal = destinos || levarNumero(remoteJid, jid);

  const existente = (await listarPendentes(central)).find((p) =>
    p.ids.some((x) => vouchers.some((v) => v.id === x.id)),
  );
  if (existente) {
    const p = {
      ...existente,
      destinos: destinosFinal || existente.destinos || null,
      texto: existente.texto || texto,
    };
    if (destinosFinal) await update(ref(db, `${pendRoot(central)}/${chavePend(p)}`), { destinos: destinosFinal });
    await tentar(central, p, enviar, true);
    return true;
  }

  const p = {
    ids: vouchers,
    destinos: destinosFinal || null,
    remetente: jid,
    remoteJid,
    texto,
    criadoEm: Date.now(),
  };
  await set(ref(db, `${pendRoot(central)}/${chavePend(p)}`), p);
  await tentar(central, p, enviar, true);
  return true;
}

export function iniciarComprovativos(central, enviar) {
  // Fila de pedidos: processa logo quando os megas, saldo ou limites são atualizados.
  aoAtualizarLimites(central, () => processarFila(central, enviar));
  retomarPedidos(central, enviar)
    .then(() => processarFila(central, enviar))
    .catch((e) => console.error("[comprovativos] erro ao retomar pedidos:", e));

  assinarOficiais(central, "comprovativos", async (snap) => {
    try {
      const r = snap.val() || {};
      const texto = lerTexto(r);
      if (!RX_RECEBIDO.test(texto)) return;
      if (r.status && r.status !== STATUS_DISPONIVEL) return;
      const id =
        extrairId(texto) ||
        (r.tx_id && r.tx_id !== "RECEBESTE" ? String(r.tx_id).toUpperCase() : null);
      if (!id) return;

      const p = (await listarPendentes(central)).find((x) => x.ids.some((v) => v.id === id));
      if (!p) return;

      await tentar(central, p, enviar, false);
    } catch (e) {
      console.error("[comprovativos] erro no comprovativo novo:", e);
    }
  });

  setInterval(async () => {
    try {
      for (const p of await listarPendentes(central)) {
        if (Date.now() - p.criadoEm <= JANELA_MS) continue;
        await remove(ref(db, `${pendRoot(central)}/${chavePend(p)}`));
        await enviar(
          p.remoteJid,
          [
            "⌛ *Comprovativo expirado!*",
            "",
            ...linhasIds(p.ids),
            "",
            "Expirou sem confirmação do pagamento.",
            "Envie novamente ou fale com o suporte.",
          ].join("\n"),
        );
      }

      const aguardando = (await get(ref(db, `aguardando_numero/${central}`))).val() || {};
      for (const [k, aw] of Object.entries(aguardando)) {
        if (Date.now() - aw.criadoEm <= NUMERO_MS) continue;
        await remove(ref(db, `aguardando_numero/${central}/${k}`));
        await enviar(
          aw.remoteJid,
          [
            "⌛ *Tempo para enviar o número esgotado!*",
            "",
            `👛 O valor de *${fmtMt(aw.valor)}* ficou na sua carteira.`,
            `Para usar, digite: ${PREFIX}usar ${aw.valor} número`,
          ].join("\n"),
          [aw.jid],
        );
      }

      for (const [k, v] of numerosAvulsos) {
        if (Date.now() - v.em > NUMERO_MS) numerosAvulsos.delete(k);
      }

      await processarFila(central, enviar);
      await lembrarFila(central, enviar);
    } catch (e) {
      console.error("[comprovativos] erro ao expirar:", e);
    }
  }, 60 * 1000);
}
