// src/commands/admin/consultar.js  (pasta admin: só administradores)
// .consultar [dispositivo] [SIM1/SIM2]   -> consulta um chip
// .consultar chips [dispositivo]         -> consulta os dois chips (SIM 1 e SIM 2) de uma vez
// Pede ao APK para executar *100# no SIM indicado, lê o saldo e os megas da resposta
// e atualiza os valores do limites.js (os mesmos do .saldo e .megas).
// No modo "chips" os dois pedidos são criados de uma vez e o aparelho os faz em fila (como no .soprati).
import { PREFIX } from "../../config.js";
import { InvalidParameterError, WarningError } from "../../errors/index.js";
import {
  enviarComando,
  escutarStatusPedido,
  resolveDeviceByNumber,
} from "../../services/firebase.js";
import { getCentral } from "../../utils/centrals.js";
import { getLimites, setMegas, setSaldo } from "../../utils/limites.js";

// ===== CONFIGURAÇÃO (mexa só aqui) =====
const USSD = "*100#";
const ESPERA_MS = 3 * 60 * 1000; // tempo máximo de espera pela resposta do aparelho (por pedido)
// =======================================

const STATUS_FINAIS = ["SUCESSO", "CONCLUIDO", "FALHA", "ERRO"];

// Espera o APK terminar o pedido e devolve os dados finais (ou { status: "TIMEOUT" }).
function aguardarResultado(centralCode, orderId, timeoutMs) {
  return new Promise((resolve) => {
    let fim = false;
    let parar = null;

    const finalizar = (resultado) => {
      if (fim) return;
      fim = true;
      clearTimeout(timer);
      setTimeout(() => parar?.(), 0); // libera o listener do Firebase
      resolve(resultado);
    };

    const timer = setTimeout(() => finalizar({ status: "TIMEOUT" }), timeoutMs);

    parar = escutarStatusPedido(
      centralCode,
      orderId,
      (data) => {
        if (data && STATUS_FINAIS.includes(data.status)) finalizar(data);
      },
      timeoutMs,
    );
  });
}

const limparTexto = (texto) =>
  String(texto || "")
    .replace(/\s*\n\s*/g, " ")
    .replace(/\s*OK\s*$/i, "")
    .trim();

const numero = (s) => parseFloat(String(s).replace(/,(?=\d{3}(\D|$))/g, "").replace(",", "."));

// Lê saldo (MT) e internet (MB) do texto do *100#.
// AJUSTAR as expressões se a resposta da operadora tiver outro formato.
function lerConsulta(textoBruto) {
  const texto = limparTexto(textoBruto);

  const s = texto.match(/saldo\D{0,20}(\d[\d.,]*)/i);
  let saldo = s ? numero(s[1]) : null;
  if (!Number.isFinite(saldo)) saldo = null;

  const i = texto.match(/(?:internet|dados|megas|b[oó]nus)\D{0,20}(\d[\d.,]*)\s*(gb|mb)/i);
  let megas = null;
  if (i) {
    const q = numero(i[1]);
    if (Number.isFinite(q)) megas = Math.round(/^g/i.test(i[2]) ? q * 1024 : q);
  }

  return { texto, saldo, megas };
}

const fmtMt = (n) => `${Number(n).toFixed(2)} MT`;
const fmtGb = (mb) => (mb >= 1024 ? `${+(mb / 1024).toFixed(2)} GB` : `${mb} MB`);

// "07:41" (hora de Maputo)
const hora = () =>
  new Date().toLocaleTimeString("pt-BR", {
    timeZone: "Africa/Maputo",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

// Cria o pedido de consulta no Firebase para um SIM. Devolve o id do pedido.
function criarConsulta(centralCode, device, sim) {
  return enviarComando(centralCode, {
    targetDeviceId: device.deviceId,
    clientePhone: "Consulta",
    megasAmount: 0,
    valorPago: 0,
    ussdMethod: USSD,
    isManual: true,
    targetSimSlot: sim - 1, // o APK usa 0-based: 0 = SIM 1, 1 = SIM 2
  });
}

// Interpreta a resposta de um SIM: { ok: true, megas, saldo } ou { ok: false, motivo }.
function interpretar(data) {
  if (data.status !== "SUCESSO" && data.status !== "CONCLUIDO") {
    const bruto =
      data.status === "TIMEOUT"
        ? "sem resposta do aparelho"
        : data.motivoErro || limparTexto(data.ussdResponseText) || "falha desconhecida";
    return { ok: false, motivo: bruto.length > 60 ? `${bruto.slice(0, 60)}…` : bruto };
  }

  const { megas, saldo } = lerConsulta(data.ussdResponseText);
  if (megas == null && saldo == null) {
    return { ok: false, motivo: "não consegui ler a resposta" };
  }
  return { ok: true, megas, saldo };
}

// Grava no limites.js (os mesmos valores do .saldo e .megas).
function sincronizar(centralCode, disp, sim, r) {
  if (!r.ok) return;
  if (r.megas != null) {
    const m = [...getLimites(centralCode, disp).megas];
    m[sim - 1] = r.megas;
    setMegas(centralCode, disp, m);
  }
  if (r.saldo != null) {
    const s = [...getLimites(centralCode, disp).saldo];
    s[sim - 1] = r.saldo;
    setSaldo(centralCode, disp, s);
  }
}

// "💳 SIM 1: 14.79 GB | 0.00 MT | 8 envios restantes"
function linhaDoSim(centralCode, disp, sim, r) {
  if (!r.ok) return `💳 *SIM ${sim}:* ⚠️ ${r.motivo}`;

  const ml = getLimites(centralCode, disp).mlimite[sim - 1];
  const restam =
    ml?.limite == null
      ? "envios não definidos"
      : `${Math.max(0, ml.limite - ml.feitos)} envios restantes`;

  return (
    `💳 *SIM ${sim}:* ${r.megas != null ? fmtGb(r.megas) : "—"}` +
    ` | ${r.saldo != null ? fmtMt(r.saldo) : "—"} | ${restam}`
  );
}

async function validarAparelho(remoteJid, textoDisp) {
  const central = getCentral(remoteJid);
  if (!central) {
    throw new WarningError(
      "Este grupo ainda não está vinculado a uma central. Use .ativarauto primeiro.",
    );
  }

  const disp = parseInt(textoDisp, 10);
  if (!disp || disp <= 0) {
    throw new InvalidParameterError(
      `Número de aparelho inválido! Use ${PREFIX}aparelhos para ver a lista.`,
    );
  }

  const device = await resolveDeviceByNumber(central.centralCode, disp);
  if (!device) {
    throw new WarningError(
      `Dispositivo ${disp} não encontrado! Use ${PREFIX}aparelhos para ver a lista.`,
    );
  }

  return { central, disp, device };
}

// Monta a mensagem curta de resultado. `resultados` = [{ sim, data }] por ordem de SIM.
function montarResultado({ centralCode, disp, device, resultados }) {
  const interpretados = resultados.map(({ sim, data }) => ({ sim, r: interpretar(data) }));

  // Os dois chips com exatamente os mesmos valores: o aparelho só tem um chip (SIM 1).
  let umSoChip = false;
  if (interpretados.length === 2) {
    const [a, b] = interpretados.map((x) => x.r);
    umSoChip =
      a.ok &&
      b.ok &&
      a.megas != null &&
      a.megas === b.megas &&
      a.saldo === b.saldo &&
      (a.megas > 0 || (a.saldo || 0) > 0);
  }

  let atualizou = false;
  const linhas = [];
  for (const { sim, r } of interpretados) {
    if (umSoChip && sim === 2) {
      linhas.push(`💳 *SIM 2:* ⚠️ mesmos valores do SIM 1`);
      continue; // não grava os valores repetidos no SIM 2
    }
    sincronizar(centralCode, disp, sim, r);
    if (r.ok) atualizou = true;
    linhas.push(linhaDoSim(centralCode, disp, sim, r));
  }

  const titulo = interpretados.length === 2 ? "CONSULTA DOS CHIPS" : "CONSULTA DO CHIP";
  return [
    `📋 *${titulo} (${USSD})*`,
    `📱 Celular ${disp} (${device.deviceModel || "?"})`,
    "",
    ...linhas,
    "",
    ...(umSoChip
      ? [
          "⚠️ O SIM 2 devolveu os mesmos valores do SIM 1: este aparelho deve ter só um chip (SIM 1).",
          "O SIM 2 não foi alterado.",
          "",
        ]
      : []),
    atualizou ? `✅ Sistema atualizado às ${hora()}` : "⚠️ Nada foi alterado no sistema",
  ].join("\n");
}

export default {
  name: "consultar",
  description: "Consulta o saldo e os megas de um SIM (ou dos dois) via *100# e sincroniza o sistema.",
  commands: ["consultar"],
  usage:
    `${PREFIX}consultar [dispositivo] [SIM1/SIM2]\nEx: ${PREFIX}consultar 2 SIM2\n` +
    `${PREFIX}consultar chips [dispositivo]\nEx: ${PREFIX}consultar chips 2`,

  /**
   * @param {CommandHandleProps} props
   */
  handle: async ({ fullArgs, remoteJid, isGroup, sendReply }) => {
    if (!isGroup) throw new WarningError("Este comando só funciona em grupos!");

    const uso =
      `Use: ${PREFIX}consultar [dispositivo] [SIM1/SIM2]\nEx: ${PREFIX}consultar 2 SIM2\n` +
      `ou: ${PREFIX}consultar chips [dispositivo]\nEx: ${PREFIX}consultar chips 2`;
    const args = fullArgs.trim().split(/\s+/).filter(Boolean);
    if (args.length < 2) throw new InvalidParameterError(uso);

    // ---------- .consultar chips 2: os dois chips de uma vez ----------
    if (args[0].toLowerCase() === "chips") {
      const { central, disp, device } = await validarAparelho(remoteJid, args[1]);
      const centralCode = central.centralCode;

      // Cria os dois pedidos de uma vez (como o .soprati). O aparelho os faz em fila.
      const ids = {};
      const erros = [];
      for (const sim of [1, 2]) {
        try {
          ids[sim] = await criarConsulta(centralCode, device, sim);
        } catch (e) {
          erros.push(`SIM ${sim}: ${e.message || "erro desconhecido"}`);
        }
      }

      const sims = Object.keys(ids).map(Number);
      if (!sims.length) {
        throw new WarningError(`❌ Não consegui enviar as consultas: ${erros.join(" | ")}`);
      }

      await sendReply(
        `🔄 Consultando os chips do Celular ${disp} (${USSD})...` +
          (erros.length ? `\n⚠️ Não consegui criar: ${erros.join(" | ")}` : ""),
      );

      // Resultado em segundo plano, para não prender o bot enquanto o aparelho responde.
      (async () => {
        const timeoutMs = sims.length * ESPERA_MS;
        const resultados = await Promise.all(
          sims.map(async (sim) => ({
            sim,
            data: await aguardarResultado(centralCode, ids[sim], timeoutMs),
          })),
        );
        await sendReply(montarResultado({ centralCode, disp, device, resultados }));
      })().catch((e) => console.error("[consultar] erro no resultado dos chips:", e));

      return;
    }

    // ---------- .consultar 2 SIM2: um chip ----------
    const { central, disp, device } = await validarAparelho(remoteJid, args[0]);
    const centralCode = central.centralCode;

    const simMatch = args[1].match(/^(?:SIM)?([12])$/i);
    if (!simMatch) throw new InvalidParameterError("SIM inválido! Use SIM1 ou SIM2");
    const sim = parseInt(simMatch[1], 10);

    let orderId;
    try {
      orderId = await criarConsulta(centralCode, device, sim);
    } catch (e) {
      throw new WarningError(`❌ Não consegui enviar a consulta: ${e.message || "erro desconhecido"}`);
    }

    await sendReply(`🔄 Consultando o SIM ${sim} do Celular ${disp} (${USSD})...`);

    // Resultado em segundo plano, para não prender o bot enquanto o aparelho responde.
    (async () => {
      const data = await aguardarResultado(centralCode, orderId, ESPERA_MS);
      await sendReply(
        montarResultado({ centralCode, disp, device, resultados: [{ sim, data }] }),
      );
    })().catch((e) => console.error("[consultar] erro no resultado:", e));
  },
};
