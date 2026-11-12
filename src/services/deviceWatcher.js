import { watchNewDevices } from "./firebase.js";
import { getGrupoAlugueis } from "../utils/alugueis.js";
import { listarCentrais } from "../utils/centrals.js";
import { obterSocketAtual } from "../utils/socketAtual.js";

const activeWatchers = new Map(); // centralCode -> stopFunction

const getAllCentralCodes = () => listarCentrais();

// Cria o watcher de uma central. Usa SEMPRE o socket atual (não o do arranque),
// por isso continua a funcionar depois de o WhatsApp reconectar.
function criarWatcher(code) {
  return watchNewDevices(code, async (deviceId, data) => {
    const grupo = getGrupoAlugueis();
    if (!grupo) return;

    const socket = obterSocketAtual();
    if (!socket) return;

    const modelo = data.deviceModel || "Desconhecido";
    const role = data.deviceRole || "Desconhecido";
    const agora = new Date().toLocaleString("pt-PT", {
      timeZone: "Africa/Maputo",
    });

    try {
      await socket.sendMessage(grupo, {
        text:
          `🕷 🔔 ╭━━⪩ NOVO DISPOSITIVO ⪨━━\n` +
          `▢\n` +
          `▢ ✅ Aparelho conectado!\n` +
          `▢\n` +
          `▢ 🔑 Central: ${code}\n` +
          `▢ 📱 Modelo: ${modelo}\n` +
          `▢ 📋 Função: ${role}\n` +
          `▢ 🆔 Device ID: ${deviceId}\n` +
          `▢ 📅 Data: ${agora}\n` +
          `▢\n` +
          `╰━━─「📱」─━━`,
      });
    } catch (e) {
      console.error("[deviceWatcher] erro ao notificar:", e);
    }
  });
}

/**
 * Inicia os watchers de novos dispositivos para todas as centrais.
 * Pode ser chamado a cada reconexão: centrais já monitorizadas são ignoradas.
 * O parâmetro `socket` é mantido só por compatibilidade e já não é usado.
 */
export function iniciarWatchersDispositivos(_socket) {
  for (const code of getAllCentralCodes()) {
    if (activeWatchers.has(code)) continue;
    activeWatchers.set(code, criarWatcher(code));
  }

  console.log(`[deviceWatcher] Monitorando ${activeWatchers.size} central(is)`);
}

/**
 * Adiciona watcher para uma central nova (chamar após vincular)
 */
export function adicionarWatcherCentral(centralCode, _socket) {
  if (activeWatchers.has(centralCode)) return;
  activeWatchers.set(centralCode, criarWatcher(centralCode));
}
