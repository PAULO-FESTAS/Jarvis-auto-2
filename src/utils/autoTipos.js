// src/utils/autoTipos.js
// Quais tipos de pacote são enviados automaticamente ao aparelho, por aparelho.
// Guardado em central_config/{central}/autoTipos/d{aparelho}/{tipo} = true | false
// Por omissão: diário ligado (como já era); semanal, mensal e ilimitado desligados.
// "stock" continua sempre automático e não se configura aqui.
import { getConfig, setConfigPath } from "./centralConfig.js";

export const TIPOS_OPCIONAIS = ["semanal", "mensal", "ilimitado"];
export const TIPOS_CONFIGURAVEIS = ["diario", ...TIPOS_OPCIONAIS, "saldo"];

const PADRAO = { diario: true, semanal: false, mensal: false, ilimitado: false, saldo: false };

export function autoTipoLigado(central, aparelho, tipo) {
  if (tipo === "stock") return true;
  if (!(tipo in PADRAO)) return false;
  const v = getConfig(central, "autoTipos")?.[`d${aparelho}`]?.[tipo];
  return v === undefined || v === null ? PADRAO[tipo] : !!v;
}

export async function definirAutoTipo(central, aparelho, tipo, ligado) {
  return setConfigPath(central, ["autoTipos", `d${aparelho}`, tipo], !!ligado);
}

// { diario: true, semanal: false, ... } de um aparelho.
export function estadoAutoTipos(central, aparelho) {
  return Object.fromEntries(TIPOS_CONFIGURAVEIS.map((t) => [t, autoTipoLigado(central, aparelho, t)]));
}
