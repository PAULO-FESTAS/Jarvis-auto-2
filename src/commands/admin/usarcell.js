// src/commands/admin/usarcell.js
// Pode ser usado de qualquer grupo da central (ex.: o de gestão):
// os nºs dos dispositivos vêm do .aparelhos e o nº do grupo vem do .grupos.
// Ordem: .usarcell [dispositivos] [grupo]
// Vários dispositivos: .usarcell 1,2 3  (o disparo tenta por esta ordem).
import { PREFIX } from "../../config.js";
import { InvalidParameterError, WarningError } from "../../errors/index.js";
import { resolveDeviceByNumber } from "../../services/firebase.js";
import { getCentral, setActiveDevice } from "../../utils/centrals.js";
import { grupoPorIndice } from "../../utils/grupos.js";

const USO =
  `Use: ${PREFIX}usarcell [nº dispositivo] [nº grupo]\n` +
  `Vários: ${PREFIX}usarcell 1,2 [nº grupo] (tenta pela ordem indicada)\n` +
  `Ex: ${PREFIX}usarcell 1,2 3\n` +
  `Dispositivos: ${PREFIX}aparelhos | Grupos: ${PREFIX}grupos`;

export default {
  name: "usarcell",
  description: "Define qual(is) aparelho(s) um grupo da central usa por padrão.",
  commands: ["usarcell"],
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

    // O ÚLTIMO número é o grupo; tudo o que vem antes são os dispositivos.
    // "1,2 3", "1, 2 3" ou "1 2 3": dispositivos 1 e 2, grupo 3.
    const args = fullArgs.trim().split(/\s+/).filter(Boolean);
    if (args.length < 2 || !/^\d+$/.test(args[args.length - 1])) {
      throw new InvalidParameterError(USO);
    }

    const nGrupo = parseInt(args[args.length - 1], 10);
    const nums = [
      ...new Set(
        args
          .slice(0, -1)
          .join(",")
          .split(/[,\s]+/)
          .filter(Boolean)
          .map((x) => parseInt(x, 10)),
      ),
    ];

    if (!nGrupo || nGrupo <= 0 || !nums.length || nums.some((n) => !n || n <= 0)) {
      throw new InvalidParameterError(USO);
    }

    const grupo = await grupoPorIndice(central.centralCode, nGrupo);
    if (!grupo) {
      throw new WarningError(`Grupo ${nGrupo} não existe. Use ${PREFIX}grupos para ver a lista.`);
    }

    const devices = [];
    for (const n of nums) {
      const device = await resolveDeviceByNumber(central.centralCode, n);
      if (!device) {
        throw new WarningError(
          `Dispositivo ${n} não encontrado! Use ${PREFIX}aparelhos para ver a lista.`,
        );
      }
      devices.push({ n, device });
    }

    if (!setActiveDevice(grupo.jid, nums)) {
      throw new WarningError(
        `O grupo *${grupo.nome}* não está vinculado a uma central. Use .ativarauto nele primeiro.`,
      );
    }

    const linhas = devices.map(
      (d, i) => `${nums.length > 1 ? `${i + 1}º ` : ""}Dispositivo ${d.n} (${d.device.deviceModel || "?"})`,
    );
    await sendReply(
      `✅ *Aparelho${nums.length > 1 ? "s" : ""} definido${nums.length > 1 ? "s" : ""}!*\n` +
        `O grupo *${grupo.nome}* agora usa:\n${linhas.map((l) => `• ${l}`).join("\n")}` +
        (nums.length > 1
          ? "\n\nO disparo tenta o 1º; se não tiver megas ou limite, passa ao seguinte."
          : ""),
    );
  },
};
