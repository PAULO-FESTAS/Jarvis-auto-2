// src/utils/pendentes.js
// Tudo o que está "pendente" numa central: pedidos por atender, fila, comprovativos à espera e números por enviar.
import { chave, fmtMt, get, ref, remove, update } from "./comprovativos.js";
import { listarGrupos } from "./grupos.js";

const hora = (ms) =>
  new Intl.DateTimeFormat("pt-PT", { timeZone: "Africa/Maputo", hour: "2-digit", minute: "2-digit" }).format(new Date(ms));
const min = (ms) => Math.max(0, Math.round((Date.now() - (ms || Date.now())) / 60000));
const idsDe = (p) => (p.ids || (p.id ? [p.id] : [])).map((x) => (typeof x === "string" ? x : x.id));

// Pedidos que a limpeza pode cancelar. EM_ANDAMENTO fica de fora: o APK pode estar a entregar.
const LIMPAVEIS = ["AGUARDANDO", "NA_FILA"];

async function ler(central) {
  const [ped, pend, aw] = await Promise.all([
    get(ref(null, `pedidos_aprovados/${central}`)),
    get(ref(null, `comprovantes_pendentes/${central}`)),
    get(ref(null, `aguardando_numero/${central}`)),
  ]);
  return { ped: ped.val() || {}, pend: pend.val() || {}, aw: aw.val() || {} };
}

// jidsAlvo = null -> todos os grupos; senão lista de jids.
export async function coletarPendentes(central, jidsAlvo = null) {
  const { ped, pend, aw } = await ler(central);
  const ok = (jid) => !jidsAlvo || jidsAlvo.includes(jid);
  return {
    pedidos: Object.entries(ped)
      .filter(([, p]) => ok(p.remoteJid) && [...LIMPAVEIS, "EM_ANDAMENTO"].includes(p.status))
      .map(([msgId, p]) => ({ ...p, msgId })),
    comprovativos: Object.entries(pend).filter(([, p]) => ok(p.remoteJid)).map(([k, p]) => ({ ...p, k })),
    numeros: Object.entries(aw).filter(([, p]) => ok(p.remoteJid)).map(([k, p]) => ({ ...p, k })),
  };
}

export async function textoPendentes(central, jidsAlvo = null) {
  const { pedidos, comprovativos, numeros } = await coletarPendentes(central, jidsAlvo);
  if (!pedidos.length && !comprovativos.length && !numeros.length) return "✅ *Sem pendências!*";

  const grupos = await listarGrupos(central);
  const rotulo = (jid) => {
    const i = grupos.findIndex((g) => g.jid === jid);
    return i >= 0 ? `${i + 1}. ${grupos[i].nome}` : String(jid);
  };

  const porGrupo = new Map();
  const bloco = (jid) => {
    if (!porGrupo.has(jid)) porGrupo.set(jid, []);
    return porGrupo.get(jid);
  };

  const rot = { NA_FILA: "⏳ Fila", AGUARDANDO: "🧑‍💼 Manual", EM_ANDAMENTO: "🔄 Em andamento" };
  for (const p of pedidos.sort((a, b) => (a.criadoEm || 0) - (b.criadoEm || 0))) {
    bloco(p.remoteJid).push(
      `${rot[p.status]}: ${p.pacote || "—"} · ${fmtMt(p.valor)} · ${String(p.jid).split("@")[0]} · há ${min(p.criadoEm)} min`,
    );
  }
  for (const p of comprovativos) {
    bloco(p.remoteJid).push(`🧾 Aguarda SMS: ${idsDe(p).join(", ")} · há ${min(p.criadoEm)} min`);
  }
  for (const p of numeros) {
    bloco(p.remoteJid).push(`📱 Aguarda número: ${fmtMt(p.valor)} · ${String(p.jid).split("@")[0]} · há ${min(p.criadoEm)} min`);
  }

  const L = ["📌 *Pendências*"];
  for (const [jid, linhas] of porGrupo) {
    L.push("", `🏷️ *${rotulo(jid)}*`, ...linhas.slice(0, 10));
    if (linhas.length > 10) L.push(`… e mais ${linhas.length - 10}`);
  }
  L.push("", `🕐 ${hora(Date.now())}`);
  return L.join("\n");
}

// Cancela pedidos AGUARDANDO/NA_FILA e apaga comprovativos e números à espera.
// Não devolve dinheiro à carteira e não mexe em pedidos EM_ANDAMENTO.
export async function limparPendentes(central, jidsAlvo = null) {
  const { pedidos, comprovativos, numeros } = await coletarPendentes(central, jidsAlvo);
  const agora = Date.now();
  const r = { pedidos: 0, comprovativos: 0, numeros: 0, mantidos: 0 };

  for (const p of pedidos) {
    if (!LIMPAVEIS.includes(p.status)) {
      r.mantidos++;
      continue;
    }
    await update(ref(null, `pedidos_aprovados/${central}/${chave(p.msgId)}`), {
      status: "CANCELADO",
      atualizadoEm: agora,
      canceladoPor: "LIMPAR_PENDENTES",
    });
    await remove(ref(null, `fila_pedidos/${central}/${chave(p.msgId)}`));
    for (const id of p.ids || []) {
      await update(ref(null, `comprovantes_usados/${central}/${chave(id)}`), { status: "CANCELADO" });
    }
    r.pedidos++;
  }
  for (const p of comprovativos) {
    await remove(ref(null, `comprovantes_pendentes/${central}/${p.k}`));
    r.comprovativos++;
  }
  for (const p of numeros) {
    await remove(ref(null, `aguardando_numero/${central}/${p.k}`));
    r.numeros++;
  }
  return r;
}
