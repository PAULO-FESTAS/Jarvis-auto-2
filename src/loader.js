/**
 * Este script é responsável
 * por carregar os eventos
 * que serão escutados pelo
 * socket do WhatsApp.
 *
 * @author Dev Gui
 */
import { onCall } from "./middlewares/onCall.js";
import { onMessagesUpsert } from "./middlewares/onMesssagesUpsert.js";
import { onReaction } from "./middlewares/onReaction.js";
import { badMacHandler } from "./utils/badMacHandler.js";
import { definirSocket } from "./utils/comprovativos.js";
import { errorLog } from "./utils/logger.js";
import { definirSocketAtual } from "./utils/socketAtual.js";

// Os handlers do processo só podem ser registados UMA vez.
// Antes, cada reconexão acrescentava mais um par (duplicava logs e tratamento).
let processoRegistado = false;

function registarHandlersDoProcesso() {
  if (processoRegistado) return;
  processoRegistado = true;

  process.on("uncaughtException", (error) => {
    if (badMacHandler.handleError(error, "uncaughtException")) {
      return;
    }
    errorLog(`Erro não capturado: ${error.message}`);
  });

  process.on("unhandledRejection", (reason) => {
    if (badMacHandler.handleError(reason, "unhandledRejection")) {
      return;
    }
    errorLog(`Promessa rejeitada não tratada: ${reason}`);
  });
}

export function load(socket) {
  // A cada (re)conexão, todo o bot passa a usar o socket NOVO.
  definirSocket(socket); // comprovativos.js (nome dos grupos)
  definirSocketAtual(socket); // socket usado pelo enviarEstavel

  const safeEventHandler = async (callback, data, eventName) => {
    try {
      await callback(data);
    } catch (error) {
      if (badMacHandler.handleError(error, eventName)) {
        return;
      }
      errorLog(`Erro ao processar evento ${eventName}: ${error.message}`);
      if (error.stack) {
        errorLog(`Stack trace: ${error.stack}`);
      }
    }
  };

  socket.ev.on("messages.upsert", async (data) => {
    const startProcess = Date.now();
    safeEventHandler(
      () =>
        onMessagesUpsert({
          socket,
          messages: data.messages,
          startProcess,
        }),
      data,
      "messages.upsert",
    );
  });

  // Reação ✅ de um administrador no "Pedido aprovado" = venda concluída à mão.
  socket.ev.on("messages.reaction", async (reacoes) => {
    safeEventHandler(
      () => onReaction({ socket, reacoes }),
      reacoes,
      "messages.reaction",
    );
  });

  socket.ev.process((events) => {
    if (events?.call?.length) {
      safeEventHandler(
        () => onCall({ socket, calls: events.call }),
        events.call,
        "call",
      );
    }
  });

  registarHandlersDoProcesso();
}
