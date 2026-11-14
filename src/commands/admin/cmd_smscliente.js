// src/commands/admin/cmd_smscliente.js  (pasta admin: só administradores)
// .smscliente          -> situação do AutoSms de clientes por grupo
// .smscliente 2        -> situação do grupo 2
// .smscliente 2 on|off -> liga ou desliga no grupo 2 (o nº é o do .grupos)
// Interruptor independente do .autosms (SMS oficiais). Usa a mesma licença.
import { PREFIX } from "../../config.js";
import { InvalidParameterError, WarningError } from "../../errors/index.js";
import { getCentral } from "../../utils/centrals.js";
import {
  definirGrupoSmsCliente,
  fmtDataSms,
  grupoSmsClienteLigado,
  licencaSms,
} from "../../utils/autoSms.js";
import { grupoPorIndice, listarGrupos } from "../../utils/grupos.js";

const USO = `Use: ${PREFIX}smscliente [nº do grupo] on | off\nEx: ${PREFIX}smscliente 2 on\nVeja os números com ${PREFIX}grupos`;
const bola = (v) => (v ? "🟢 ligado" : "🔴 desligado");

export default {
  name: "smscliente",
  description: "Liga ou desliga o AutoSms dos SMS enviados pelos clientes, por grupo.",
  commands: ["smscliente"],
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

    if (!args.length) {
      const grupos = await listarGrupos(codigo);
      const linhas = ["📲 *SMS DE CLIENTES*", "────────────────"];
      linhas.push(
        !lic.expiraEm
          ? "🔴 Sem licença ativa."
          : lic.valida
            ? `⏳ Licença até ${fmtDataSms(lic.expiraEm)} (faltam ${lic.diasRestantes} dia${lic.diasRestantes === 1 ? "" : "s"})`
            : `🔴 Licença expirou: ${fmtDataSms(lic.expiraEm)}`,
      );
      linhas.push("", "*Grupos*");
      if (!grupos.length) linhas.push("Nenhum grupo registado.");
      for (const [i, g] of grupos.entries()) {
        linhas.push(`${i + 1}. ${g.nome} — ${bola(grupoSmsClienteLigado(codigo, g.jid))}`);
      }
      linhas.push("", `💡 ${PREFIX}smscliente 2 on | off`);
      return sendReply(linhas.join("\n"));
    }

    const n = parseInt(args[0], 10);
    if (!n) throw new InvalidParameterError(USO);

    const grupo = await grupoPorIndice(codigo, n);
    if (!grupo) throw new WarningError(`Grupo ${n} não existe. Use ${PREFIX}grupos para ver a lista.`);
    const nome = `*${grupo.nome}*`;

    const acao = args[1];
    if (!acao) return sendReply(`📲 SMS de clientes em ${nome}: ${bola(grupoSmsClienteLigado(codigo, grupo.jid))}`);

    if (acao === "off") {
      await definirGrupoSmsCliente(codigo, grupo.jid, false);
      return sendReply(`🔴 SMS de clientes *desligado* em ${nome}.`);
    }

    if (acao === "on") {
      if (!lic.valida) {
        throw new WarningError(
          lic.expiraEm
            ? `A licença do AutoSms expirou em ${fmtDataSms(lic.expiraEm)}. Fale com o suporte para renovar.`
            : "Esta central não tem licença do AutoSms. Fale com o suporte para ativar.",
        );
      }
      await definirGrupoSmsCliente(codigo, grupo.jid, true);
      return sendReply(`🟢 SMS de clientes *ligado* em ${nome}.\n⏳ Licença até ${fmtDataSms(lic.expiraEm)}.`);
    }

    throw new InvalidParameterError(USO);
  },
};
