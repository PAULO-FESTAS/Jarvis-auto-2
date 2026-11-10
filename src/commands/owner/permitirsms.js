// src/commands/owner/permitirsms.js  (pasta owner: só o dono)
// .permitirsms VD-586696 30  -> dá 30 dias de AutoSms à central (substitui o prazo atual, não soma)
// .permitirsms VD-586696 0   -> retira a licença
// .permitirsms VD-586696     -> mostra a situação da central
import { PREFIX } from "../../config.js";
import { InvalidParameterError, WarningError } from "../../errors/index.js";
import { listarCentrais } from "../../utils/centrals.js";
import { definirLicencaSms, fmtDataSms, licencaSms } from "../../utils/autoSms.js";

const USO = `Use: ${PREFIX}permitirsms <VD-código> <dias>\nEx: ${PREFIX}permitirsms VD-586696 30\nPara retirar: ${PREFIX}permitirsms VD-586696 0`;

const resumo = (codigo, l) =>
  !l.expiraEm
    ? `📩 *AutoSms* — ${codigo}\n🔴 Sem licença.`
    : [
        `📩 *AutoSms* — ${codigo}`,
        `📅 Ativado: ${fmtDataSms(l.ativadoEm)}`,
        l.valida
          ? `⏳ Expira: ${fmtDataSms(l.expiraEm)} (faltam ${l.diasRestantes} dia${l.diasRestantes === 1 ? "" : "s"})`
          : `🔴 Expirou: ${fmtDataSms(l.expiraEm)}`,
      ].join("\n");

export default {
  name: "permitirsms",
  description: "Dá (ou retira) o prazo de AutoSms a uma central.",
  commands: ["permitirsms"],
  usage: USO,

  /**
   * @param {CommandHandleProps} props
   */
  handle: async ({ fullArgs, sendReply }) => {
    const [cod, d] = String(fullArgs || "").trim().split(/\s+/).filter(Boolean);
    if (!cod) throw new InvalidParameterError(USO);

    const codigo = cod.toUpperCase();
    if (!/^VD-\d+$/.test(codigo) || !listarCentrais().includes(codigo)) {
      throw new WarningError(`Central ${cod} não encontrada.`);
    }

    // sem dias: só mostra a situação
    if (d === undefined) return sendReply(resumo(codigo, licencaSms(codigo)));

    if (!/^\d+$/.test(d) || Number(d) > 3650) {
      throw new InvalidParameterError(`Dias inválidos.\n${USO}`);
    }
    const dias = Number(d);

    if (!(await definirLicencaSms(codigo, dias))) {
      throw new WarningError("Não consegui gravar no Firebase. Tente de novo.");
    }

    if (dias === 0) return sendReply(`🔴 Licença do AutoSms *retirada* em ${codigo}.`);
    return sendReply(`✅ Licença concedida: *${dias} dia${dias === 1 ? "" : "s"}*.\n\n${resumo(codigo, licencaSms(codigo))}`);
  },
};
