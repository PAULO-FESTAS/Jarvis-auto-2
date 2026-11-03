// ---------------------------------------------------------------------------
// FILA DE PEDIDOS, NOVA TENTATIVA E RETOMADA AO LIGAR
// (este bloco entra no comprovativos.js no lugar do antigo criarPedido)
//
// Como funciona:
//  - Sem pacote em nenhum chip de nenhum aparelho do grupo -> o pedido vai para a FILA
//    (fila_pedidos/{central}/{pedido}). O cliente não recebe aviso da fila.
//  - A fila é processada sozinha: logo que um administrador atualiza megas, saldo ou limites,
//    à meia-noite (limites reiniciam) e a cada 1 minuto. Do pedido mais antigo para o mais novo.
//  - Passados 10 min na fila, a gestão é lembrada (uma vez por pedido).
//  - Se o aparelho der erro, tenta o outro SIM e depois os outros aparelhos do grupo.
//    Só depois chama a gestão.
//  - Cada envio fica gravado no pedido (pedidos_aprovados/.../envios). Ao ligar, o bot retoma
//    os pedidos que estavam em andamento.
// ---------------------------------------------------------------------------

const LEMBRETE_FILA_MS = 10 * 60 * 1000; // lembra a gestão dos pedidos parados na fila
const caminhoFila = (central, msgId) => `fila_pedidos/${central}/${chave(msgId)}`;
const marcarEnvio = (central, msgId, orderId, patch) =>
  update(ref(db, `${caminhoPedido(central, msgId)}/envios/${orderId}`), patch);

async function acharAparelho(central, num) {
  try {
    return await resolveDeviceByNumber(central, num);
  } catch {
    return null;
  }
}

// Reserva o SIM de cada bloco num dos aparelhos do grupo (por ordem de preferência).
// Devolve { ok: true, num, reservas } ou { ok: false, algumExiste, motivos }.
async function reservarTudo(central, aparelhos, lista) {
  let algumExiste = false;
  const motivos = [];

  for (const num of aparelhos) {
    let dev;
    try {
      dev = await resolveDeviceByNumber(central, num);
    } catch (e) {
      motivos.push(`Dispositivo ${num}: ${String(e.message)}`);
      continue;
    }
    if (!dev) {
      motivos.push(`Dispositivo ${num}: não encontrado`);
      continue;
    }
    algumExiste = true;

    const tentativa = [];
    let erro = null;
    for (const d of lista) {
      const r = reservarSim(central, num, d.mb);
      if (r.erro) {
        erro = r.erro;
        break;
      }
      tentativa.push({ ...r, d });
    }
    if (erro) {
      for (const x of tentativa) devolverSim(central, num, x.sim, x.d.mb);
      motivos.push(`Dispositivo ${num}: ${erro}`);
      continue;
    }

    return { ok: true, num, reservas: tentativa };
  }

  return { ok: false, algumExiste, motivos };
}

// Avisos da gestão depois de reservar: troca de chip e "restam 2 envios".
async function avisosReserva(central, enviar, remoteJid, num, reservas, comTroca = true) {
  for (const r of reservas) {
    if (comTroca && r.trocou) {
      await avisarGestao(central, enviar, remoteJid, [
        `🔁 Troca de chip no dispositivo ${num}: SIM ${r.trocou.de + 1} → SIM ${r.trocou.para + 1}`,
        `Motivo: ${r.trocou.motivo}`,
      ]);
    }
    if (r.restam === 2) {
      await avisarGestao(central, enviar, remoteJid, [
        `⚠️ Dispositivo ${num}, SIM ${r.sim + 1}: restam apenas 2 envios.`,
        `Atualize com ${PREFIX}atualizar chips ${num}`,
      ]);
    }
  }
}

// Chama a gestão para um envio manual.
async function pedirAdmin(central, ctx, d, motivo) {
  const { msgId, ids, enviar, remoteJid } = ctx;
  await moverPedido(central, msgId, ["EM_ANDAMENTO"], "AGUARDANDO");
  await avisarGestao(central, enviar, remoteJid, [
    ...(ids.length ? [`🔎 ID: ${ids.join(", ")}`] : []),
    `📱 Número: ${d.numero}`,
    `📊 Dados: ${fmtMb(d.mb)}`,
    `⚠️ Motivo: ${motivo}`,
    `Faça manualmente e reaja com ✅ ao "Pedido aprovado".`,
    "Se o APK concluir depois, o pedido conclui sozinho.",
  ]);
}

// Conclui a venda quando todos os envios do pedido estão feitos.
async function concluirSeCompleto(central, ctx) {
  const ped = (await get(ref(db, caminhoPedido(central, ctx.msgId)))).val();
  if (!ped) return;

  const envios = Object.values(ped.envios || {}).filter((e) => e.estado !== "SUBSTITUIDO");
  if (!envios.length || envios.some((e) => e.estado !== "OK")) return;

  const fechou = await moverPedido(central, ctx.msgId, ["EM_ANDAMENTO", "AGUARDANDO"], "CONCLUIDO");
  if (!fechou) return;

  await marcarIds(central, ped.ids || [], { status: "ENTREGUE" });
  const mbOk = envios.reduce((t, e) => t + (Number(e.mb) || 0), 0);
  await concluirVenda(central, {
    jid: ped.jid,
    remoteJid: ped.remoteJid,
    produto: { tipo: "mb", qtd: mbOk },
    enviar: ctx.enviar,
  });
}

async function sucesso(central, ctx, orderId) {
  await marcarEnvio(central, ctx.msgId, orderId, { estado: "OK" });
  await concluirSeCompleto(central, ctx);
}

// Tenta enviar de novo noutro SIM ou aparelho. `tentados` = lista de "aparelho:sim" já usados.
// Só chama a gestão quando não houver mais nenhuma opção.
async function reenviar(central, ctx, d, tentados, motivo, anterior) {
  for (const num of ctx.aparelhos) {
    const excluir = tentados
      .filter((t) => t.startsWith(`${num}:`))
      .map((t) => Number(t.split(":")[1]));
    if (excluir.includes(0) && excluir.includes(1)) continue;
    if (!(await acharAparelho(central, num))) continue;

    const r = reservarSim(central, num, d.mb, excluir);
    if (r.erro) continue;

    await avisosReserva(central, ctx.enviar, ctx.remoteJid, num, [{ ...r, d }], false);
    return enviarUm(central, ctx, d, num, r.sim, tentados, anterior);
  }

  return pedirAdmin(central, ctx, d, motivo);
}

// Envia UM bloco ao aparelho `num`, no SIM `sim`, e fica a escutar a resposta.
async function enviarUm(central, ctx, d, num, sim, tentados, anterior) {
  const dev = await acharAparelho(central, num);
  if (!dev) {
    devolverSim(central, num, sim, d.mb);
    return reenviar(
      central,
      ctx,
      d,
      [...tentados, `${num}:0`, `${num}:1`],
      `dispositivo ${num} não encontrado`,
      anterior,
    );
  }

  let orderId;
  try {
    orderId = await enviarComando(central, {
      targetDeviceId: dev.deviceId,
      clientePhone: d.numero,
      megasAmount: d.mb,
      valorPago: d.valor,
      ussdMethod: "*162#",
      isManual: true,
      targetSimSlot: sim,
    });
  } catch (e) {
    devolverSim(central, num, sim, d.mb);
    return reenviar(central, ctx, d, [...tentados, `${num}:${sim}`], String(e.message), anterior);
  }

  const envio = {
    numero: d.numero,
    mb: d.mb,
    valor: d.valor,
    dispositivo: num,
    sim,
    tentados,
    estado: "ENVIADO",
  };
  await marcarEnvio(central, ctx.msgId, orderId, envio);
  if (anterior) await marcarEnvio(central, ctx.msgId, anterior, { estado: "SUBSTITUIDO" });

  escutarEnvio(central, ctx, orderId, envio);
  return orderId;
}

// Escuta a resposta do APK para um envio.
function escutarEnvio(central, ctx, orderId, d) {
  const { enviar, remoteJid } = ctx;
  let avisado = false; // a gestão já foi chamada por falta de resposta
  let fim = false; // o envio já teve resultado final
  let parar = () => {};

  const timer = setTimeout(async () => {
    if (fim || avisado) return;
    avisado = true;
    try {
      await pedirAdmin(central, ctx, d, `sem resposta do APK há ${TEMPO_APK_MS / 60000} min`);
    } catch (e) {
      console.error("[comprovativos] erro no timeout:", e);
    }
  }, TEMPO_APK_MS);

  parar = escutarStatusPedido(
    central,
    orderId,
    async (st) => {
      if (fim) return;
      try {
        if (st.status === "SUCESSO" || st.status === "CONCLUIDO") {
          fim = true;
          clearTimeout(timer);
          parar();
          await sucesso(central, ctx, orderId);
        } else if (st.status === "FALHA" || st.status === "ERRO") {
          fim = true;
          clearTimeout(timer);
          parar();

          if (erroOperadora(st)) {
            // Considerado enviado, mas não conta nos limites de envio (os megas ficam descontados).
            devolverEnvio(central, d.dispositivo, d.sim);
            await avisarGestao(central, enviar, remoteJid, [
              `📱 Número: ${d.numero}`,
              `📊 Dados: ${fmtMb(d.mb)}`,
              "⚠️ Erro da operadora (considerado enviado, não conta nos limites):",
              textoErro(st),
            ]);
            await sucesso(central, ctx, orderId);
          } else if (avisado) {
            // A gestão já foi chamada antes: só devolve os megas, sem tentar de novo.
            devolverSim(central, d.dispositivo, d.sim, d.mb);
          } else {
            devolverSim(central, d.dispositivo, d.sim, d.mb);
            await marcarEnvio(central, ctx.msgId, orderId, { estado: "FALHOU" });
            await reenviar(
              central,
              ctx,
              d,
              [...(d.tentados || []), `${d.dispositivo}:${d.sim}`],
              st.motivoErro || "desconhecido",
              orderId,
            );
          }
        }
      } catch (e) {
        console.error("[comprovativos] erro ao tratar o status do pedido:", e);
      }
    },
    ESCUTA_MS,
  );
}

// Envia todos os blocos de um pedido (já com o SIM reservado em `reservas`).
async function despachar(central, ctx, num, reservas) {
  await marcarIds(central, ctx.ids, { status: "EM_ANDAMENTO", pacote: ctx.item.nome });

  const orderIds = [];
  for (const { d, sim } of reservas) {
    const id = await enviarUm(central, ctx, d, num, sim, [], null);
    if (id) orderIds.push(id);
  }
  if (orderIds.length) await marcarIds(central, ctx.ids, { pedidoId: orderIds.join(",") });
}

async function criarPedido(central, o) {
  const { remoteJid, jid, item, valor, destinos, enviar, info = null, extras = [], mencoes = [] } = o;
  const ids = (info?.vouchers || []).map((v) => v.id);
  const produto = produtoDaTabela(item);
  const aprovado = () =>
    enviar(remoteJid, msgAprovado({ info, item, valor, destinos, extras }), mencoes);

  const registar = async (enviada, status) => {
    let msgId = enviada?.key?.id;
    if (!msgId) {
      console.warn("[comprovativos] sem o id da mensagem do pedido: a reação ✅ não funciona neste pedido");
      msgId = `sem-id-${Date.now()}`;
    }
    await set(ref(db, caminhoPedido(central, msgId)), {
      jid,
      remoteJid,
      valor,
      ids,
      produto: produto || null,
      pacote: item.nome,
      status,
      criadoEm: Date.now(),
    });
    return msgId;
  };

  const manual = async (titulo, detalhes = []) => {
    let sup = { texto: "Administradores", jids: [] };
    try {
      sup = mencionarSuporte(await lerSuporte(central));
    } catch (e) {
      console.error("[comprovativos] erro ao ler o suporte:", e);
    }
    await marcarIds(central, ids, { status: "MANUAL", pacote: item.nome });
    await registar(await aprovado(), "AGUARDANDO");
    await avisarGestao(
      central,
      enviar,
      remoteJid,
      [
        `📋 ${titulo}`,
        `💰 Valor: ${fmtMt(valor)}`,
        `📦 Tipo: ${tipoLabel(item.tipo)} — ${descricaoItem(item)}`,
        ...destinos.map((d) => `📱 Número: ${d.numero}${d.mb ? ` — ${fmtGb(d.mb)}` : ""}`),
        ...detalhes,
        `👤 ${sup.texto}`,
        `Depois de atender, reaja com ✅ ao "Pedido aprovado" (ou use ${PREFIX}record).`,
      ],
      sup.jids,
    );
  };

  if (!TIPOS_AUTOMATICOS.includes(item.tipo)) return manual("Pedido manual para atender");
  if (!(await autosellLigado(remoteJid))) {
    return manual(`Disparo automático desligado (${PREFIX}autosell off)`);
  }

  const megasPacote = Number(item.megas) || 0;
  const isSms = info?.sms === true;

  const falhaGeral = async (motivo) => {
    if (!isSms) {
      await devolverCarteira(central, jid, remoteJid, valor);
    }
    await avisarGestao(central, enviar, remoteJid, [
      ...(ids.length ? [`🔎 ID: ${ids.join(", ")}`] : []),
      `💰 Valor: ${fmtMt(valor)}`,
      `⚠️ Motivo: ${motivo}`,
      ...(isSms ? [] : [`↩️ ${fmtMt(valor)} voltaram para a carteira do cliente`]),
    ]);
  };
  if (!megasPacote) return falhaGeral("pacote automático sem MB definido na tabela");

  const numerosAparelho = getActiveDevices(remoteJid);
  if (!numerosAparelho.length) return falhaGeral("grupo sem aparelho definido (use .usarcell)");

  const blocos = partir(destinos);
  let restoValor = valor;
  const lista = blocos.map((d, i) => {
    const ultimo = i === blocos.length - 1;
    const v = ultimo ? restoValor : arred(valor * (d.mb / megasPacote));
    restoValor = arred(restoValor - v);
    return { ...d, valor: v };
  });

  const r = await reservarTudo(central, numerosAparelho, lista);

  if (!r.ok) {
    if (!r.algumExiste) return falhaGeral(r.motivos.join("; "));

    // Sem megas, saldo ou limite em nenhum chip: o pedido vai para a fila.
    // O cliente só recebe o "Pedido aprovado" normal, sem aviso da fila.
    await marcarIds(central, ids, { status: "NA_FILA", pacote: item.nome });
    const msgId = await registar(await aprovado(), "NA_FILA");
    await set(ref(db, caminhoFila(central, msgId)), {
      msgId,
      jid,
      remoteJid,
      valor,
      ids,
      lista,
      pacote: item.nome,
      motivo: r.motivos.join(" | "),
      criadoEm: Date.now(),
    });
    return;
  }

  await avisosReserva(central, enviar, remoteJid, r.num, r.reservas);

  const msgId = await registar(await aprovado(), "EM_ANDAMENTO");
  const ctx = { msgId, jid, remoteJid, valor, ids, item, enviar, aparelhos: numerosAparelho };
  await despachar(central, ctx, r.num, r.reservas);
}

// ---------- fila ----------
const filaEmCurso = new Set();

// Tenta enviar os pedidos da fila, do mais antigo para o mais novo.
// Um pedido que ainda não cabe fica à espera e os seguintes são tentados.
export async function processarFila(central, enviar) {
  if (filaEmCurso.has(central)) return;
  filaEmCurso.add(central);
  try {
    const todos = (await get(ref(db, `fila_pedidos/${central}`))).val() || {};
    const pedidos = Object.entries(todos).sort(
      (a, b) => (a[1].criadoEm || 0) - (b[1].criadoEm || 0),
    );

    for (const [k, f] of pedidos) {
      const aparelhos = getActiveDevices(f.remoteJid);
      if (!aparelhos.length) continue;

      const r = await reservarTudo(central, aparelhos, f.lista || []);
      if (!r.ok) continue;

      await remove(ref(db, `fila_pedidos/${central}/${k}`));
      const andamento = await moverPedido(central, f.msgId, ["NA_FILA"], "EM_ANDAMENTO");
      if (!andamento) {
        // Foi concluído à mão enquanto esperava: desfaz a reserva.
        for (const x of r.reservas) devolverSim(central, r.num, x.sim, x.d.mb);
        continue;
      }

      await avisosReserva(central, enviar, f.remoteJid, r.num, r.reservas);
      const ctx = {
        msgId: f.msgId,
        jid: f.jid,
        remoteJid: f.remoteJid,
        valor: f.valor,
        ids: f.ids || [],
        item: { nome: f.pacote },
        enviar,
        aparelhos,
      };
      await despachar(central, ctx, r.num, r.reservas);
    }
  } catch (e) {
    console.error("[comprovativos] erro ao processar a fila:", e);
  } finally {
    filaEmCurso.delete(central);
  }
}

// Lembra a gestão (uma vez por pedido) dos pedidos parados na fila há mais de 10 min.
async function lembrarFila(central, enviar) {
  const todos = (await get(ref(db, `fila_pedidos/${central}`))).val() || {};

  const porGrupo = new Map();
  for (const [k, f] of Object.entries(todos)) {
    if (f.lembrado || Date.now() - (f.criadoEm || 0) < LEMBRETE_FILA_MS) continue;
    if (!porGrupo.has(f.remoteJid)) porGrupo.set(f.remoteJid, []);
    porGrupo.get(f.remoteJid).push([k, f]);
  }

  for (const [remoteJid, lista] of porGrupo) {
    const linhas = lista.map(([, f]) => {
      const numeros = [...new Set((f.lista || []).map((x) => x.numero))].join(", ");
      return `📦 ${f.pacote} — 💰 ${fmtMt(f.valor)} — 📱 ${numeros}`;
    });

    await avisarGestao(central, enviar, remoteJid, [
      `⏳ ${lista.length > 1 ? `${lista.length} pedidos na fila` : "Pedido na fila"} há mais de ${LEMBRETE_FILA_MS / 60000} min`,
      "",
      ...linhas,
      "",
      `⚠️ Motivo: ${lista[0][1].motivo || "sem megas ou limite"}`,
      `Atualize os megas ou limites (${PREFIX}atualizar chips) e a fila é enviada sozinha.`,
    ]);

    for (const [k] of lista) {
      await update(ref(db, `fila_pedidos/${central}/${k}`), { lembrado: true });
    }
  }
}

// ---------- retomar ao ligar ----------
// Ao ligar o bot, volta a escutar os pedidos que estavam em andamento.
async function retomarPedidos(central, enviar) {
  const todos = (await get(ref(db, `pedidos_aprovados/${central}`))).val() || {};

  for (const [k, p] of Object.entries(todos)) {
    if (p.status !== "EM_ANDAMENTO") continue;

    const ctx = {
      msgId: k,
      jid: p.jid,
      remoteJid: p.remoteJid,
      valor: p.valor,
      ids: p.ids || [],
      item: { nome: p.pacote },
      enviar,
      aparelhos: getActiveDevices(p.remoteJid),
    };

    const todosEnvios = Object.entries(p.envios || {});

    // Pedido antigo (sem registo dos envios): não dá para retomar, a gestão confere.
    if (!todosEnvios.length) {
      const mudou = await moverPedido(central, k, ["EM_ANDAMENTO"], "AGUARDANDO");
      if (mudou) {
        await avisarGestao(central, enviar, p.remoteJid, [
          ...(ctx.ids.length ? [`🔎 ID: ${ctx.ids.join(", ")}`] : []),
          `💰 Valor: ${fmtMt(p.valor)}`,
          "⚠️ Pedido que estava em andamento quando o bot reiniciou.",
          `Confira e reaja com ✅ ao "Pedido aprovado" se já foi enviado.`,
        ]);
      }
      continue;
    }

    const enviados = todosEnvios.filter(([, e]) => e.estado === "ENVIADO");
    if (!enviados.length) {
      await concluirSeCompleto(central, ctx);
      continue;
    }

    for (const [orderId, e] of enviados) {
      escutarEnvio(central, ctx, orderId, {
        numero: e.numero,
        mb: e.mb,
        valor: e.valor,
        dispositivo: e.dispositivo,
        sim: e.sim,
        tentados: e.tentados || [],
      });
    }
  }
}

