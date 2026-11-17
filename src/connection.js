/**
 * Script de inicialização do bot.
 *
 * Responsável por iniciar a conexão com o WhatsApp.
 * Versão com reconexão segura (sem sockets/listeners duplicados).
 *
 * @author Dev Gui
 */
import makeWASocket, {
  DisconnectReason,
  fetchLatestBaileysVersion,
  isJidBroadcast,
  isJidNewsletter,
  isJidStatusBroadcast,
  useMultiFileAuthState,
} from "baileys";
import NodeCache from "node-cache";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pino from "pino";
import { PREFIX, TEMP_DIR } from "./config.js";
import { load } from "./loader.js";
import { badMacHandler } from "./utils/badMacHandler.js";
import { onlyNumbers, question } from "./utils/index.js";
import {
  bannerLog,
  errorLog,
  infoLog,
  successLog,
  warningLog,
} from "./utils/logger.js";

// Silencia o despejo de sessão do libsignal (Closing session, etc.)
// Esses logs são enormes e expõem chaves privadas da sessão.
const RUIDO = [
  "Closing session",
  "Opening session",
  "Removing old closed session",
  "Closing open session",
  "Migrating session",
];

for (const metodo of ["info", "warn", "log"]) {
  const original = console[metodo].bind(console);
  console[metodo] = (...args) => {
    if (typeof args[0] === "string" && RUIDO.some((t) => args[0].includes(t))) {
      return;
    }
    original(...args);
  };
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

if (!fs.existsSync(TEMP_DIR)) {
  fs.mkdirSync(TEMP_DIR, { recursive: true });
}

const logger = pino(
  { timestamp: () => `,"time":"${new Date().toJSON()}"` },
  pino.destination(path.join(TEMP_DIR, "wa-logs.txt")),
);

logger.level = "error";

const msgRetryCounterCache = new NodeCache();

const ESPERA_RECONEXAO_MS = 3_000; // pausa antes de reconectar
const ESPERA_FALHA_MS = 10_000; // pausa se a própria reconexão falhar
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Garante que só existe UMA reconexão em curso de cada vez.
let reconectando = false;

function formatPairingCode(code) {
  if (!code) return code;

  return code?.match(/.{1,4}/g)?.join("-") || code;
}

function clearScreenWithBanner() {
  console.clear();
  bannerLog();
}

// Fecha o socket antigo, espera um pouco, cria um novo e entrega-o ao load().
async function reconectar(socketAntigo) {
  if (reconectando) return;
  reconectando = true;

  try {
    // Solta o socket morto para não acumular handlers nem eventos fantasma.
    try {
      socketAntigo?.ev?.removeAllListeners("connection.update");
      socketAntigo?.end?.(undefined);
    } catch {
      /* já estava fechado */
    }

    // Tenta até conseguir (a rede pode estar em baixo).
    // eslint-disable-next-line no-constant-condition
    while (true) {
      await sleep(ESPERA_RECONEXAO_MS);
      try {
        const newSocket = await connect();
        load(newSocket);
        return;
      } catch (e) {
        errorLog(`Falha ao reconectar: ${e?.message || e}`);
        await sleep(ESPERA_FALHA_MS);
      }
    }
  } finally {
    reconectando = false;
  }
}

export async function connect() {
  const baileysFolder = path.resolve(
    __dirname,
    "..",
    "assets",
    "auth",
    "baileys",
  );

  const { state, saveCreds } = await useMultiFileAuthState(baileysFolder);

  const { version } = await fetchLatestBaileysVersion();

  const socket = makeWASocket({
    version,
    logger,
    defaultQueryTimeoutMs: undefined,
    retryRequestDelayMs: 5000,
    auth: state,
    shouldIgnoreJid: (jid) =>
      isJidBroadcast(jid) || isJidStatusBroadcast(jid) || isJidNewsletter(jid),
    connectTimeoutMs: 20_000,
    keepAliveIntervalMs: 30_000,
    maxMsgRetryCount: 5,
    markOnlineOnConnect: true,
    syncFullHistory: false,
    emitOwnEvents: false,
    msgRetryCounterCache,
    shouldSyncHistoryMessage: () => false,
  });

  if (!socket.authState.creds.registered) {
    clearScreenWithBanner();
    console.log(
      'Informe o número do bot (SP/RJ exigem 9º dígito). \nExemplo: "+5511912345678", demais estados: "+554112345678":',
    );

    const phoneNumber = await question("Número: ");

    if (!phoneNumber) {
      errorLog(
        'Número de telefone inválido! Tente novamente com o comando "npm start".',
      );

      process.exit(1);
    }

    const code = await socket.requestPairingCode(onlyNumbers(phoneNumber));

    console.log(`Código de pareamento: ${formatPairingCode(code)}`);
  }

  socket.ev.on("connection.update", async (update) => {
    const { connection, lastDisconnect } = update;

    if (connection === "close") {
      const error = lastDisconnect?.error;
      const statusCode = error?.output?.statusCode;

      if (
        error?.message?.includes("Bad MAC") ||
        error?.toString()?.includes("Bad MAC")
      ) {
        errorLog("Bad MAC error na desconexão detectado");

        if (badMacHandler.handleError(error, "connection.update")) {
          if (badMacHandler.hasReachedLimit()) {
            warningLog(
              "Limite de erros Bad MAC atingido. Limpando arquivos de sessão problemáticos...",
            );
            badMacHandler.clearProblematicSessionFiles();
            badMacHandler.resetErrorCount();

            await reconectar(socket);
            return;
          }
        }
      }

      if (statusCode === DisconnectReason.loggedOut) {
        errorLog("Bot desconectado!");
        return;
      }

      switch (statusCode) {
        case DisconnectReason.badSession: {
          warningLog("Sessão inválida!");

          const sessionError = new Error("Bad session detected");
          if (badMacHandler.handleError(sessionError, "badSession")) {
            if (badMacHandler.hasReachedLimit()) {
              warningLog(
                "Limite de erros de sessão atingido. Limpando arquivos de sessão...",
              );
              badMacHandler.clearProblematicSessionFiles();
              badMacHandler.resetErrorCount();
            }
          }
          break;
        }
        case DisconnectReason.connectionClosed:
          warningLog("Conexão fechada!");
          break;
        case DisconnectReason.connectionLost:
          warningLog("Conexão perdida!");
          break;
        case DisconnectReason.connectionReplaced:
          warningLog("Conexão substituída!");
          break;
        case DisconnectReason.multideviceMismatch:
          warningLog("Dispositivo incompatível!");
          break;
        case DisconnectReason.forbidden:
          warningLog("Conexão proibida!");
          break;
        case DisconnectReason.restartRequired:
          infoLog("Reinício necessário, a reconectar...");
          break;
        case DisconnectReason.unavailableService:
          warningLog("Serviço indisponível!");
          break;
      }

      await reconectar(socket);
    } else if (connection === "open") {
      successLog("✅ Bot iniciado com sucesso!");
      badMacHandler.resetErrorCount();
    }
  });

  socket.ev.on("creds.update", saveCreds);

  return socket;
}
