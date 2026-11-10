// src/commands/admin/autosms.js  (pasta admin: só administradores)
// .autosms          -> situação: ativação, expiração e grupos ligados/desligados
// .autosms 2        -> situação do grupo 2
// .autosms 2 on|off -> liga ou desliga o AutoSms no grupo 2 (o nº é o do .grupos)
import { PREFIX } from "../../config.js";
import { InvalidParameterError, WarningError } from "../../errors/index.js";
import { getCentral } from "../../utils/centrals.js";
import { definirGrupoSms, fmtDataSms, grupoSmsLigado, licencaSms } from "../../utils/autoSms.js";
import { grupoPorIndice, listarGrupos } from "../../utils/grupos.js";

const USO = `Use: ${PREFIX}autosms [nº do grupo] on | off\nEx: ${PREFIX}autosms 2 on\nVeja os números com ${PREFIX}grupos`;
const bola = (v) => (v ? "🟢 ligado" : "🔴 desligado");

export default {
  name: "autosms",
  description: "Mostra a situação do AutoSms e liga ou desliga por grupo.",
  commands: ["autosms"],
  usage: USO,

  /**
   * @param {CommandHandleProps} props
   */
  handle: async ({ fullArgs, remoteJid, isGroup, sendReply }) => {
    if (!isGroup) throw new WarningError("Este comando só funciona em grupos!");

    const central = getCentral(remoteJid);
    if (!central) throw new WarningError("Este grupo ainda não está vinculado a uma central.");
    const codigo = central.centralCode;

    const args = String(fullArgs || "").trim().toLowerCase().split(/\s+/).filter(Boolean);
    const lic = licencaSms(codigo);

    // ---- situação geral ----
    if (!args.length) {
      const grupos = await listarGrupos(codigo);
      const linhas = ["📩 *AUTOSMS*", "────────────────"];

      if (!lic.expiraEm) {
        linhas.push("🔴 Sem licença ativa.");
      } else {
        linhas.push(`📅 Ativado: ${fmtDataSms(lic.ativadoEm)}`);
        linhas.push(
          lic.valida
            ? `⏳ Expira: ${fmtDataSms(lic.expiraEm)} (faltam ${lic.diasRestantes} dia${lic.diasRestantes === 1 ? "" : "s"})`
            : `🔴 Expirou: ${fmtDataSms(lic.expiraEm)}`,
        );
      }

      linhas.push("", "*Grupos*");
      if (!grupos.length) linhas.push("Nenhum grupo registado.");
      for (const [i, g] of grupos.entries()) {
        linhas.push(`${i + 1}. ${g.nome} — ${bola(lic.grupos[String(g.jid).replace(/[.#$\[\]\/]/g, "_")] === true)}`);
      }
      if (!lic.valida) linhas.push("", "ℹ️ Sem licença no prazo, o AutoSms não funciona em nenhum grupo.");
      linhas.push("", `💡 ${PREFIX}autosms 2 on | off`);
      return sendReply(linhas.join("\n"));
    }

    const n = parseInt(args[0], 10);
    if (!n) throw new InvalidParameterError(USO);

    const grupo = await grupoPorIndice(codigo, n);
    if (!grupo) throw new WarningError(`Grupo ${n} não existe. Use ${PREFIX}grupos para ver a lista.`);
    const nome = `*${grupo.nome}*`;

    const acao = args[1];
    if (!acao) {
      return sendReply(`📩 AutoSms em ${nome}: ${bola(grupoSmsLigado(codigo, grupo.jid))}`);
    }

    if (acao === "off") {
      await definirGrupoSms(codigo, grupo.jid, false);
      return sendReply(`🔴 AutoSms *desligado* em ${nome}.`);
    }

    if (acao === "on") {
      if (!lic.valida) {
        throw new WarningError(
          lic.expiraEm
            ? `A licença do AutoSms expirou em ${fmtDataSms(lic.expiraEm)}. Fale com o suporte para renovar.`
            : "Esta central não tem licença do AutoSms. Fale com o suporte para ativar.",
        );
      }
      await definirGrupoSms(codigo, grupo.jid, true);
      return sendReply(`🟢 AutoSms *ligado* em ${nome}.\n⏳ Licença até ${fmtDataSms(lic.expiraEm)}.`);
    }

    throw new InvalidParameterError(USO);
  },
};
