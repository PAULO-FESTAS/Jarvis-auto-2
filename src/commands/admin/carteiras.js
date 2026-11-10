// src/commands/admin/carteiras.js
// .carteiras      -> no grupo de vendas: as carteiras desse grupo
//                    no grupo de gestão: as de todos os grupos
// .carteiras 2    -> (gestão) só o grupo nº 2
import { PREFIX } from "../../config.js";
import { WarningError } from "../../errors/index.js";
import { getCentral } from "../../utils/centrals.js";
import { escopoCarteiras, textoCarteiras } from "../../utils/carteira.js";

export default {
  name: "carteiras",
  description: "Mostra as carteiras (saldos) de todos os membros.",
  commands: ["carteiras"],
  usage: `${PREFIX}carteiras | ${PREFIX}carteiras 2 (no grupo de gestão)`,

  handle: async ({ args, remoteJid, isGroup, webMessage, socket }) => {
    if (!isGroup) throw new WarningError("Este comando só funciona em grupos!");

    const central = getCentral(remoteJid)?.centralCode;
    if (!central) throw new WarningError("Este grupo ainda não está vinculado a uma central.");

    const esc = await escopoCarteiras(central, remoteJid, args?.[0]);
    if (esc.erro) throw new WarningError(esc.erro);

    const texto = await textoCarteiras(central, socket, esc.alvo);
    return socket.sendMessage(remoteJid, { text: texto }, { quoted: webMessage });
  },
};
