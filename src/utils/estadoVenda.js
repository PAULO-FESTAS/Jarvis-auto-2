// src/utils/estadoVenda.js
// Mostra o estado das vendas de um grupo: pedidos de hoje, fila, pendências e envios em andamento.
import { get, ref, fmtMt } from "./comprovativos.js";

const FUSO = "Africa/Maputo";
const dia = (ms) => new Intl.DateTimeFormat("en-CA", { timeZone: FUSO }).format(new Date(ms)); // AAAA-MM-DD
const hora = (ms) =>
  new Intl.DateTimeFormat("pt-PT", { timeZone: FUSO, hour: "2-digit", minute: "2-digit" }).format(new Date(ms));
const minutos = (ms) => Math.max(0, Math.round((Date.now() - ms) / 60000));
const soma = (l) => l.reduce((t, p) => t + (Number(p.valor) || 0), 0);

const CONCLUIDOS = ["CONCLUIDO", "CONCLUIDO_MANUAL"];

export async function estadoVenda(central, remoteJid) {
  const [pedSnap, filaSnap, pendSnap, awSnap] = await Promise.all([
    get(ref(null, `pedidos_aprovados/${central}`)),
    get(ref(null, `fila_pedidos/${central}`)),
    get(ref(null, `comprovantes_pendentes/${central}`)),
    get(ref(null, `aguardando_numero/${central}`)),
  ]);

  const doGrupo = (o) => Object.entries(o || {}).filter(([, v]) => v?.remoteJid === remoteJid);

  const hoje = dia(Date.now());
  const pedidos = doGrupo(pedSnap.val())
    .map(([k, p]) => ({ ...p, msgId: k }))
    .filter((p) => dia(p.criadoEm || 0) === hoje)
    .sort((a, b) => (a.criadoEm || 0) - (b.criadoEm || 0));

  const por = (...st) => pedidos.filter((p) => st.includes(p.status));
  const concluidos = por(...CONCLUIDOS);
  const andamento = por("EM_ANDAMENTO");
  const aguardando = por("AGUARDANDO");
  const naFila = por("NA_FILA");
  const cancelados = por("CANCELADO");

  const pendentes = doGrupo(pendSnap.val());
  const aguardandoNumero = doGrupo(awSnap.val());

  const L = [];
  L.push("📊 *Estado das vendas — hoje*", "");
  L.push(`✅ Concluídos: *${concluidos.length}* — ${fmtMt(soma(concluidos))}`);
  L.push(`🔄 Em andamento: *${andamento.length}*`);
  L.push(`⏳ Na fila (sem megas/limite): *${naFila.length}*`);
  L.push(`🧑‍💼 Aguardando atendimento manual: *${aguardando.length}*`);
  if (cancelados.length) L.push(`🚫 Cancelados: *${cancelados.length}*`);
  L.push("");
  L.push(`🧾 Comprovativos à espera do SMS: *${pendentes.length}*`);
  L.push(`📱 Clientes a enviar o número: *${aguardandoNumero.length}*`);

  const detalhe = (titulo, lista) => {
    if (!lista.length) return;
    L.push("", titulo);
    for (const p of lista.slice(0, 8)) {
      const cliente = String(p.jid || "").split("@")[0];
      L.push(`• ${p.pacote || "—"} · ${fmtMt(p.valor)} · ${cliente} · há ${minutos(p.criadoEm || 0)} min`);
    }
    if (lista.length > 8) L.push(`… e mais ${lista.length - 8}`);
  };

  detalhe("*⏳ Fila*", naFila);
  detalhe("*🔄 Em andamento*", andamento);
  detalhe("*🧑‍💼 Precisam de atendimento*", aguardando);

  const ultimo = concluidos.at(-1);
  if (ultimo) L.push("", `🕐 Última venda concluída: ${hora(ultimo.atualizadoEm || ultimo.criadoEm)}`);

  if (!pedidos.length && !pendentes.length && !aguardandoNumero.length) {
    L.push("", "Nenhum movimento hoje neste grupo.");
  }
  return L.join("\n");
}

/* Exemplo de comando (adapte ao formato dos seus outros comandos):

import { estadoVenda } from "../utils/estadoVenda.js";
import { getCentral } from "../utils/centrals.js";

export default {
  name: "estado",
  async execute({ remoteJid, enviar }) {
    const central = getCentral(remoteJid)?.centralCode;
    if (!central) return enviar(remoteJid, "Este grupo não está vinculado a nenhuma central.");
    await enviar(remoteJid, await estadoVenda(central, remoteJid));
  },
};
*/
