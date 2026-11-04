// aplicar-fila.js
// Programa de USO ÚNICO: aplica no src/utils/comprovativos.js a fila de pedidos,
// a nova tentativa, a retomada ao ligar e os avisos. Usa o ficheiro bloco-fila.js.
//
// Faz uma cópia de segurança (comprovativos.js.bak) e só altera se achar TODOS os
// pontos certos. Se faltar algum, não mexe em nada e diz qual.
//
// Como usar (na pasta do projeto, com o bloco-fila.js ao lado deste programa):
//   node aplicar-fila.js
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const aqui = path.dirname(fileURLToPath(import.meta.url));
const ALVO = path.join(aqui, "src", "utils", "comprovativos.js");
const BLOCO = path.join(aqui, "bloco-fila.js");

if (!fs.existsSync(ALVO)) {
  console.error(`Não encontrei ${ALVO}. Rode este programa na pasta do projeto.`);
  process.exit(1);
}
if (!fs.existsSync(BLOCO)) {
  console.error(`Não encontrei ${BLOCO}. Ponha o bloco-fila.js na mesma pasta deste programa.`);
  process.exit(1);
}

let texto = fs.readFileSync(ALVO, "utf8");
const bloco = fs.readFileSync(BLOCO, "utf8");

if (texto.includes("async function reservarTudo(")) {
  console.log("A fila já está aplicada neste ficheiro. Nada a fazer.");
  process.exit(0);
}

const conta = (trecho) => texto.split(trecho).length - 1;
const erros = [];

// Troca exata de um trecho (tem de existir uma única vez).
function trocar(nome, antigo, novo) {
  if (conta(antigo) !== 1) {
    erros.push(`${nome} (encontrado ${conta(antigo)} vez(es), devia ser 1)`);
    return;
  }
  texto = texto.replace(antigo, () => novo);
}

// 1) Importação do limites.js
trocar(
  "importação do limites.js",
  'import { reservarSim, devolverSim } from "./limites.js";',
  'import { reservarSim, devolverSim, devolverEnvio, aoAtualizarLimites } from "./limites.js";',
);

// 2) criarPedido antigo -> bloco novo
const ini = texto.indexOf("async function criarPedido(central, o) {");
const fim = texto.indexOf("// ---------- .usar ----------");
if (ini === -1 || fim === -1 || fim < ini) {
  erros.push("início do criarPedido ou o marcador '// ---------- .usar ----------'");
} else {
  texto = texto.slice(0, ini) + bloco + texto.slice(fim);
}

// 3) Concluir por reação também aceita pedidos na fila
trocar(
  "concluirPorReacao",
  `  const ped = await moverPedido(central, msgId, ["AGUARDANDO"], "CONCLUIDO_MANUAL", {
    concluidoPor: por || null,
  });
  if (!ped) return { ok: false };`,
  `  const ped = await moverPedido(central, msgId, ["AGUARDANDO", "NA_FILA"], "CONCLUIDO_MANUAL", {
    concluidoPor: por || null,
  });
  if (!ped) return { ok: false };
  await remove(ref(db, \`fila_pedidos/\${central}/\${chave(msgId)}\`));`,
);

// 4) Arranque: ouvir mudanças nos limites, retomar pedidos e processar a fila
trocar(
  "início do iniciarComprovativos",
  "export function iniciarComprovativos(central, enviar) {",
  `export function iniciarComprovativos(central, enviar) {
  // Fila de pedidos: processa logo quando os megas, saldo ou limites são atualizados.
  aoAtualizarLimites(central, () => processarFila(central, enviar));
  retomarPedidos(central, enviar)
    .then(() => processarFila(central, enviar))
    .catch((e) => console.error("[comprovativos] erro ao retomar pedidos:", e));
`,
);

// 5) A cada minuto: processar a fila e lembrar a gestão
trocar(
  "limpeza dos números avulsos",
  `      for (const [k, v] of numerosAvulsos) {
        if (Date.now() - v.em > NUMERO_MS) numerosAvulsos.delete(k);
      }`,
  `      for (const [k, v] of numerosAvulsos) {
        if (Date.now() - v.em > NUMERO_MS) numerosAvulsos.delete(k);
      }

      await processarFila(central, enviar);
      await lembrarFila(central, enviar);`,
);

if (erros.length) {
  console.error("Não alterei nada. Não encontrei estes pontos no comprovativos.js:");
  erros.forEach((e) => console.error(" -", e));
  console.error("O ficheiro deve ter sido mexido. Me envie o comprovativos.js atual.");
  process.exit(1);
}

fs.copyFileSync(ALVO, `${ALVO}.bak`);
fs.writeFileSync(ALVO, texto, "utf8");
console.log("Pronto! Fila aplicada no src/utils/comprovativos.js.");
console.log("Cópia de segurança: src/utils/comprovativos.js.bak");
