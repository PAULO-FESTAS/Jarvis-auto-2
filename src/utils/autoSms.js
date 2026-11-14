// src/utils/autoSms.js
// Licença (prazo) e interruptor por grupo do AutoSms.
// Guardado em central_config/{central}/autosms:
//   { ativadoEm, expiraEm, grupos: { [grupo]: true | false } }
// Sem licença (ou fora do prazo), o SMS não é tocado e segue o fluxo normal do comprovativo.
// Os grupos começam desligados: o administrador liga cada um com .autosms <nº> on.
import { getConfig, setConfigPath } from "./centralConfig.js";

const DIA_MS = 24 * 60 * 60 * 1000;
const FUSO = "Africa/Maputo";

// A chave já vai limpa (o Firebase não aceita . # $ [ ] /), para a cópia em memória bater certo.
const chaveGrupo = (jid) => String(jid).replace(/[.#$\[\]\/]/g, "_");

export const fmtDataSms = (ms) =>
  new Date(ms)
    .toLocaleString("pt-PT", {
      timeZone: FUSO,
      hour12: false,
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    })
    .replace(",", "");

// { ativadoEm, expiraEm, valida, diasRestantes, grupos }
export function licencaSms(central) {
  const c = getConfig(central, "autosms") || {};
  const ativadoEm = Number(c.ativadoEm) || null;
  const expiraEm = Number(c.expiraEm) || null;
  const valida = !!expiraEm && expiraEm > Date.now();
  return {
    ativadoEm,
    expiraEm,
    valida,
    diasRestantes: valida ? Math.ceil((expiraEm - Date.now()) / DIA_MS) : 0,
    grupos: c.grupos || {},
  };
}

// Dá `dias` de AutoSms a partir de agora (substitui o prazo anterior, não soma).
// dias = 0 retira a licença. Devolve true se gravou.
export async function definirLicencaSms(central, dias) {
  const agora = Date.now();
  const ativadoEm = dias > 0 ? agora : null;
  const expiraEm = dias > 0 ? agora + dias * DIA_MS : null;
  const a = await setConfigPath(central, ["autosms", "ativadoEm"], ativadoEm);
  const b = await setConfigPath(central, ["autosms", "expiraEm"], expiraEm);
  return a !== false && b !== false;
}

export const grupoSmsLigado = (central, jid) => licencaSms(central).grupos[chaveGrupo(jid)] === true;

export async function definirGrupoSms(central, jid, ligado) {
  return setConfigPath(central, ["autosms", "grupos", chaveGrupo(jid)], !!ligado);
}

// O SMS só é tratado se a licença estiver no prazo E o grupo estiver ligado.
export function smsPermitido(central, jid) {
  const l = licencaSms(central);
  return l.valida && l.grupos[chaveGrupo(jid)] === true;
}

// ===== SMS de clientes (numeros_recebidos_sms) =====
// Segundo interruptor, independente do AutoSms dos oficiais, na mesma licença:
//   central_config/{central}/autosms/clientes: { [grupo]: true | false }
// Começa desligado em todos os grupos. Liga-se com .smscliente <nº> on.
export const grupoSmsClienteLigado = (central, jid) =>
  (getConfig(central, "autosms") || {}).clientes?.[chaveGrupo(jid)] === true;

export async function definirGrupoSmsCliente(central, jid, ligado) {
  return setConfigPath(central, ["autosms", "clientes", chaveGrupo(jid)], !!ligado);
}

export const smsClientePermitido = (central, jid) =>
  licencaSms(central).valida && grupoSmsClienteLigado(central, jid);

// Verificações baratas, só em memória, para o bot nem consultar o Firebase quando ninguém precisa.
export const algumGrupoSmsLigado = (central) =>
  Object.values((getConfig(central, "autosms") || {}).grupos || {}).some((v) => v === true);

export const algumGrupoSmsClienteLigado = (central) =>
  Object.values((getConfig(central, "autosms") || {}).clientes || {}).some((v) => v === true);
