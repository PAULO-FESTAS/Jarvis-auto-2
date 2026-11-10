// src/commands/admin/limparcarteiras.js
// .limparcarteiras todos   -> no grupo de vendas: limpa as carteiras desse grupo
// .limparcarteiras         -> (respondendo à mensagem de um membro) limpa só a dele
// .limparcarteiras 2       -> (gestão) limpa só o grupo nº 2
// .limparcarteiras todos   -> (gestão) limpa todos os grupos
// Antes de apagar, guarda uma cópia que desaparece ao fim de 7 dias.
import { PREFIX } from "../../config.js";
import { WarningError } from "../../errors/index.js";
import { getCentral } from "../../utils/centrals.js";
import { getGestao } from "../../utils/gestao.js";
import { escopoCarteiras, jidCitado, limparCarteiras } from "../../utils/carteira.js";
import { fmtMt } from "../../utils/comprovativos.js";

const quando = (ms) =>
  new Date(ms).toLocaleString("pt-PT", {
    timeZone: "Africa/Maputo",
    hour12: false,
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });

export default {
  name: "limparcarteiras",
  description: "Apaga saldos de carteiras (guarda uma cópia durante 7 dias).",
  commands: ["limparcarteiras"],
  usage:
    `${PREFIX}limparcarteiras todos | respondendo a um membro: ${PREFIX}limparcarteiras\n` +
    `Gestão: ${PREFIX}limparcarteiras 2 | ${PREFIX}limparcarteiras todos`,

  handle: async ({ args, remoteJid, isGroup, webMessage, socket }) => {
    if (!isGroup) throw new WarningError("Este comando só funciona em grupos!");

    const central = getCentral(remoteJid)?.centralCode;
    if (!central) throw new WarningError("Este grupo ainda não está vinculado a uma central.");

    const eu = webMessage?.key?.participant?.replace(/:[0-9]+/, "") || null;
    const citado = getGestao(central) === remoteJid ? null : jidCitado(webMessage);

    const esc = await escopoCarteiras(central, remoteJid, args?.[0], { obrigatorio: !citado });
    if (esc.erro) throw new WarningError(esc.erro);

    const r = await limparCarteiras(central, { alvo: esc.alvo, jidMembro: citado, por: eu });
    if (!r.carteiras) throw new WarningError("Não há carteiras com saldo para limpar.");

    const texto = [
      `🧹 *Carteiras limpas* — ${citado ? `@${citado.split("@")[0]}` : esc.nome}`,
      "",
      `👛 Carteiras apagadas: *${r.carteiras}*`,
      `💰 Saldo removido: *${fmtMt(r.total)}*`,
      "",
      `🗂️ Cópia de segurança guardada até ${quando(r.expiraEm)} (7 dias).`,
    ].join("\n");
    return socket.sendMessage(remoteJid, { text: texto, mentions: citado ? [citado] : [] }, { quoted: webMessage });
  },
};
