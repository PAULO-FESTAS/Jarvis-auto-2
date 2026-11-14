// src/utils/oficiaisBus.js
// UMA so escuta por central e por colecao, partilhada por quem precisar:
//   - comprovantes_oficiais   -> comprovativos de grupo e AutoSms
//   - numeros_recebidos_sms   -> SMS que os clientes enviam ao aparelho
// Os oficiais ordenam por "timestamp" (a chave e o ID e nao ordena por hora).
// Exige ".indexOn": ["timestamp"] nas regras (aplicar-indices.cjs).
import { ref, CAMINHO_OFICIAIS } from "./comprovativos.js";

export const CAMINHO_SMS_CLIENTES = (c) => `device_pairings/${c}/numeros_recebidos_sms`;

const JANELA = 50;
const canais = new Map();

function assinar(tipo, central, nome, handler, criarConsulta) {
  const k = `${tipo}|${central}`;
  let c = canais.get(k);
  if (!c) {
    c = { handlers: new Map() };
    canais.set(k, c);
    ligar(k, c, criarConsulta());
  }
  c.handlers.set(nome, handler);
}

// handler(snap, { inicial })  inicial=true -> ja existia quando o bot ligou
export const assinarOficiais = (central, nome, handler) =>
  assinar("oficiais", central, nome, handler, () =>
    ref(null, CAMINHO_OFICIAIS(central)).orderByChild("timestamp").limitToLast(JANELA),
  );

export const assinarSmsClientes = (central, nome, handler) =>
  assinar("clientes", central, nome, handler, () =>
    ref(null, CAMINHO_SMS_CLIENTES(central)).orderByKey().limitToLast(JANELA),
  );

function ligar(k, c, consulta) {
  let inicial = true;

  consulta.on(
    "child_added",
    (snap) => {
      // Lido AGORA, de forma sincrona: o "value" que desliga o `inicial` corre logo a seguir,
      // antes de os handlers (assincronos) comecarem.
      
      const ini = inicial;
      for (const [nome, fn] of c.handlers) {
        Promise.resolve()
          .then(() => fn(snap, { inicial: ini }))
          .catch((e) => console.error(`[${k}:${nome}] erro:`, e));
      }
    },
    (e) => console.error(`[${k}] escuta cancelada:`, e?.message || e),
  );

  consulta.once("value", () => {
    inicial = false;
  });
}
