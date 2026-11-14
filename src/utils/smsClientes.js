// src/utils/smsClientes.js
import {
  CAMINHO_OFICIAIS,
  avisarGestao,
  buscarRecibo,
  chave,
  extrairIds,
  idValido,
  extrairValor,
  fmtMt,
  get,
  lerTabela,
  ref,
  remove,
  set,
  update,
  usarCarteira,
} from "./comprovativos.js";
import {
  algumGrupoSmsClienteLigado,
  algumGrupoSmsLigado,
  grupoSmsClienteLigado,
  grupoSmsLigado,
  licencaSms,
  smsClientePermitido,
  smsPermitido,
} from "./autoSms.js";
import { assinarOficiais, assinarSmsClientes } from "./oficiaisBus.js";

const STATUS_DISPONIVEL = "DISPONIVEL";
const STATUS_USADO = "USADO";
const CAMPOS_TEXTO = ["raw_text", "rawText", "texto", "body"];
const RX_RECEBIDO = /receb(?:este|eu)|received/i;
const RX_PAGADOR = /(?:receb(?:este|eu)|received)\s+[\d.,]+\s*MT\s+(?:de|from)\s+(?:258)?(8[2-8]\d{7})(?!\d)/i;

const lerTexto = (r) => CAMPOS_TEXTO.map((c) => r?.[c]).find(Boolean) || "";
const nove = (x) => String(x || "").replace(/\D/g, "").replace(/^258(?=\d{9}$)/, "");
const valido = (n) => /^8[2-8]\d{7}$/.test(n);

export const censurar = (n) => {
  const s = nove(n);
  if (s.length === 9) {
    return s.slice(0, 3) + "***" + s.slice(-3);
  }
  return "***";
};

const caminhoNumero = (central, n) => "sms_clientes/" + central + "/" + n;

export async function numerosDoGrupo(central, grupo) {
  const todos = (await get(ref(null, "sms_clientes/" + central))).val() || {};
  return Object.entries(todos)
    .filter(([, v]) => v?.grupo === grupo)
    .sort((a, b) => (a[1].em || 0) - (b[1].em || 0) || a[0].localeCompare(b[0]))
    .map(([n]) => n);
}

export async function adicionarNumeros(central, grupo, tokens, por) {
  const resultados = [];
  const vistos = new Set();
  let i = 0;
  for (const token of tokens) {
    const numero = nove(token);
    if (!valido(numero)) {
      resultados.push({ token, estado: "invalido" });
      continue;
    }
    if (vistos.has(numero)) continue;
    vistos.add(numero);

    const atual = (await get(ref(null, caminhoNumero(central, numero)))).val();
    if (atual?.grupo === grupo) {
      resultados.push({ token, numero, estado: "ja" });
    } else if (atual?.grupo) {
      resultados.push({ token, numero, estado: "outro", grupo: atual.grupo });
    } else {
      await set(ref(null, caminhoNumero(central, numero)), { grupo, por: por || null, em: Date.now() + i++ });
      resultados.push({ token, numero, estado: "ok" });
    }
  }
  return resultados;
}

export async function removerNumeros(central, grupo, tokens) {
  const lista = await numerosDoGrupo(central, grupo);
  const resultados = [];
  const feitos = new Set();

  for (const token of tokens) {
    let numero;
    if (/^\d{1,4}$/.test(token)) {
      numero = lista[Number(token) - 1];
      if (!numero) {
        resultados.push({ token, estado: "nao_existe" });
        continue;
      }
    } else {
      numero = nove(token);
      if (!valido(numero)) {
        resultados.push({ token, estado: "invalido" });
        continue;
      }
      if (!lista.includes(numero)) {
        const atual = (await get(ref(null, caminhoNumero(central, numero)))).val();
        resultados.push({ token, numero, estado: atual?.grupo ? "outro" : "nao_existe" });
        continue;
      }
    }
    if (feitos.has(numero)) continue;
    feitos.add(numero);
    await remove(ref(null, caminhoNumero(central, numero)));
    resultados.push({ token, numero, estado: "removido" });
  }
  return resultados;
}

export function censurarEnvio(enviar, { central, grupo, jid, receptor, aoAprovar = null }) {
  const pagador = String(jid).split("@")[0];
  const cens = censurar(receptor || pagador);

  return async (destino, texto, mencoes = []) => {
    if (destino !== grupo) return enviar(destino, texto, mencoes);

    let t = String(texto).split("@" + pagador).join(cens);

    if (receptor) t = t.split(receptor).join(cens);

    // Altera apenas o cabeçalho quando for pedido vindo de SMS
    if (t.includes("Pedido aprovado!")) {
      t = t.replace(
        /👻 🔔 \*Pedido aprovado!\*/,
        "📩 🔔 *Pedido SMS aprovado!*"
      );
    }

    const res = await enviar(destino, t, (mencoes || []).filter((m) => m !== jid));
    if (t.includes("Pedido SMS aprovado!")) aoAprovar?.(); // a mensagem do pedido chegou ao grupo

    const msgId = res?.key?.id;
    if (msgId && t.includes("Pedido SMS aprovado!")) {
      await set(ref(null, "sms_pedidos/" + central + "/" + chave(msgId)), {
        jid,
        grupo,
        receptor: receptor || null,
        em: Date.now(),
      });
    }

    return res;
  };
}

export async function enviarDoPedido(central, msgId, enviar) {
  const reg = (await get(ref(null, "sms_pedidos/" + central + "/" + chave(msgId)))).val();
  if (!reg) return enviar;
  return censurarEnvio(enviar, { central, grupo: reg.grupo, jid: reg.jid, receptor: reg.receptor });
}

// ---------- pendências SMS ----------
export async function listarPendentesSms(central, grupo) {
  const pedidosSms = (await get(ref(null, "sms_pedidos/" + central))).val() || {};
  const lista = [];

  for (const [msgId, reg] of Object.entries(pedidosSms)) {
    if (reg.grupo !== grupo) continue;

    const ped = (await get(ref(null, "pedidos_aprovados/" + central + "/" + chave(msgId)))).val();
    if (!ped) continue;
    if (!["AGUARDANDO", "EM_ANDAMENTO"].includes(ped.status)) continue;

    lista.push({
      msgId,
      jid: ped.jid,
      valor: ped.valor,
      status: ped.status,
      ids: ped.ids || [],
      criadoEm: ped.criadoEm || reg.em || 0,
      receptor: reg.receptor || null,
    });
  }

  lista.sort((a, b) => a.criadoEm - b.criadoEm);
  return lista;
}

export async function limparPendentesSms(central, grupo, msgIdAlvo = null) {
  const pedidosSms = (await get(ref(null, "sms_pedidos/" + central))).val() || {};
  const removidos = [];

  for (const [msgId, reg] of Object.entries(pedidosSms)) {
    if (reg.grupo !== grupo) continue;
    if (msgIdAlvo && msgId !== msgIdAlvo) continue;

    const pedRef = ref(null, "pedidos_aprovados/" + central + "/" + chave(msgId));
    const ped = (await get(pedRef)).val();

    if (ped && ["AGUARDANDO", "EM_ANDAMENTO"].includes(ped.status)) {
      await update(pedRef, {
        status: "CANCELADO",
        atualizadoEm: Date.now(),
        canceladoPor: "SMS_LIMPAR",
      });
      removidos.push({ msgId, valor: ped.valor, statusAnterior: ped.status });
    }

    await remove(ref(null, "sms_pedidos/" + central + "/" + chave(msgId)));
  }

  return removidos;
}

const tipoDoId = (id) => (String(id).startsWith("PP") ? "e" : "m");

// Se o WhatsApp cair antes de o pedido existir, o SMS é libertado e tentado de novo (20 s, 1, 3 e 10 min).
const ESPERAS_MS = [20_000, 60_000, 180_000, 600_000];
const ehErroDeLigacao = (m) => /connection closed|precondition required|\b428\b|timed out|not connected/i.test(String(m));
const seguro = async (fn) => {
  try {
    await fn();
  } catch (e) {
    console.error("[sms] não consegui enviar o aviso:", e?.message || e);
  }
};

// Avisa a gestão. Se o WhatsApp estiver em baixo, insiste (20 s, 1, 3 e 10 min) em vez de perder o aviso.
// `limite` evita repetir o mesmo aviso (ex.: licença expirada) mais de uma vez em 30 min.
const ultimoAviso = new Map();
const LIMITE_AVISO_MS = 30 * 60 * 1000;

async function avisarFalha(central, enviar, grupo, linhas, limite = null, tentativa = 0) {
  if (limite && tentativa === 0) {
    if (Date.now() - (ultimoAviso.get(limite) || 0) < LIMITE_AVISO_MS) return;
    ultimoAviso.set(limite, Date.now());
  }
  let r = false;
  try {
    r = await avisarGestao(central, enviar, grupo || "AutoSms", linhas);
  } catch (e) {
    console.error("[sms] erro ao avisar a gestão:", e?.message || e);
  }
  if (r === false && tentativa < ESPERAS_MS.length) {
    setTimeout(() => avisarFalha(central, enviar, grupo, linhas, limite, tentativa + 1), ESPERAS_MS[tentativa]);
  }
}

function agendarNovaTentativa(central, key, enviar, tentativa, forcado = null) {
  setTimeout(async () => {
    try {
      const snap = await ref(null, CAMINHO_OFICIAIS(central) + "/" + key).once("value");
      if (!snap.exists()) return;
      await processarSms(central, snap, enviar, tentativa + 1, forcado);
    } catch (e) {
      console.error("[sms] erro na nova tentativa:", e);
    }
  }, ESPERAS_MS[tentativa]);
}

// forcado = { receptor, reg, pagador } quando o pedido vem de um SMS do cliente (e não do texto do oficial).
async function processarSms(central, snap, enviar, tentativa = 0, forcado = null) {
  const r = snap.val() || {};
  console.log("[SMS DEBUG] Novo item detetado na central " + central + ":", JSON.stringify(r));

  const texto = lerTexto(r);
  console.log("[SMS DEBUG] Texto extraído:", texto);

  if (!RX_RECEBIDO.test(texto)) return;
  if (r.status && r.status !== STATUS_DISPONIVEL) return;

  // Extrair pagador (só para informação)
  const pagador = texto.match(RX_PAGADOR)?.[1] || forcado?.pagador || null;
  console.log("[SMS DEBUG] Pagador detetado:", pagador);

  let receptor = null;
  let reg = null;

  if (forcado) {
    receptor = forcado.receptor;
    reg = forcado.reg;
  } else {
    // ===== procurar receptor 84/85 registado =====
    const matchConteudo = texto.match(/(?:Conte[uú]do|Content)\s*:\s*(?:258)?(8[45]\d{7})/i);
    const matchesGeral = texto.match(/(?<!\d)(?:258)?(8[45]\d{7})(?!\d)/g) || [];

    const candidatos = [];
    if (matchConteudo?.[1]) candidatos.push(matchConteudo[1]);
    for (const n of matchesGeral) {
      const limpo = n.replace(/^258/, "");
      if (!candidatos.includes(limpo)) candidatos.push(limpo);
    }

    console.log("[SMS DEBUG] Candidatos 84/85 encontrados:", candidatos);

    for (const num of candidatos) {
      const tent = (await get(ref(null, caminhoNumero(central, num)))).val();
      if (tent?.grupo) {
        receptor = num;
        reg = tent;
        break;
      }
    }
  }

  console.log("[SMS DEBUG] Receptor registado encontrado:", receptor, reg);
  if (!receptor || !reg?.grupo) return;

  const grupo = reg.grupo;
  const origemSms = forcado ? "SMS do cliente" : "SMS";

  // Interruptor do grupo + licença. Desligado de propósito = silêncio; ligado mas sem licença = avisa a gestão.
  const permitido = forcado ? smsClientePermitido(central, grupo) : smsPermitido(central, grupo);
  if (!permitido) {
    const ligado = forcado ? grupoSmsClienteLigado(central, grupo) : grupoSmsLigado(central, grupo);
    if (ligado && !licencaSms(central).valida) {
      await avisarFalha(
        central,
        enviar,
        grupo,
        [
          "📩 " + origemSms + " de pagamento NÃO foi processado",
          "🔎 Número registado: " + receptor,
          "⛔ A licença do AutoSms expirou. Fale com o suporte para renovar.",
        ],
        "licenca|" + central,
      );
    } else {
      console.log("[SMS DEBUG] Interruptor desligado para o grupo " + grupo);
    }
    return;
  }

  // ===== resto do processamento =====
  const id =
    extrairIds(texto)[0] ||
    (r.tx_id && r.tx_id !== "RECEBESTE" ? String(r.tx_id).toUpperCase() : null);
  if (!id) {
    await avisarFalha(central, enviar, grupo, [
      "📩 " + origemSms + " de pagamento sem ID legível",
      "📱 Número a receber: " + receptor,
      "⚠️ O AutoSms não conseguiu identificar a transação.",
    ]);
    return;
  }

  const pendentes = (await get(ref(null, "comprovantes_pendentes/" + central))).val() || {};
  if (Object.values(pendentes).some((p) => p.id === id || (p.ids || []).some((v) => v.id === id))) return;

  // TRAVA (versão segura)
  const caminhoStatus = CAMINHO_OFICIAIS(central) + "/" + snap.key + "/status";
  const trava = await ref(null, caminhoStatus).transaction((a) =>
    a === null || a === STATUS_DISPONIVEL ? STATUS_USADO : undefined,
  );
  if (!trava.committed) return;

  const jid = pagador ? "258" + pagador + "@sms" : "258" + receptor + "@sms";
  const valor = extrairValor(texto) ?? (Number(r.amount_mt) || null);
  console.log("[SMS DEBUG] Valor extraído:", valor);

  // RESERVA (versão segura)
  const caminhoReserva = "comprovantes_usados/" + central + "/" + chave(id);
  const reserva = await ref(null, caminhoReserva).transaction((a) =>
    a === null
      ? { id, valor, registadoPor: jid, origem: "SMS", usadoEm: Date.now(), status: "RESERVADO" }
      : undefined,
  );
  if (!reserva.committed) return;

  const marcar = (patch) => update(ref(null, caminhoReserva), patch);

  let pedidoCriado = false; // a mensagem "Pedido aprovado" já foi para o grupo
  const enviarG = censurarEnvio(enviar, { central, grupo, jid, receptor, aoAprovar: () => (pedidoCriado = true) });
  const cliente = censurar(pagador || receptor);

  const linhasGestao = (extra) => [
    "📩 SMS de " + (pagador || "desconhecido"),
    "🔎 ID: " + id,
    "💰 Valor: " + (valor != null ? fmtMt(valor) : "ilegível"),
    "📱 Número a receber: " + receptor,
    ...extra,
  ];

  if (!valor) {
    await marcar({ status: "MANUAL", motivo: "valor ilegível" });
    await avisarFalha(central, enviar, grupo, linhasGestao(["⚠️ Motivo: valor ilegível no SMS"]));
    return;
  }

  const tabela = (await lerTabela(grupo)) || {};
  const item = tabela[String(valor)];

  if (!item) {
    await marcar({ status: "MANUAL", motivo: "valor fora da tabela" });
    await seguro(() =>
      enviar(
        grupo,
        [
          "📩 *Pagamento por SMS recebido!*",
          "",
          "🔎 ID: *" + id + "*",
          "📱 Cliente: *" + cliente + "*",
          "💰 Valor: *" + fmtMt(valor) + "*",
          "",
          "O valor não consta na tabela de preços.",
        ].join("\n"),
      ),
    );
    await avisarFalha(central, enviar, grupo, linhasGestao(["⚠️ Valor fora da tabela de preços."]));
    return;
  }

  // DISPARO IMEDIATO
  await marcar({ status: "PEDIDO" });
  console.log("[SMS DEBUG] A disparar pedido automático direto para o grupo " + grupo + "...");

  const res = await usarCarteira(central, {
    jid,
    remoteJid: grupo,
    valor,
    destinos: [{ numero: receptor, mb: null }],
    enviar: enviarG,
    auto: true,
    info: { vouchers: [{ id, tipo: tipoDoId(id), amount: valor, account: null }], sms: true },
  }).catch((e) => ({ erro: "exceção: " + String(e?.message || e) }));

  if (res.erro) {
    console.error("[SMS DEBUG] Erro no retorno do usarCarteira:", res.erro);

    // O WhatsApp caiu antes de o pedido existir: liberta o SMS e tenta de novo daqui a pouco.
    if (!pedidoCriado && ehErroDeLigacao(res.erro) && tentativa < ESPERAS_MS.length) {
      await remove(ref(null, caminhoReserva));
      await set(ref(null, caminhoStatus), STATUS_DISPONIVEL);
      console.log("[SMS DEBUG] Sem ligação ao WhatsApp. Nova tentativa em " + ESPERAS_MS[tentativa] / 1000 + " s.");
      agendarNovaTentativa(central, snap.key, enviar, tentativa, forcado);
      return;
    }

    await avisarFalha(central, enviar, grupo, linhasGestao(["⚠️ Erro no disparo: " + res.erro]));
  } else {
    console.log("[SMS DEBUG] Pedido disparado com sucesso direto!");
  }
}

// ---------- SMS enviados pelos clientes ao aparelho (numeros_recebidos_sms) ----------
// O APK guarda cada SMS recebido: { senderPhone, targetPhone, txId, rawText, timestamp }.
// Funciona como o AutoSms dos oficiais: o número que vai receber tem de estar registado num grupo
// (sms_clientes), o grupo tem o interruptor ligado (.smscliente) e o pagamento tem de existir
// nos comprovativos oficiais. Se o oficial ainda não chegou, espera (20 s, 1, 3 e 10 min).
async function processarSmsCliente(central, snap, enviar, tentativa = 0) {
  const r = snap.val() || {};
  const texto = String(r.rawText || "");
  const id = idValido(r.txId) || extrairIds(texto)[0] || null;
  if (!id) return; // conversa normal com o cliente, não é um comprovativo

  const remetente = nove(r.senderPhone);
  const destino = nove(r.targetPhone);

  // Quem recebe os megas: o número indicado no SMS; se não houver, o próprio remetente.
  let receptor = null;
  let reg = null;
  for (const num of [destino, remetente]) {
    if (!valido(num) || num === receptor) continue;
    const tent = (await get(ref(null, caminhoNumero(central, num)))).val();
    if (tent?.grupo) {
      receptor = num;
      reg = tent;
      break;
    }
  }
  if (!receptor) {
    console.log("[SMS CLIENTE] Nenhum número registado para o SMS de " + censurar(remetente) + ". Ignorado.");
    return;
  }
  const grupo = reg.grupo;

  if (!smsClientePermitido(central, grupo)) {
    if (grupoSmsClienteLigado(central, grupo) && !licencaSms(central).valida) {
      await avisarFalha(
        central,
        enviar,
        grupo,
        [
          "📩 SMS de cliente NÃO foi processado",
          "🔎 ID: " + id,
          "📱 Número a receber: " + receptor,
          "⛔ A licença do AutoSms expirou. Fale com o suporte para renovar.",
        ],
        "licenca|" + central,
      );
    }
    return;
  }

  const recibo = await buscarRecibo(central, id);

  if (!recibo) {
    // O SMS oficial pode demorar: tenta de novo e só avisa quando se esgotar o tempo.
    if (tentativa < ESPERAS_MS.length) {
      setTimeout(async () => {
        try {
          await processarSmsCliente(central, snap, enviar, tentativa + 1);
        } catch (e) {
          console.error("[sms cliente] erro na nova tentativa:", e);
        }
      }, ESPERAS_MS[tentativa]);
      return;
    }
    await avisarFalha(central, enviar, grupo, [
      "📩 SMS de cliente sem pagamento confirmado",
      "🔎 ID: " + id,
      "📱 Número a receber: " + receptor,
      "⚠️ O comprovativo oficial não apareceu em 10 minutos. Nada foi enviado.",
    ]);
    return;
  }

  if (recibo.status && recibo.status !== STATUS_DISPONIVEL) {
    await avisarFalha(central, enviar, grupo, [
      "📩 SMS de cliente com ID já utilizado",
      "🔎 ID: " + id,
      "📱 Número a receber: " + receptor,
      "⚠️ Este comprovativo já foi processado. Nada foi enviado.",
    ]);
    return;
  }

  const oficial = await ref(null, CAMINHO_OFICIAIS(central) + "/" + recibo.chaveOficial).once("value");
  if (!oficial.exists()) return;
  await processarSms(central, oficial, enviar, 0, { receptor, reg, pagador: remetente });
}

export function iniciarSms(central, enviar) {
  // SMS oficiais (AutoSms). Os que já existiam ao ligar o bot não voltam a ser considerados.
  assinarOficiais(central, "autosms", async (snap, { inicial }) => {
    if (inicial) return;
    // Nenhum grupo ligado: o bot nem lê o SMS nem consulta o Firebase.
    if (!algumGrupoSmsLigado(central)) return;
    try {
      await processarSms(central, snap, enviar);
    } catch (e) {
      console.error("[sms] erro ao processar o SMS:", e);
      await avisarFalha(central, enviar, null, [
        "📩 Erro ao processar um SMS de pagamento",
        "⚠️ " + String(e?.message || e),
      ]);
    }
  });

  // SMS dos clientes. Mesmo princípio, com interruptor próprio (.smscliente).
  assinarSmsClientes(central, "smscliente", async (snap, { inicial }) => {
    if (inicial) return;
    if (!algumGrupoSmsClienteLigado(central)) return;
    try {
      await processarSmsCliente(central, snap, enviar);
    } catch (e) {
      console.error("[sms cliente] erro ao processar o SMS:", e);
      await avisarFalha(central, enviar, null, [
        "📩 Erro ao processar um SMS de cliente",
        "⚠️ " + String(e?.message || e),
      ]);
    }
  });
}
