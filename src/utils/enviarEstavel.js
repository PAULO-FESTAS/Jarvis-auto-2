// src/utils/enviarEstavel.js
let enviarReal = null;
export const definirEnviar = (fn) => { enviarReal = fn; };
export const enviarEstavel = (...args) => {
  if (!enviarReal) throw new Error("Connection Closed");
  return enviarReal(...args);
};