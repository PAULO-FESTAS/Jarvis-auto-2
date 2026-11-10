/**
 * Estado das vendas de um grupo, pedido a partir do grupo de gestão.
 * Uso: .grupo      -> lista os grupos (com o número)
 *      .grupo 1    -> estado das vendas de hoje do grupo nº 1
 * Pasta: src/commands/admin/grupo.js
 */
import { PREFIX } from "../../config.js";
import { getCentral } from "../../utils/centrals.js";
import { getGestao } from "../../utils/gestao.js";
import { grupoPorIndice, listarGrupos } from "../../utils/grupos.js";
import { estadoVenda } from "../../utils/estadoVenda.js";

export default {
  name: "grupo",
  description: "No grupo de gestão: mostra o estado das vendas de um grupo (ex: .grupo 1)",
  commands: ["grupo", "estado"],
  usage: `${PREFIX}grupo 1`,
  /**
   * @param {CommandHandleProps} props
   */
  handle: async ({ remoteJid, args, sendReply, sendWarningReply }) => {
    const central = getCentral(remoteJid)?.centralCode;
    if (!central || getGestao(central) !== remoteJid) {
      return sendWarningReply("Este comando só funciona no grupo de gestão.");
    }

    try {
      const n = Number(String(args?.[0] || "").trim());

      if (!n) {
        const lista = await listarGrupos(central);
        if (!lista.length) return sendWarningReply("Ainda não há grupos de vendas registados.");
        return sendReply(
          [
            "📋 *Grupos de vendas*",
            "",
            ...lista.map((g, i) => `${i + 1}. ${g.nome}`),
            "",
            `💡 ${PREFIX}grupo 1 — ver o estado do grupo 1`,
          ].join("\n"),
        );
      }

      const g = await grupoPorIndice(central, n);
      if (!g) return sendWarningReply(`O grupo ${n} não existe. Use ${PREFIX}grupo para ver a lista.`);

      const corpo = await estadoVenda(central, g.jid);
      await sendReply(`🏷️ *${g.nome}*\n\n${corpo}`);
    } catch (e) {
      console.error("[grupo] erro:", e);
      await sendWarningReply("Não consegui ler o estado das vendas agora. Tente de novo.");
    }
  },
};
