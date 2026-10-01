# Referências oficiais Notaas verificadas

- https://docs.notaas.com.br/
- https://docs.notaas.com.br/docs/nfe/conceitos
- https://docs.notaas.com.br/docs/nfe/endpoints
- https://docs.notaas.com.br/docs/nfe/webhooks
- https://docs.notaas.com.br/docs/nfe/erros
- https://docs.notaas.com.br/authentication

Confirmado na documentação atual:
- base `/api/v1`;
- autenticação `x-api-key`;
- `POST /nfe/emitir`;
- emissão assíncrona com `invoiceId`;
- status por invoiceId;
- DANFE/XML protegidos por API key;
- eventos `nfe.issued`, `nfe.error`, `nfe.cancelled`;
- homologação sem valor fiscal;
- CRT 1 usa CSOSN;
- NCM e CFOP por item.

Revalidar a documentação durante a implementação se o contrato da API tiver mudado.
