/**
 * Limpar pendências, a partir do grupo de gestão.
 * Uso: .limparpendentes 2      -> limpa só o grupo nº 2
 *      .limparpendentes todos  -> limpa todos os grupos
 * Pasta: src/commands/admin/limparpendentes.js
 */
import { PREFIX } from "../../config.js";
import { getCentral } from "../../utils/centrals.js";
import { getGestao } from "../../utils/gestao.js";
import { grupoPorIndice } from "../../utils/grupos.js";
import { limparPendentes } from "../../utils/pendentes.js";

export default {
  name: "limparpendentes",
  description: "No grupo de gestão: cancela pendências (ex: .limparpendentes 2 ou .limparpendentes todos)",
  commands: ["limparpendentes"],
  usage: `${PREFIX}limparpendentes <nº do grupo | todos>`,
  /**
   * @param {CommandHandleProps} props
   */
  handle: async ({ remoteJid, args, sendReply, sendWarningReply }) => {
    const central = getCentral(remoteJid)?.centralCode;
    if (!central || getGestao(central) !== remoteJid) {
      return sendWarningReply("Este comando só funciona no grupo de gestão.");
    }
    try {
      const arg = String(args?.[0] || "").toLowerCase();
      let alvo = null;
      let nome = "todos os grupos";

      if (arg !== "todos") {
        const n = Number(arg);
        if (!n) return sendWarningReply(`Indique o grupo ou "todos". Ex: ${PREFIX}limparpendentes 2`);
        const g = await grupoPorIndice(central, n);
        if (!g) return sendWarningReply(`O grupo ${n} não existe. Use ${PREFIX}grupo para ver a lista.`);
        alvo = [g.jid];
        nome = g.nome;
      }

      const r = await limparPendentes(central, alvo);
      await sendReply(
        [
          `🧹 *Pendências limpas* — ${nome}`,
          "",
          `📦 Pedidos cancelados: *${r.pedidos}*`,
          `🧾 Comprovativos à espera: *${r.comprovativos}*`,
          `📱 Números à espera: *${r.numeros}*`,
          ...(r.mantidos ? [`🔄 Em andamento (mantidos): *${r.mantidos}*`] : []),
          "",
          "⚠️ O dinheiro não foi devolvido às carteiras.",
        ].join("\n"),
      );
    } catch (e) {
      console.error("[limparpendentes] erro:", e);
      await sendWarningReply("Não consegui limpar as pendências agora. Tente de novo.");
    }
  },
};
