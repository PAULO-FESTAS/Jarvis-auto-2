const fs = require("fs");
const p = "src/utils/loadCommonFunctions.js";
let s = fs.readFileSync(p, "utf8");
if (s.includes("[ENVIO]")) { console.log("ja aplicado"); process.exit(0); }
const velho = `    return await socket.sendMessage(
      remoteJid,
      { text: \`\${BOT_EMOJI} \${text}\`, ...optionalParams },
      { quoted: JSON.parse(JSON.stringify(webMessage)) },
    );
  };`;
const novo = `    const t0 = Date.now();
    const aviso = setTimeout(() => console.error("[ENVIO] " + remoteJid + " sem resposta do WhatsApp ao fim de 15 s"), 15000);
    try {
      const r = await socket.sendMessage(
        remoteJid,
        { text: \`\${BOT_EMOJI} \${text}\`, ...optionalParams },
        { quoted: JSON.parse(JSON.stringify(webMessage)) },
      );
      console.log("[ENVIO] " + remoteJid + " enviado em " + (Date.now() - t0) + " ms");
      return r;
    } catch (e) {
      console.error("[ENVIO] " + remoteJid + " FALHOU em " + (Date.now() - t0) + " ms: " + (e && e.message ? e.message : e));
      throw e;
    } finally {
      clearTimeout(aviso);
    }
  };`;
const n = s.split(velho).length - 1;
if (n !== 1) { console.log("NAO APLICADO: encontrei " + n + " vezes o trecho (esperava 1)"); process.exit(1); }
fs.writeFileSync(p, s.replace(velho, novo));
console.log("aplicado");
