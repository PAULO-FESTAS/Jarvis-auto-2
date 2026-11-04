// src/commands/admin/remcell.js  (pasta admin: só administradores)
// Tira aparelhos de um grupo da central (o contrário do .usarcell).
//   .remcell 1 3      tira o dispositivo 1 do grupo 3
//   .remcell 1,2 3    tira os dispositivos 1 e 2 do grupo 3
//   .remcell 1        tira o dispositivo 1 de TODOS os grupos da central
//   .remcell todos    tira TODOS os dispositivos de TODOS os grupos da central
//   .remcell todos 3  tira todos os dispositivos do grupo 3
// O nº do grupo vem do .grupos e os nºs dos dispositivos vêm do .aparelhos.
import { PREFIX } from "../../config.js";
import { InvalidParameterError, WarningError } from "../../errors/index.js";
import {
  getActiveDevices,
  getCentral,
  getTodasCentrais,
  removerAparelhos,
} from "../../utils/centrals.js";
import { grupoPorIndice } from "../../utils/grupos.js";

const USO =
  `Use: ${PREFIX}remcell [dispositivos] [nº grupo]\n` +
  `${PREFIX}remcell 1 3 (tira o dispositivo 1 do grupo 3)\n` +
  `${PREFIX}remcell 1,2 3 (tira os dispositivos 1 e 2 do grupo 3)\n` +
  `${PREFIX}remcell 1 (tira o dispositivo 1 de todos os grupos)\n` +
  `${PREFIX}remcell todos (tira todos os dispositivos de todos os grupos)\n` +
  `Grupos: ${PREFIX}grupos | Dispositivos: ${PREFIX}aparelhos`;

export default {
  name: "remcell",
  description: "Tira aparelho(s) de um grupo da central, ou de todos os grupos.",
  commands: ["remcell"],
  usage: USO,
  /**
   * @param {CommandHandleProps} props
   */
  handle: async ({ fullArgs, remoteJid, isGroup, sendReply }) => {
    if (!isGroup) {
      throw new WarningError("Este comando só funciona em grupos!");
    }

    const central = getCentral(remoteJid);
    if (!central) {
      throw new WarningError(
        "Este grupo ainda não está vinculado a uma central. Use .ativarauto primeiro.",
      );
    }

    const args = fullArgs.trim().split(/\s+/).filter(Boolean);
    if (!args.length) throw new InvalidParameterError(USO);

    // Um só argumento = dispositivos em todos os grupos.
    // Com mais, o ÚLTIMO é o grupo e o resto são os dispositivos.
    const tokensDisp = args.length === 1 ? args : args.slice(0, -1);
    const tokenGrupo = args.length === 1 ? null : args[args.length - 1].toLowerCase();

    // Dispositivos: "todos" ou números ("1", "1,2", "1, 2", "1 2").
    let nums = null; // null = todos os dispositivos
    if (!(tokensDisp.length === 1 && tokensDisp[0].toLowerCase() === "todos")) {
      nums = [
        ...new Set(
          tokensDisp
            .join(",")
            .split(/[,\s]+/)
            .filter(Boolean)
            .map((x) => parseInt(x, 10)),
        ),
      ];
      if (!nums.length || nums.some((n) => !n || n <= 0)) throw new InvalidParameterError(USO);
    }

    // Grupos: o indicado, ou todos os da central.
    let alvos;
    if (tokenGrupo === null || tokenGrupo === "todos") {
      alvos = Object.entries(getTodasCentrais())
        .filter(([, d]) => d.centralCode === central.centralCode)
        .map(([jid, d]) => ({ jid, nome: d.nome || jid }));
    } else {
      if (!/^\d+$/.test(tokenGrupo) || Number(tokenGrupo) <= 0) {
        throw new InvalidParameterError(USO);
      }
      const grupo = await grupoPorIndice(central.centralCode, Number(tokenGrupo));
      if (!grupo) {
        throw new WarningError(
          `Grupo ${tokenGrupo} não existe. Use ${PREFIX}grupos para ver a lista.`,
        );
      }
      alvos = [{ jid: grupo.jid, nome: grupo.nome }];
    }

    const alteracoes = [];
    for (const g of alvos) {
      const removidos = removerAparelhos(g.jid, nums);
      if (removidos.length) alteracoes.push({ ...g, removidos });
    }

    if (!alteracoes.length) {
      await sendReply(
        nums
          ? `ℹ️ Nenhum grupo estava a usar o dispositivo ${nums.join(", ")}. Nada foi alterado.`
          : "ℹ️ Nenhum grupo tinha aparelho definido. Nada foi alterado.",
      );
      return;
    }

    // Mostra o que cada grupo ainda usa (ou se ficou sem aparelho).
    let algumSemAparelho = false;
    const linhas = alteracoes.map((a) => {
      const ficam = getActiveDevices(a.jid);
      if (!ficam.length) algumSemAparelho = true;
      return (
        `• *${a.nome}*: tirou ${a.removidos.join(", ")} → ` +
        (ficam.length ? `ainda usa ${ficam.join(", ")}` : "⚠️ ficou sem aparelho")
      );
    });

    await sendReply(
      `✅ *Aparelho(s) removido(s)!*\n${linhas.join("\n")}` +
        (algumSemAparelho
          ? `\n\n⚠️ Grupo sem aparelho não envia automático. Defina outro com ${PREFIX}usarcell.`
          : ""),
    );
  },
};
