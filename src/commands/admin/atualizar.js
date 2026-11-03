// src/commands/admin/atualizar.js  (pasta admin: só administradores)
// .atualizar chips [dispositivo]
// Recomeça os dois chips de um aparelho: 10 GB de megas e 0/10 envios em cada SIM.
// Depois o sistema processa a fila de pedidos sozinho.
import { PREFIX } from "../../config.js";
import { InvalidParameterError, WarningError } from "../../errors/index.js";
import { resolveDeviceByNumber } from "../../services/firebase.js";
import { getCentral } from "../../utils/centrals.js";
import { fmtEnvios, fmtMegas, setMegas, setMLimite } from "../../utils/limites.js";

// ===== CONFIGURAÇÃO (mexa só aqui) =====
const MEGAS_POR_CHIP = 10 * 1024; // 10 GB
const ENVIOS_POR_CHIP = 10; // limite de envios
// =======================================

export default {
  name: "atualizar",
  description: "Recomeça os chips de um aparelho: 10 GB e 0/10 envios em cada SIM.",
  commands: ["atualizar"],
  usage: `${PREFIX}atualizar chips [dispositivo]\nEx: ${PREFIX}atualizar chips 2`,

  /**
   * @param {CommandHandleProps} props
   */
  handle: async ({ fullArgs, remoteJid, isGroup, sendReply }) => {
    if (!isGroup) throw new WarningError("Este comando só funciona em grupos!");

    const uso = `Use: ${PREFIX}atualizar chips [dispositivo]\nEx: ${PREFIX}atualizar chips 2`;
    const args = fullArgs.trim().split(/\s+/).filter(Boolean);
    if (args.length < 2 || args[0].toLowerCase() !== "chips") {
      throw new InvalidParameterError(uso);
    }

    const central = getCentral(remoteJid);
    if (!central) {
      throw new WarningError(
        "Este grupo ainda não está vinculado a uma central. Use .ativarauto primeiro.",
      );
    }

    const disp = parseInt(args[1], 10);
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

    const megas = [MEGAS_POR_CHIP, MEGAS_POR_CHIP];
    const mlimite = [
      { feitos: 0, limite: ENVIOS_POR_CHIP },
      { feitos: 0, limite: ENVIOS_POR_CHIP },
    ];

    setMegas(central.centralCode, disp, megas);
    setMLimite(central.centralCode, disp, mlimite);

    await sendReply(
      `🔄 *CHIPS ATUALIZADOS!*\n` +
        `────────────────────────\n` +
        `📱 *Aparelho:* Celular ${disp} (${device.deviceModel || "?"})\n\n` +
        `💳 *SIM 1:* ${fmtMegas(megas[0])} | ${fmtEnvios(mlimite[0])}\n` +
        `💳 *SIM 2:* ${fmtMegas(megas[1])} | ${fmtEnvios(mlimite[1])}\n\n` +
        `⚡ _Pedidos na fila serão enviados automaticamente._`,
    );
  },
};
