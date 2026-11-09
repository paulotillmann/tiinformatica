import { describe, it, expect } from 'vitest';
import {
  prepararNfeVenda,
  consumidorFinalDaFinalidade,
  montarPayload,
  hashPayload,
  jsonCanonico,
  NOME_DESTINATARIO_HOMOLOGACAO,
  type OrigemVendaNfe,
  type RegrasOperacaoNfe,
} from '@/lib/fiscal/nfe-payload';
import { tPagDaForma } from '@/lib/fiscal/nfe-pagamento';
import { regrasOperacaoNfe } from '@/lib/fiscal/nfe-regras';

// ─────────────────────────────────────────────────────────────────────────────
// FIXTURE ARTIFICIAL, SÓ PARA TESTE ESTRUTURAL.
// NCM, CFOP, CSOSN e CST PIS/COFINS abaixo são valores sintaticamente válidos
// escolhidos para exercitar o código. NÃO são a classificação fiscal dos
// produtos da empresa e não devem ser copiados para o cadastro.
// CNPJs/CPF são números de exemplo com dígito verificador válido.
// ─────────────────────────────────────────────────────────────────────────────
function fixture(): OrigemVendaNfe {
  return {
    venda: {
      id: '00000000-0000-4000-8000-000000000007',
      numero: 7,
      tipo: 'PRE_VENDA',
      status: 'APROVADA',
      ativo: true,
      clienteId: '00000000-0000-4000-8000-0000000000c1',
      formaPagamentoId: '00000000-0000-4000-8000-0000000000f1',
      subtotal: '1480.00',
      descontoValor: '0.00',
      acrescimo: '0.00',
      valorFrete: '0.00',
      valorTotal: '1480.00',
      finalidadeCompra: 'USO_PROPRIO',
    },
    cliente: {
      id: '00000000-0000-4000-8000-0000000000c1',
      tipoPessoa: 'PJ',
      nomeRazaoSocial: 'CLIENTE TESTE LTDA',
      cpfCnpj: '11.222.333/0001-81',
      rgIe: '0012345670099',
      contribuinte: true,
      cep: '30130-010',
      endereco: 'AVENIDA TESTE',
      numero: '100',
      complemento: 'SALA 2',
      bairro: 'CENTRO',
      cidade: 'BELO HORIZONTE',
      estado: 'MG',
      ibge: '3106200',
      email: 'compras@cliente-teste.com.br',
    },
    itens: [
      {
        item: {
          id: '00000000-0000-4000-8000-0000000000a1',
          ordem: 0,
          produtoId: '00000000-0000-4000-8000-0000000000b1',
          produtoDescricao: 'NOTEBOOK TESTE',
          produtoUnidade: 'UND',
          quantidade: '2.000',
          precoUnitario: '600.00',
          descontoItemValor: '0.00',
          valorTotalItem: '1200.00',
        },
        produto: {
          id: '00000000-0000-4000-8000-0000000000b1',
          codigo: 21,
          codigoEan: '4006381333931',
          ncm: '84713012',
          cest: null,
          csosn: '102',
          cfop: '5102',
          cstPisCofins: '07',
          origem: '0',
        },
      },
      {
        item: {
          id: '00000000-0000-4000-8000-0000000000a2',
          ordem: 1,
          produtoId: '00000000-0000-4000-8000-0000000000b2',
          produtoDescricao: 'CADEIRA TESTE',
          produtoUnidade: 'UND',
          quantidade: '2.000',
          precoUnitario: '140.00',
          descontoItemValor: '0.00',
          valorTotalItem: '280.00',
        },
        produto: {
          id: '00000000-0000-4000-8000-0000000000b2',
          codigo: 20,
          codigoEan: null,
          ncm: '94032090',
          cest: null,
          csosn: '102',
          cfop: '5102',
          cstPisCofins: '07',
          origem: '0',
        },
      },
    ],
    formaPagamento: { id: '00000000-0000-4000-8000-0000000000f1', nome: 'BOLETO TESTE', tipo: 'Boleto' },
    emitente: {
      id: '00000000-0000-4000-8000-0000000000e1',
      ativo: true,
      ambiente: 'homologacao',
      cnpj: '11444777000161',
      razaoSocial: 'EMITENTE TESTE LTDA',
      inscricaoEstadual: '0019876540011',
      crt: 1,
      serieNfe: 1,
      naturezaOperacaoPadrao: 'VENDA DE MERCADORIA',
      uf: 'MG',
      codigoMunicipioIbge: '3106200',
    },
  };
}
const REGRAS: RegrasOperacaoNfe = { presencaComprador: 1 };

const prep = (mut?: (o: OrigemVendaNfe) => void, regras: RegrasOperacaoNfe = REGRAS) => {
  const o = fixture();
  mut?.(o);
  return prepararNfeVenda(o, regras);
};
const codigos = (r: ReturnType<typeof prep>) => r.bloqueios.map((b) => b.codigo);
const item = (o: OrigemVendaNfe, i = 0) => o.itens[i];

describe('cenário completo (fixture artificial)', () => {
  const r = prep();

  it('sem bloqueios, com payload e hash', () => {
    expect(r.bloqueios).toEqual([]);
    expect(r.payload).not.toBeNull();
    expect(r.payloadHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('payload no contrato da Notaas, sem ambiente/número/série/idempotência', () => {
    expect(r.payload).toEqual({
      modelo: 55,
      naturezaOperacao: 'VENDA DE MERCADORIA',
      tipoOperacao: 1,
      finalidade: 1,
      destinoOperacao: 1,
      consumidorFinal: 1,
      presencaComprador: 1,
      dest: {
        cnpj: '11222333000181',
        nome: NOME_DESTINATARIO_HOMOLOGACAO,
        ie: '0012345670099',
        indicadorIE: 1,
        email: 'compras@cliente-teste.com.br',
        endereco: {
          logradouro: 'AVENIDA TESTE',
          numero: '100',
          complemento: 'SALA 2',
          bairro: 'CENTRO',
          codigoMunicipio: 3106200,
          cidade: 'BELO HORIZONTE',
          uf: 'MG',
          cep: '30130010',
        },
      },
      items: [
        {
          codigo: '21', descricao: 'NOTEBOOK TESTE', ncm: '84713012', cfop: '5102', unidade: 'UND',
          quantidade: 2, valorUnitario: 600, valorTotal: 1200, ean: '4006381333931',
          csosn: '102', cstPis: '07', cstCofins: '07',
        },
        {
          codigo: '20', descricao: 'CADEIRA TESTE', ncm: '94032090', cfop: '5102', unidade: 'UND',
          quantidade: 2, valorUnitario: 140, valorTotal: 280,
          csosn: '102', cstPis: '07', cstCofins: '07',
        },
      ],
      pagamentos: [{ tipoPagamento: '15', valor: 1480 }],
      infCpl: 'VENDA Nº 7',
    });
    const json = JSON.stringify(r.payload);
    for (const proibido of ['ambiente', 'serie', '"numero":7', 'idempot', 'chave', 'tpAmb', 'venda:']) {
      expect(json).not.toContain(proibido);
    }
  });

  it('snapshot reconstrói exatamente o payload', () => {
    expect(montarPayload(r.snapshot)).toEqual(r.payload);
  });

  it('snapshot traz origem, emitente, destinatário, itens, fiscal, pagamento e totais', () => {
    expect(r.snapshot.origem).toEqual({ tipo: 'venda', id: fixture().venda.id, numero: 7, tipoVenda: 'PRE_VENDA', status: 'APROVADA' });
    expect(r.snapshot.destinatario?.nome).toBe('CLIENTE TESTE LTDA'); // nome real fica no snapshot
    expect(r.snapshot.itens[0].fiscal).toEqual({ ncm: '84713012', cfop: '5102', csosn: '102', cstPis: '07', cstCofins: '07', cest: null, origem: '0' });
    expect(r.snapshot.totais).toEqual({ produtos: '1480.00', descontoItens: '0.00', descontoGeral: '0.00', acrescimo: '0.00', frete: '0.00', total: '1480.00' });
    expect(r.snapshot.pagamento?.tPag).toBe('15');
  });
});

describe('destinatário', () => {
  it('1. CPF inválido', () => {
    const r = prep((o) => { o.cliente!.tipoPessoa = 'PF'; o.cliente!.cpfCnpj = '529.982.247-24'; o.cliente!.rgIe = null; o.cliente!.contribuinte = false; });
    expect(codigos(r)).toContain('DEST_CPF_INVALIDO');
  });

  it('CPF válido de PF não contribuinte passa, com indicadorIE 9 e sem IE', () => {
    const r = prep((o) => { o.cliente!.tipoPessoa = 'PF'; o.cliente!.cpfCnpj = '529.982.247-25'; o.cliente!.rgIe = 'MG-12.345.678'; o.cliente!.contribuinte = false; });
    expect(r.bloqueios).toEqual([]);
    expect(r.payload?.dest).toMatchObject({ cpf: '52998224725', indicadorIE: 9 });
    expect(r.payload?.dest).not.toHaveProperty('ie');
  });

  it('2. CNPJ inválido, curto ou alfanumérico', () => {
    expect(codigos(prep((o) => { o.cliente!.cpfCnpj = '11.222.333/0001-80'; }))).toContain('DEST_CNPJ_INVALIDO');
    expect(codigos(prep((o) => { o.cliente!.cpfCnpj = '1122233300018'; }))).toContain('DEST_CNPJ_INVALIDO');
    expect(codigos(prep((o) => { o.cliente!.cpfCnpj = '12.ABC.345/01DE-35'; }))).toContain('DEST_DOC_ALFANUMERICO');
    expect(codigos(prep((o) => { o.cliente!.cpfCnpj = null; }))).toContain('DEST_DOC_AUSENTE');
  });

  it('3. sem endereço', () => {
    const r = prep((o) => { o.cliente!.endereco = null; o.cliente!.bairro = ' '; o.cliente!.cidade = null; });
    expect(r.bloqueios.filter((b) => b.codigo === 'DEST_ENDERECO').map((b) => b.campo)).toEqual([
      'destinatario.endereco.logradouro', 'destinatario.endereco.bairro', 'destinatario.endereco.cidade',
    ]);
    expect(r.payload).toBeNull();
  });

  it('sem número vai "SN" com aviso', () => {
    const r = prep((o) => { o.cliente!.numero = ''; });
    expect(r.bloqueios).toEqual([]);
    expect(r.payload?.dest.endereco.numero).toBe('SN');
    expect(r.avisos.map((a) => a.codigo)).toContain('DEST_NUMERO_SN');
  });

  it('4. IE inconsistente com contribuinte bloqueia, sem corrigir', () => {
    // o caso real encontrado no banco: contribuinte = true e rg_ie vazio
    const semIe = prep((o) => { o.cliente!.rgIe = null; });
    expect(codigos(semIe)).toContain('DEST_IE_INCONSISTENTE');
    expect(semIe.snapshot.destinatario?.contribuinte).toBe(true); // nada foi "corrigido"
    expect(codigos(prep((o) => { o.cliente!.contribuinte = false; }))).toContain('DEST_IE_INCONSISTENTE');
    expect(codigos(prep((o) => { o.cliente!.contribuinte = null; }))).toContain('DEST_IE_INDEFINIDO');
    expect(codigos(prep((o) => { o.cliente!.rgIe = 'ABC123'; }))).toContain('DEST_IE_INVALIDA');
    expect(codigos(prep((o) => { o.cliente!.tipoPessoa = 'PF'; o.cliente!.cpfCnpj = '52998224725'; }))).toContain('DEST_IE_INCONSISTENTE');
  });

  it('IE ISENTO de contribuinte vira indicadorIE 2 sem IE no payload', () => {
    const r = prep((o) => { o.cliente!.rgIe = 'isento'; });
    expect(r.bloqueios).toEqual([]);
    expect(r.payload?.dest.indicadorIE).toBe(2);
    expect(r.payload?.dest).not.toHaveProperty('ie');
  });

  it('5. IBGE inválido ou de outra UF', () => {
    expect(codigos(prep((o) => { o.cliente!.ibge = '310620'; }))).toContain('DEST_IBGE');
    expect(codigos(prep((o) => { o.cliente!.ibge = null; }))).toContain('DEST_IBGE');
    const outraUf = prep((o) => { o.cliente!.ibge = '3550308'; }); // São Paulo com UF MG
    expect(outraUf.bloqueios.find((b) => b.codigo === 'DEST_IBGE')?.mensagem).toMatch(/não pertence à UF MG/);
  });

  it('CEP com tamanho errado bloqueia; ausente só avisa', () => {
    expect(codigos(prep((o) => { o.cliente!.cep = '3013001'; }))).toContain('DEST_CEP');
    const semCep = prep((o) => { o.cliente!.cep = null; });
    expect(semCep.bloqueios).toEqual([]);
    expect(semCep.payload?.dest.endereco).not.toHaveProperty('cep');
  });

  it('cliente ausente bloqueia', () => {
    expect(codigos(prep((o) => { o.cliente = null; }))).toContain('DEST_AUSENTE');
  });
});

describe('itens', () => {
  it('6. NCM ausente', () => {
    expect(codigos(prep((o) => { item(o).produto!.ncm = null; }))).toContain('ITEM_NCM_AUSENTE');
  });

  it('7. NCM inválido', () => {
    for (const ncm of ['8471301', '847130120', '8471X012', '00000000']) {
      expect(codigos(prep((o) => { item(o).produto!.ncm = ncm; }))).toContain('ITEM_NCM_INVALIDO');
    }
    expect(prep((o) => { item(o).produto!.ncm = '8471.30.12'; }).payload?.items[0].ncm).toBe('84713012');
  });

  it('8. CFOP ausente', () => {
    expect(codigos(prep((o) => { item(o).produto!.cfop = ''; }))).toContain('ITEM_CFOP_AUSENTE');
  });

  it('9. CFOP inválido ou incoerente com operação interna', () => {
    expect(codigos(prep((o) => { item(o).produto!.cfop = '510'; }))).toContain('ITEM_CFOP_INVALIDO');
    expect(codigos(prep((o) => { item(o).produto!.cfop = '6102'; }))).toContain('ITEM_CFOP_INCOERENTE');
    expect(codigos(prep((o) => { item(o).produto!.cfop = '1102'; }))).toContain('ITEM_CFOP_INCOERENTE');
  });

  it('10. CSOSN ausente, CST no lugar de CSOSN, inválido ou que exige dados ausentes', () => {
    expect(codigos(prep((o) => { item(o).produto!.csosn = null; }))).toContain('ITEM_CSOSN_AUSENTE');
    expect(codigos(prep((o) => { item(o).produto!.csosn = '00'; }))).toContain('ITEM_CSOSN_INVALIDO');
    expect(codigos(prep((o) => { item(o).produto!.csosn = '104'; }))).toContain('ITEM_CSOSN_INVALIDO');
    for (const csosn of ['101', '201', '202', '203', '900']) {
      expect(codigos(prep((o) => { item(o).produto!.csosn = csosn; }))).toContain('ITEM_CSOSN_NAO_SUPORTADO');
    }
  });

  it('11. CST PIS/COFINS ausente, de entrada ou que exige alíquota', () => {
    expect(codigos(prep((o) => { item(o).produto!.cstPisCofins = null; }))).toContain('ITEM_CST_PIS_COFINS_AUSENTE');
    expect(codigos(prep((o) => { item(o).produto!.cstPisCofins = '50'; }))).toContain('ITEM_CST_PIS_COFINS_INVALIDO');
    for (const cst of ['01', '02', '03', '49', '99']) {
      expect(codigos(prep((o) => { item(o).produto!.cstPisCofins = cst; }))).toContain('ITEM_CST_PIS_COFINS_SEM_ALIQUOTA');
    }
  });

  it('12. quantidade <= 0', () => {
    expect(codigos(prep((o) => { item(o).item.quantidade = '0.000'; }))).toContain('ITEM_QUANTIDADE');
    expect(codigos(prep((o) => { item(o).item.quantidade = '-1.000'; }))).toContain('ITEM_QUANTIDADE');
  });

  it('13. valor unitário inválido', () => {
    expect(codigos(prep((o) => { item(o).item.precoUnitario = '0.00'; }))).toContain('ITEM_VALOR_UNITARIO');
    expect(codigos(prep((o) => { item(o).item.precoUnitario = 'abc'; }))).toContain('ITEM_VALOR_UNITARIO');
  });

  it('14. valor bruto = quantidade × unitário, não valor_total_item', () => {
    const r = prep((o) => {
      const it = item(o).item;
      it.quantidade = '3.000'; it.precoUnitario = '33.33'; it.descontoItemValor = '9.99'; it.valorTotalItem = '90.00';
      o.venda.subtotal = '370.00'; o.venda.valorTotal = '370.00';
    });
    expect(r.bloqueios).toEqual([]);
    expect(r.payload?.items[0]).toMatchObject({ quantidade: 3, valorUnitario: 33.33, valorTotal: 99.99, desconto: 9.99 });
  });

  it('15. desconto por item vai em items[].desconto; maior que o item bloqueia', () => {
    const r = prep((o) => {
      item(o).item.descontoItemValor = '50.00'; item(o).item.valorTotalItem = '1150.00';
      o.venda.subtotal = '1430.00'; o.venda.valorTotal = '1430.00';
    });
    expect(r.bloqueios).toEqual([]);
    expect(r.payload?.items[0]).toMatchObject({ valorTotal: 1200, desconto: 50 });
    expect(r.payload?.items[1]).not.toHaveProperty('desconto');
    expect(codigos(prep((o) => { item(o).item.descontoItemValor = '1300.00'; }))).toContain('ITEM_DESCONTO');
  });

  it('total do item gravado diferente do calculado bloqueia', () => {
    expect(codigos(prep((o) => { item(o).item.valorTotalItem = '1199.99'; }))).toContain('ITEM_TOTAL_DIVERGENTE');
  });

  it('EAN inválido bloqueia; SEM GTIN é omitido', () => {
    expect(codigos(prep((o) => { item(o).produto!.codigoEan = '4006381333932'; }))).toContain('ITEM_EAN_INVALIDO');
    expect(prep((o) => { item(o).produto!.codigoEan = 'SEM GTIN'; }).payload?.items[0]).not.toHaveProperty('ean');
  });

  it('CEST: 7 dígitos vai no payload; formato errado bloqueia', () => {
    expect(prep((o) => { item(o).produto!.cest = '21.064.00'; }).payload?.items[0].cest).toBe('2106400');
    expect(codigos(prep((o) => { item(o).produto!.cest = '123'; }))).toContain('ITEM_CEST_INVALIDO');
  });

  it('origem diferente de 0 bloqueia (contrato não tem o campo)', () => {
    expect(codigos(prep((o) => { item(o).produto!.origem = '2'; }))).toContain('ITEM_ORIGEM_NAO_SUPORTADA');
  });

  it('unidade e descrição com tamanho fora do limite bloqueiam', () => {
    expect(codigos(prep((o) => { item(o).item.produtoUnidade = 'UNIDADE'; }))).toContain('ITEM_UNIDADE');
    expect(codigos(prep((o) => { item(o).item.produtoDescricao = 'X'.repeat(121); }))).toContain('ITEM_DESCRICAO');
  });
});

describe('totais e rateio', () => {
  it('16. desconto geral rateado proporcionalmente ao valor líquido', () => {
    const r = prep((o) => { o.venda.descontoValor = '148.00'; o.venda.valorTotal = '1332.00'; });
    expect(r.bloqueios).toEqual([]);
    expect(r.payload?.items.map((i) => i.desconto)).toEqual([120, 28]);
  });

  it('17. rateio com sobra de centavos: soma exata, sobra no último item', () => {
    const r = prep((o) => {
      // três itens iguais, desconto de 1,00 → 0,33 + 0,33 + 0,34
      const base = o.itens[1];
      o.itens = [0, 1, 2].map((i) => ({
        item: { ...base.item, id: `00000000-0000-4000-8000-0000000000d${i}`, ordem: i, quantidade: '1.000', precoUnitario: '10.00', valorTotalItem: '10.00' },
        produto: base.produto,
      }));
      o.venda.subtotal = '30.00'; o.venda.descontoValor = '1.00'; o.venda.valorTotal = '29.00';
    });
    expect(r.bloqueios).toEqual([]);
    expect(r.payload?.items.map((i) => i.desconto)).toEqual([0.33, 0.33, 0.34]);
    expect(r.snapshot.itens.map((i) => i.descontoRateado)).toEqual(['0.33', '0.33', '0.34']);
  });

  it('rateio que passaria do valor do item bloqueia', () => {
    const r = prep((o) => {
      const base = o.itens[1];
      o.itens = [0, 1, 2].map((i) => ({
        item: { ...base.item, id: `00000000-0000-4000-8000-0000000000e${i}`, ordem: i, quantidade: '1.000', precoUnitario: '0.01', valorTotalItem: '0.01' },
        produto: base.produto,
      }));
      o.venda.subtotal = '0.03'; o.venda.descontoValor = '0.02'; o.venda.valorTotal = '0.01';
    });
    expect(codigos(r)).toContain('RATEIO_DESCONTO');
  });

  it('18. acréscimo rateado em items[].outrasDespesas', () => {
    const r = prep((o) => { o.venda.acrescimo = '14.80'; o.venda.valorTotal = '1494.80'; });
    expect(r.bloqueios).toEqual([]);
    expect(r.payload?.items.map((i) => i.outrasDespesas)).toEqual([12, 2.8]);
  });

  it('19. divergência de totais bloqueia', () => {
    expect(codigos(prep((o) => { o.venda.valorTotal = '1480.01'; }))).toContain('TOTAL_DIVERGENTE');
    expect(codigos(prep((o) => { o.venda.subtotal = '1400.00'; }))).toContain('TOTAL_SUBTOTAL_DIVERGENTE');
  });

  it('20. frete > 0 sem modalidade bloqueia', () => {
    const r = prep((o) => { o.venda.valorFrete = '50.00'; o.venda.valorTotal = '1530.00'; });
    expect(codigos(r)).toEqual(['FRETE_SEM_MODALIDADE']);
  });
});

describe('pagamento', () => {
  it('21. forma de pagamento desconhecida bloqueia', () => {
    expect(codigos(prep((o) => { o.formaPagamento!.tipo = 'Outros'; }))).toContain('PAGAMENTO_DESCONHECIDO');
    expect(codigos(prep((o) => { o.formaPagamento!.tipo = null; }))).toContain('PAGAMENTO_DESCONHECIDO');
    expect(codigos(prep((o) => { o.formaPagamento = null; }))).toContain('PAGAMENTO_AUSENTE');
  });

  it('22. PIX sem tipo definido bloqueia com a mensagem combinada', () => {
    const r = prep((o) => { o.formaPagamento!.tipo = 'PIX'; });
    expect(r.bloqueios).toEqual([
      expect.objectContaining({ codigo: 'PAGAMENTO_PIX_INDEFINIDO', mensagem: 'Tipo de PIX precisa ser definido para emissão da NF-e.' }),
    ]);
  });

  it('PIX com tipo definido nas regras usa 17 ou 20', () => {
    expect(prep((o) => { o.formaPagamento!.tipo = 'PIX'; }, { ...REGRAS, tipoPix: '17' }).payload?.pagamentos[0].tipoPagamento).toBe('17');
    expect(prep((o) => { o.formaPagamento!.tipo = 'PIX'; }, { ...REGRAS, tipoPix: '20' }).payload?.pagamentos[0].tipoPagamento).toBe('20');
  });

  it('mapeamento só com correspondência literal da tabela oficial', () => {
    const casos: Record<string, string> = {
      Dinheiro: '01', Cheque: '02', 'Cartão Crédito': '03', 'Cartão Débito': '04',
      Crediário: '05', Boleto: '15', Transferência: '18',
    };
    for (const [tipo, tPag] of Object.entries(casos)) expect(tPagDaForma(tipo)).toEqual({ ok: true, tPag });
    expect(tPagDaForma('Outros')).toEqual({ ok: false, motivo: 'desconhecido' });
    expect(tPagDaForma('PIX')).toEqual({ ok: false, motivo: 'pix_indefinido' });
  });
});

describe('operação', () => {
  it('23. destinatário fora da UF do emitente (MG) bloqueia', () => {
    const r = prep((o) => { o.cliente!.estado = 'GO'; o.cliente!.ibge = '5208707'; });
    expect(r.bloqueios.find((b) => b.codigo === 'OPERACAO_INTERESTADUAL')?.mensagem).toMatch(/^Emissão interestadual ainda não configurada/);
  });

  it('24. consumidor final vem da finalidade da compra: uso próprio = 1, revenda = 0', () => {
    const usoProprio = prep();
    expect(usoProprio.payload?.consumidorFinal).toBe(1);
    expect(usoProprio.snapshot.operacao).toMatchObject({ finalidadeCompra: 'USO_PROPRIO', consumidorFinal: 1 });

    const revenda = prep((o) => { o.venda.finalidadeCompra = 'REVENDA'; });
    expect(revenda.bloqueios).toEqual([]);
    expect(revenda.payload?.consumidorFinal).toBe(0);
    expect(revenda.snapshot.operacao).toMatchObject({ finalidadeCompra: 'REVENDA', consumidorFinal: 0 });
    // A finalidade muda o payload, então muda o hash (prévia vista deixa de valer).
    expect(revenda.payloadHash).not.toBe(usoProprio.payloadHash);
  });

  it('24b. venda sem finalidade da compra bloqueia (sem default escondido)', () => {
    const r = prep((o) => { o.venda.finalidadeCompra = null; });
    const b = r.bloqueios.find((x) => x.codigo === 'CONSUMIDOR_FINAL_INDEFINIDO');
    expect(b?.campo).toBe('venda.finalidadeCompra');
    expect(b?.mensagem).toMatch(/Finalidade da compra não informada/);
    expect(r.payload).toBeNull();
    expect(r.payloadHash).toBeNull();
    expect(consumidorFinalDaFinalidade('OUTRA')).toBeNull();
  });

  it('24c. revenda para não contribuinte bloqueia (rejeição 696); uso próprio para não contribuinte passa', () => {
    const naoContrib = (o: OrigemVendaNfe) => { o.cliente!.contribuinte = false; o.cliente!.rgIe = null; };
    expect(codigos(prep((o) => { naoContrib(o); o.venda.finalidadeCompra = 'REVENDA'; }))).toContain('CONSUMIDOR_FINAL_INCOERENTE');
    expect(codigos(prep(naoContrib))).not.toContain('CONSUMIDOR_FINAL_INCOERENTE');
  });

  it('25. presença do comprador indefinida bloqueia; não presencial exige intermediador', () => {
    expect(codigos(prep(undefined, {}))).toContain('PRESENCA_INDEFINIDA');
    expect(codigos(prep(undefined, { presencaComprador: 2 }))).toContain('INTERMEDIADOR_INDEFINIDO');
    const ok = prep(undefined, { presencaComprador: 2, indicadorIntermediador: 0 });
    expect(ok.bloqueios).toEqual([]);
    expect(ok.payload?.indicadorIntermediador).toBe(0);
  });

  it('25b. regras de produção (contador, 05/10/2026): presencial, sem intermediador', () => {
    expect(regrasOperacaoNfe()).toEqual({ presencaComprador: 1 });
    const r = prep(undefined, regrasOperacaoNfe());
    expect(r.bloqueios).toEqual([]);
    expect(r.payload?.presencaComprador).toBe(1);
    expect(r.payload).not.toHaveProperty('indicadorIntermediador');
  });

  it('sem finalidade e sem regras bloqueia as duas decisões', () => {
    const r = prep((o) => { o.venda.finalidadeCompra = null; }, {});
    expect(codigos(r)).toEqual(expect.arrayContaining(['CONSUMIDOR_FINAL_INDEFINIDO', 'PRESENCA_INDEFINIDA']));
    expect(r.payload).toBeNull();
    expect(r.payloadHash).toBeNull();
  });

  it('venda cancelada, orçamento ou inativa bloqueia', () => {
    expect(codigos(prep((o) => { o.venda.status = 'CANCELADA'; }))).toContain('VENDA_STATUS');
    expect(codigos(prep((o) => { o.venda.tipo = 'ORCAMENTO'; }))).toContain('VENDA_TIPO');
    expect(codigos(prep((o) => { o.venda.ativo = false; }))).toContain('VENDA_INATIVA');
  });

  it('emitente com ambiente desconhecido, com CRT diferente de 1 ou ausente bloqueia (produção não bloqueia: Etapa 9)', () => {
    expect(codigos(prep((o) => { o.emitente!.ambiente = 'xyz'; }))).toContain('AMBIENTE_BLOQUEADO');
    expect(codigos(prep((o) => { o.emitente!.ambiente = 'producao'; }))).not.toContain('AMBIENTE_BLOQUEADO');
    expect(codigos(prep((o) => { o.emitente!.crt = 3; }))).toContain('EMITENTE_CRT');
    expect(codigos(prep((o) => { o.emitente = null; }))).toContain('EMITENTE_AUSENTE');
  });
});

describe('homologação', () => {
  it('26. nome do destinatário vira o literal da SEFAZ só no payload', () => {
    const o = fixture();
    const r = prepararNfeVenda(o, REGRAS);
    expect(r.payload?.dest.nome).toBe('NF-E EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL');
    expect(r.snapshot.destinatario?.nome).toBe('CLIENTE TESTE LTDA');
    expect(o.cliente!.nomeRazaoSocial).toBe('CLIENTE TESTE LTDA'); // entrada intacta
  });

  it('nome acima de 60 caracteres só avisa em homologação (vai o literal)', () => {
    const r = prep((o) => { o.cliente!.nomeRazaoSocial = 'N'.repeat(61); });
    expect(r.bloqueios).toEqual([]);
    expect(r.avisos.map((a) => a.codigo)).toContain('DEST_NOME_LONGO');
  });
});

describe('produção (Etapa 9)', () => {
  it('nome REAL do destinatário no payload; snapshot e hash distintos dos de homologação', () => {
    const homolog = prep();
    const r = prep((o) => { o.emitente!.ambiente = 'producao'; });
    expect(r.bloqueios).toEqual([]);
    expect(r.payload?.dest.nome).toBe('CLIENTE TESTE LTDA');
    expect(r.snapshot.emitente?.ambiente).toBe('producao');
    expect(r.payloadHash).not.toBe(homolog.payloadHash);
  });

  it('nome acima de 60 caracteres BLOQUEIA em produção', () => {
    const r = prep((o) => { o.emitente!.ambiente = 'producao'; o.cliente!.nomeRazaoSocial = 'N'.repeat(61); });
    expect(r.bloqueios.map((b) => b.codigo)).toContain('DEST_NOME');
    expect(r.payload).toBeNull();
  });
});

describe('determinismo e hash', () => {
  it('27. mesma venda → mesmo snapshot e mesmo payload, qualquer que seja a ordem de chegada dos itens', () => {
    const a = prep();
    const b = prep((o) => { o.itens.reverse(); });
    expect(b.snapshot).toEqual(a.snapshot);
    expect(b.payload).toEqual(a.payload);
    expect(jsonCanonico(b.snapshot)).toBe(jsonCanonico(a.snapshot));
  });

  it('28. hash determinístico e independente da ordem das chaves', () => {
    const a = prep();
    expect(prep().payloadHash).toBe(a.payloadHash);
    const reordenado = Object.fromEntries(Object.entries(a.payload!).reverse()) as NonNullable<typeof a.payload>;
    expect(Object.keys(reordenado)[0]).not.toBe(Object.keys(a.payload!)[0]);
    expect(hashPayload(reordenado)).toBe(a.payloadHash);
  });

  it('jsonCanonico ordena chaves em todos os níveis e descarta undefined', () => {
    expect(jsonCanonico({ b: 1, a: { d: [2, { z: 1, y: undefined, x: 0 }], c: 'x' } })).toBe('{"a":{"c":"x","d":[2,{"x":0,"z":1}]},"b":1}');
  });

  it('29. alteração fiscal relevante muda o hash', () => {
    const base = prep().payloadHash;
    const mudancas: Array<(o: OrigemVendaNfe) => void> = [
      (o) => { item(o).produto!.ncm = '84713019'; },
      (o) => { item(o).produto!.cfop = '5405'; },
      (o) => { item(o).produto!.csosn = '400'; },
      (o) => { item(o).produto!.cstPisCofins = '08'; },
      (o) => { item(o).item.precoUnitario = '600.01'; item(o).item.valorTotalItem = '1200.02'; o.venda.subtotal = '1480.02'; o.venda.valorTotal = '1480.02'; },
      (o) => { o.cliente!.cpfCnpj = '11444777000161'; },
      (o) => { o.formaPagamento!.tipo = 'Dinheiro'; },
    ];
    for (const m of mudancas) {
      const r = prep(m);
      expect(r.bloqueios).toEqual([]);
      expect(r.payloadHash).not.toBe(base);
    }
  });
});

describe('30. nada sensível no snapshot/payload', () => {
  it('campos extras da origem (certificado, teste, segredos) não vazam', () => {
    const segredos = ['ntaas_live_SEGREDO123', 'senha-do-certificado', 'whsec_teste', 'x-fiscal-secret-valor'];
    const r = prep((o) => {
      Object.assign(o.emitente!, {
        certificadoStatus: segredos[1],
        certificadoValidade: new Date('2027-01-01'),
        ultimoTesteResultado: { apiKey: segredos[0] },
        apiKey: segredos[0],
      });
      Object.assign(o.cliente!, { token: segredos[2] });
      Object.assign(o.venda, { segredo: segredos[3] });
    });
    const json = JSON.stringify({ s: r.snapshot, p: r.payload });
    for (const s of segredos) expect(json).not.toContain(s);
    const chaves = JSON.stringify({ s: r.snapshot, p: r.payload }, (k, v) => {
      if (k) expect(k).not.toMatch(/key|secret|senha|password|token|certificad|assinatura/i);
      return v;
    });
    expect(chaves).toBeTruthy();
  });

  it('a preparação não lê variáveis de ambiente', () => {
    const antes = prep().payloadHash;
    process.env.NOTAAS_API_KEY = 'ntaas_nao_deve_aparecer';
    try {
      const r = prep();
      expect(r.payloadHash).toBe(antes);
      expect(JSON.stringify(r)).not.toContain('ntaas_nao_deve_aparecer');
    } finally {
      delete process.env.NOTAAS_API_KEY;
    }
  });
});
