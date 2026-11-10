// src/commands/admin/auto.js  (pasta admin: só administradores)
// .auto semanal 2 on   -> liga o envio automático de pacotes semanais no aparelho 2
// .auto semanal 2 off  -> desliga
// .auto semanal 2      -> mostra o estado desse tipo no aparelho 2
// .auto 2              -> mostra o estado de todos os tipos no aparelho 2
// Tipos: diario, semanal, mensal, ilimitado.
import { PREFIX } from "../../config.js";
import { InvalidParameterError, WarningError } from "../../errors/index.js";
import { resolveDeviceByNumber } from "../../services/firebase.js";
import { getCentral } from "../../utils/centrals.js";
import {
  TIPOS_CONFIGURAVEIS,
  autoTipoLigado,
  definirAutoTipo,
  estadoAutoTipos,
} from "../../utils/autoTipos.js";

const USO =
  `Use: ${PREFIX}auto <tipo> <aparelho> on | off\n` +
  `Tipos: ${TIPOS_CONFIGURAVEIS.join(", ")}\n` +
  `Ex: ${PREFIX}auto semanal 2 on\n` +
  `Ver o estado: ${PREFIX}auto 2`;

const ROTULO = { diario: "Diário", semanal: "Semanal", mensal: "Mensal", ilimitado: "Ilimitado", saldo: "Saldo" };
const bola = (v) => (v ? "🟢 ligado" : "🔴 desligado");

export default {
  name: "auto",
  description: "Liga ou desliga o envio automático por tipo de pacote, por aparelho.",
  commands: ["auto"],
  usage: USO,

  /**
   * @param {CommandHandleProps} props
   */
  handle: async ({ fullArgs, remoteJid, isGroup, sendReply }) => {
    if (!isGroup) throw new WarningError("Este comando só funciona em grupos!");

    const central = getCentral(remoteJid);
    if (!central) throw new WarningError("Este grupo ainda não está vinculado a uma central.");
    const codigo = central.centralCode;

    // Lê do fullArgs (como o .autosell e o .usarcell): o "args" pode vir separado por / | ,
    const tokens = String(fullArgs || "").trim().toLowerCase().split(/\s+/).filter(Boolean);

    const tipo = tokens.find((t) => TIPOS_CONFIGURAVEIS.includes(t));
    const acao = tokens.find((t) => ["on", "off"].includes(t));
    const n = parseInt(tokens.find((t) => /^\d+$/.test(t)) ?? "", 10);

    if (!n || n < 1) throw new InvalidParameterError(USO);

    let device = null;
    try {
      device = await resolveDeviceByNumber(codigo, n);
    } catch {
      /* trata abaixo */
    }
    if (!device) throw new WarningError(`O aparelho ${n} não existe nesta central.`);
    const nome = `*${device.deviceModel || `aparelho ${n}`}* (${n})`;

    // .auto 2  -> estado de todos os tipos
    if (!tipo) {
      const e = estadoAutoTipos(codigo, n);
      return sendReply(
        [`⚙️ Envio automático — ${nome}`, ...TIPOS_CONFIGURAVEIS.map((t) => `${ROTULO[t]}: ${bola(e[t])}`)].join("\n"),
      );
    }

    // .auto semanal 2  -> estado desse tipo
    if (!acao) {
      return sendReply(`⚙️ ${ROTULO[tipo]} em ${nome}: ${bola(autoTipoLigado(codigo, n, tipo))}`);
    }

    const ligar = acao === "on";
    await definirAutoTipo(codigo, n, tipo, ligar);

    return sendReply(
      ligar
        ? `🟢 Envio automático *${ROTULO[tipo]}* *ligado* em ${nome}.\n` +
            "Os pedidos desse tipo passam a ser enviados sozinhos a este aparelho."
        : `🔴 Envio automático *${ROTULO[tipo]}* *desligado* em ${nome}.\n` +
            "Os pedidos desse tipo, se nenhum aparelho do grupo estiver ligado, ficam manuais.",
    );
  },
};
