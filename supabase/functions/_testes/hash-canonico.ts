// SÓ PARA TESTE LOCAL — nunca publicado. Lê um array JSON de payloads pela
// entrada padrão e devolve, para cada um, o JSON canônico e o SHA-256
// calculados pelo MESMO módulo que a Edge usa. O Vitest compara com o Node.

import { jsonCanonico, sha256Hex } from '../_shared/json-canonico.ts';

const entrada = await new Response(Deno.stdin.readable).text();
const payloads = JSON.parse(entrada) as unknown[];
const saida = [];
for (const p of payloads) {
  const texto = jsonCanonico(p);
  saida.push({ texto, hash: await sha256Hex(texto) });
}
console.log(JSON.stringify(saida));
