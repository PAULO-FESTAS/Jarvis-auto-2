/**
 * Ver pendências, a partir do grupo de gestão.
 * Uso: .pendentes      -> todos os grupos
 *      .pendentes 2    -> só o grupo nº 2
 * Pasta: src/commands/admin/pendentes.js
 */
import { PREFIX } from "../../config.js";
import { getCentral } from "../../utils/centrals.js";
import { getGestao } from "../../utils/gestao.js";
import { grupoPorIndice } from "../../utils/grupos.js";
import { textoPendentes } from "../../utils/pendentes.js";

export default {
  name: "pendentes",
  description: "No grupo de gestão: mostra as pendências (ex: .pendentes ou .pendentes 2)",
  commands: ["pendentes"],
  usage: `${PREFIX}pendentes [nº do grupo]`,
  /**
   * @param {CommandHandleProps} props
   */
  handle: async ({ remoteJid, args, sendReply, sendWarningReply }) => {
    const central = getCentral(remoteJid)?.centralCode;
    if (!central || getGestao(central) !== remoteJid) {
      return sendWarningReply("Este comando só funciona no grupo de gestão.");
    }
    try {
      let alvo = null;
      const n = Number(args?.[0]);
      if (n) {
        const g = await grupoPorIndice(central, n);
        if (!g) return sendWarningReply(`O grupo ${n} não existe. Use ${PREFIX}grupo para ver a lista.`);
        alvo = [g.jid];
      }
      await sendReply(await textoPendentes(central, alvo));
    } catch (e) {
      console.error("[pendentes] erro:", e);
      await sendWarningReply("Não consegui ler as pendências agora. Tente de novo.");
    }
  },
};
