// src/commands/member/stock.js  (pasta de comandos de membros)
// .stock -> qualquer membro vê os megas, os envios restantes e o saldo disponíveis para venda.
// Megas e envios: dos aparelhos definidos para o grupo (.usarcell), só dos SIMs que ainda podem enviar.
// Saldo: de todos os SIMs da central com saldo definido (.saldo).
import { PREFIX } from "../../config.js";
import { WarningError } from "../../errors/index.js";
import { getCentral, getActiveDevices } from "../../utils/centrals.js";
import { fmtMegas, listarLimites } from "../../utils/limites.js";

const fmtMt = (n) => `${Number(n).toFixed(2)} MT`;

// "29/09/2026 02:44" (hora de Maputo)
const horario = () =>
  new Date()
    .toLocaleString("pt-BR", {
      timeZone: "Africa/Maputo",
      hour12: false,
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    })
    .replace(",", "");

export default {
  name: "stock",
  description: "Mostra os megas, os envios restantes e o saldo disponíveis para venda.",
  commands: ["stock", "sock"],
  usage: `${PREFIX}stock`,

  /**
   * @param {CommandHandleProps} props
   */
  handle: async ({ remoteJid, isGroup, sendReply }) => {
    if (!isGroup) throw new WarningError("Este comando só funciona em grupos!");

    const central = getCentral(remoteJid);
    if (!central) {
      throw new WarningError("Este grupo ainda não está vinculado a uma central.");
    }

    // await: não faz mal se a função for síncrona; evita erro se for assíncrona.
    const todos = (await listarLimites(central.centralCode)) || {};
    const ativosBruto = (await getActiveDevices(remoteJid)) || [];
    const ativos = Array.from(ativosBruto).map((a) => String(a?.id ?? a?.dispositivo ?? a));

    let megas = 0;
    let saldo = 0;
    let envios = 0; // envios que ainda restam, nos SIMs com limite definido
    let semLimite = false; // há SIMs com megas e sem limite de envios

    for (const [disp, l] of Object.entries(todos)) {
      for (const i of [0, 1]) {
        // megas e envios: só dos aparelhos do grupo e de SIMs que não atingiram o limite de envios
        if (ativos.includes(String(disp))) {
          const m = Number(l.megas?.[i]) || 0;
          const ml = l.mlimite?.[i];
          const limite = ml?.limite;
          const feitos = Number(ml?.feitos) || 0;
          const esgotado = limite != null && feitos >= limite;
          if (m > 0 && !esgotado) {
            megas += m;
            if (limite != null) envios += limite - feitos;
            else semLimite = true;
          }
        }
        // saldo: de todos os SIMs da central
        const s = Number(l.saldo?.[i]) || 0;
        if (s > 0) saldo += s;
      }
    }

    const textoEnvios =
      megas <= 0
        ? "🔴 Esgotado"
        : envios > 0
          ? `${envios}${semLimite ? " (+ SIMs sem limite)" : ""}`
          : semLimite
            ? "sem limite definido"
            : "🔴 Esgotado";

    await sendReply(
      [
        `${megas > 0 || saldo > 0 ? "🟢" : "🔴"} *DISPONIBILIDADE*`,
        `────────────────────────`,
        `🌐 *Megas:* ${megas > 0 ? fmtMegas(megas) : "🔴 Esgotado"}`,
        `📤 *Envios restantes:* ${textoEnvios}`,
        `💰 *Saldo:* ${saldo > 0 ? fmtMt(saldo) : "🔴 Esgotado"}`,
        `────────────────────────`,
        `⏰ Atualizado: ${horario()}`,
        ``,
        `ℹ️ Assim que os megas acabarem, o administrador fará a reposição.`,
      ].join("\n"),
    );
  },
};
