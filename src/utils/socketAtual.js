// src/utils/socketAtual.js
// Guarda o socket ATUAL do WhatsApp. É atualizado pelo load() a cada reconexão.
// O enviarEstavel lê o socket só no momento do envio, por isso nunca fica preso
// a um socket antigo (a causa do "Connection Closed" nos retries do SMS).

let socketAtual = null;

export const definirSocketAtual = (socket) => {
  socketAtual = socket;
};

export const obterSocketAtual = () => socketAtual;

// Mesma assinatura que o `enviar` do bot: (jid, texto, mencoes = [])
// Devolve o resultado do sendMessage (tem res.key.id, usado nos pedidos).
export function enviarEstavel(jid, texto, mencoes = []) {
  if (!socketAtual) throw new Error("Connection Closed");
  return socketAtual.sendMessage(jid, { text: texto, mentions: mencoes });
}
