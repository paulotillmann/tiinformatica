// @vitest-environment node
//
// 6E.4 — modelo do DANFE: XML autorizado → campos do DANFE e folhas.
// Só XML FICTÍCIO (tests/helpers/danfe-xml.ts); nenhum dado real.

import { describe, it, expect } from 'vitest';
import {
  LAYOUT_PADRAO,
  MARCA_CANCELADA,
  MARCA_CONTINGENCIA,
  MARCA_HOMOLOGACAO,
  formataDecimal,
  formataDocumento,
  formataIe,
  linhasDoItem,
  montaDanfe,
  paginaDanfe,
  quebraTexto,
  type Danfe,
  type ItemDanfe,
  type OpcoesDanfe,
} from '@/supabase/functions/_shared/danfe-modelo';
import { CHAVE_FICTICIA, nfeFicticia, type ItemFicticio, type OpcoesNfeFicticia } from '../helpers/danfe-xml';

function danfe(o: OpcoesNfeFicticia = {}, opcoes: OpcoesDanfe = {}): Danfe {
  const r = montaDanfe(nfeFicticia(o), opcoes);
  if (r.tipo !== 'ok') throw new Error(`esperado ok: ${r.motivo}`);
  return r.danfe;
}

/** Todos os itens das folhas, na ordem: tem de ser a lista original. */
const itensDasFolhas = (d: Danfe) => d.folhas.flatMap((f) => f.itens);

function confereFolhas(d: Danfe, layout = LAYOUT_PADRAO) {
  expect(itensDasFolhas(d)).toEqual(d.itens);
  d.folhas.forEach((f, i) => {
    expect(f.numero).toBe(i + 1);
    expect(f.total).toBe(d.folhas.length);
    expect(f.rotulo).toBe(`Folha ${i + 1} / ${d.folhas.length}`);
    const cap = i === 0 ? layout.linhasItensPrimeira : layout.linhasItensDemais;
    expect(f.linhasItens).toBe(f.itens.reduce((s, it) => s + linhasDoItem(it), 0));
    if (f.itens.length > 1) expect(f.linhasItens).toBeLessThanOrEqual(cap);
  });
}

describe('fixture', () => {
  it('chave fictícia tem 44 dígitos', () => {
    expect(CHAVE_FICTICIA).toMatch(/^\d{44}$/);
  });
});

describe('NF-e com 1 item — todos os campos', () => {
  const d = danfe({ cobr: true, transporta: true });

  it('canhoto', () => {
    expect(d.canhoto).toEqual({
      emitente: 'EMITENTE FICTICIO & CIA LTDA',
      destinatario: 'CLIENTE FICTICIO LTDA',
      numero: '000.000.109',
      serie: '3',
      dataEmissao: '21/10/2026',
      valorTotal: '2536,00',
    });
  });

  it('emitente', () => {
    expect(d.emitente).toEqual({
      nome: 'EMITENTE FICTICIO & CIA LTDA',
      fantasia: 'FICTICIO',
      documento: '99.888.777/0001-55',
      inscricaoEstadual: '001.823347-0090',
      inscricaoEstadualSt: '',
      inscricaoMunicipal: '',
      endereco: {
        logradouro: 'RUA DAS FLORES', numero: '115', complemento: 'SALA 2', bairro: 'CENTRO',
        municipio: 'ARAGUARI', uf: 'MG', cep: '38440-000', fone: '(34) 3241-0000',
      },
    });
  });

  it('identificação, chave e protocolo', () => {
    expect(d.identificacao).toEqual({
      numero: '000.000.109',
      serie: '3',
      modelo: '55',
      tipoOperacao: '1',
      naturezaOperacao: 'VENDA',
      chave: CHAVE_FICTICIA,
      chaveFormatada: '3126 1099 8887 7700 0155 5500 3000 0001 0917 5974 9797',
      codigoBarras: CHAVE_FICTICIA,
      protocolo: '131268017658682',
      dataProtocolo: '21/10/2026',
      horaProtocolo: '13:05:20',
      dataEmissao: '21/10/2026',
      horaEmissao: '13:05:20',
      dataSaidaEntrada: '21/10/2026',
      horaSaidaEntrada: '13:05:20',
      ambiente: '2',
      tipoEmissao: '1',
      dataContingencia: '',
      horaContingencia: '',
      justificativaContingencia: '',
    });
  });

  it('destinatário', () => {
    expect(d.destinatario).toEqual({
      nome: 'CLIENTE FICTICIO LTDA',
      documento: '12.345.678/0001-95',
      inscricaoEstadual: '001.832707-0037',
      email: 'cliente@exemplo.invalid',
      endereco: {
        logradouro: 'R GUATEMALA', numero: '725', complemento: '', bairro: 'TIBERY',
        municipio: 'UBERLANDIA', uf: 'MG', cep: '38405-062', fone: '',
      },
    });
  });

  it('fatura, duplicatas e pagamento', () => {
    expect(d.fatura).toEqual({ numero: '109', valorOriginal: '2536,00', valorDesconto: '0,00', valorLiquido: '2536,00' });
    expect(d.duplicatas).toEqual([
      { numero: '001', vencimento: '20/11/2026', valor: '1268,00' },
      { numero: '002', vencimento: '20/12/2026', valor: '1268,00' },
    ]);
    expect(d.pagamentos).toEqual([{ codigo: '15', forma: 'Boleto Bancário', indicador: '1', valor: '2536,00' }]);
  });

  it('cálculo do imposto: zeros em branco, totais sempre', () => {
    expect(d.impostos).toEqual({
      baseIcms: '', valorIcms: '', valorIcmsDesonerado: '', valorFcp: '', baseIcmsSt: '', valorIcmsSt: '', valorFcpSt: '',
      valorProdutos: '2536,00', valorFrete: '', valorSeguro: '', valorDesconto: '', outrasDespesas: '', valorII: '',
      valorIpi: '', valorIpiDevolvido: '', valorPis: '', valorCofins: '', valorTotalNota: '2536,00',
      valorAproximadoTributos: '797,58',
    });
    expect(d.issqn).toBeNull();
  });

  it('transportador e volumes', () => {
    expect(d.transporte).toEqual({
      modalidade: '1',
      modalidadeDescricao: 'Por conta do Destinatário (FOB)',
      nome: 'TRANSPORTADORA FICTICIA',
      documento: '11.222.333/0001-81',
      inscricaoEstadual: '001.111222-0033',
      endereco: 'AV BRASIL 10',
      municipio: 'UBERLANDIA',
      uf: 'MG',
      placa: 'ABC1D23',
      placaUf: 'MG',
      codigoAntt: '12345678',
      volumes: [{ quantidade: '1', especie: 'CAIXA', marca: '', numeracao: '0513700086', pesoBruto: '1,750', pesoLiquido: '1,500' }],
    });
  });

  it('item (colunas do quadro de produtos)', () => {
    expect(d.itens).toEqual([{
      nItem: '1', codigo: '00007', descricao: 'CARTUCHO DE TINTA FICTICIO AMARELO', informacaoAdicional: '',
      descricaoLinhas: ['CARTUCHO DE TINTA FICTICIO AMARELO'], codigoLinhas: ['00007'], ncm: '32151900', cst: '0102', cfop: '5102', unidade: 'UND',
      quantidade: '4', valorUnitario: '45,00', valorTotal: '180,00', valorDesconto: '', baseIcms: '', valorIcms: '',
      valorIpi: '', aliquotaIcms: '', aliquotaIpi: '',
    }]);
  });

  it('dados adicionais e folha única', () => {
    expect(d.adicionais.complementares).toContain('OPTANTE PELO SIMPLES NACIONAL');
    expect(d.adicionais.fisco).toBe('');
    expect(d.folhas).toHaveLength(1);
    expect(d.folhas[0].rotulo).toBe('Folha 1 / 1');
    expect(d.folhas[0].adicionais.join(' ')).toBe(d.adicionais.complementares);
    expect(d.folhas[0].fisco).toEqual([]);
    confereFolhas(d);
  });

  it('homologação: marca SEM VALOR FISCAL', () => {
    expect(d.situacao).toEqual({ homologacao: true, cancelada: false, contingencia: false, marcas: [MARCA_HOMOLOGACAO] });
  });
});

describe('itens com ICMS normal e IPI', () => {
  it('CST com origem, BC, alíquotas e valores; desconto do item', () => {
    const d = danfe({
      itens: [{
        vDesc: '10.00',
        icms: '<ICMS><ICMS00><orig>1</orig><CST>00</CST><modBC>3</modBC><vBC>170.00</vBC><pICMS>18.0000</pICMS><vICMS>30.60</vICMS></ICMS00></ICMS>',
        ipi: '<IPI><cEnq>999</cEnq><IPITrib><CST>50</CST><vBC>170.00</vBC><pIPI>5.0000</pIPI><vIPI>8.50</vIPI></IPITrib></IPI>',
      }],
    });
    expect(d.itens[0]).toMatchObject({
      cst: '100', valorDesconto: '10,00', baseIcms: '170,00', valorIcms: '30,60', aliquotaIcms: '18,00',
      valorIpi: '8,50', aliquotaIpi: '5,00',
    });
  });

  it('IPI não tributado: colunas de IPI em branco', () => {
    const d = danfe({ itens: [{ ipi: '<IPI><cEnq>999</cEnq><IPINT><CST>53</CST></IPINT></IPI>' }] });
    expect(d.itens[0]).toMatchObject({ valorIpi: '', aliquotaIpi: '' });
  });
});

describe('campo ausente no XML fica vazio (nada inventado)', () => {
  const d = danfe({ dhSaiEnt: false, cobr: false, transporta: false, infCpl: false, destIe: false });

  it('datas e grupos ausentes', () => {
    expect(d.identificacao.dataSaidaEntrada).toBe('');
    expect(d.identificacao.horaSaidaEntrada).toBe('');
    expect(d.fatura).toBeNull();
    expect(d.duplicatas).toEqual([]);
    expect(d.destinatario.inscricaoEstadual).toBe('');
    expect(d.destinatario.endereco.fone).toBe('');
    expect(d.emitente.inscricaoEstadualSt).toBe('');
  });

  it('transportador ausente: só modalidade e volumes do XML', () => {
    expect(d.transporte).toMatchObject({ nome: '', documento: '', inscricaoEstadual: '', endereco: '', municipio: '', uf: '', placa: '', placaUf: '', codigoAntt: '' });
    expect(d.transporte.volumes[0].marca).toBe('');
  });

  it('sem informações adicionais', () => {
    expect(d.adicionais).toEqual({ complementares: '', fisco: '' });
    expect(d.folhas).toHaveLength(1);
    expect(d.folhas[0].adicionais).toEqual([]);
  });

  it('nenhum campo de texto tem valor de preenchimento', () => {
    const textos: string[] = [];
    const varre = (v: unknown) => {
      if (typeof v === 'string') textos.push(v);
      else if (Array.isArray(v)) v.forEach(varre);
      else if (v && typeof v === 'object') Object.values(v).forEach(varre);
    };
    varre(d);
    for (const s of textos) expect(s).not.toMatch(/^(—|-|N\/A|null|undefined|NaN)$/);
  });

  it('destinatário pessoa física: CPF formatado', () => {
    expect(danfe({ destCpf: '12345678909' }).destinatario.documento).toBe('123.456.789-09');
  });
});

describe('NF-e cancelada', () => {
  it('marca CANCELADA por cima do resto, campos iguais aos da autorizada', () => {
    const autorizada = danfe();
    const cancelada = danfe({}, { cancelada: true });
    expect(cancelada.situacao).toEqual({ homologacao: true, cancelada: true, contingencia: false, marcas: [MARCA_CANCELADA, MARCA_HOMOLOGACAO] });
    expect({ ...cancelada, situacao: null }).toEqual({ ...autorizada, situacao: null });
  });
});

describe('ambiente', () => {
  it('produção (tpAmb 1): sem marca de homologação', () => {
    const d = danfe({ tpAmb: '1' });
    expect(d.situacao).toEqual({ homologacao: false, cancelada: false, contingencia: false, marcas: [] });
    expect(d.identificacao.ambiente).toBe('1');
  });

  it('homologação (tpAmb 2): marca de homologação', () => {
    expect(danfe({ tpAmb: '2' }).situacao.marcas).toEqual([MARCA_HOMOLOGACAO]);
  });

  it('contingência (tpEmis ≠ 1): marca e dados da contingência', () => {
    const d = danfe({ tpEmis: '6' });
    expect(d.situacao.marcas).toContain(MARCA_CONTINGENCIA);
    expect(d.identificacao).toMatchObject({
      tipoEmissao: '6', dataContingencia: '21/10/2026', horaContingencia: '12:00:00',
      justificativaContingencia: 'SEFAZ FORA DO AR PARA TESTE FICTICIO',
    });
  });

  it('ISSQN só aparece quando o XML traz', () => {
    expect(danfe({ issqn: true }).issqn).toEqual({ inscricaoMunicipal: '', valorServicos: '100,00', baseIssqn: '100,00', valorIssqn: '5,00' });
  });
});

describe('quebra de folhas', () => {
  const muitos = (n: number, extra: (i: number) => ItemFicticio = () => ({})): ItemFicticio[] =>
    Array.from({ length: n }, (_, i) => ({ codigo: String(i + 1).padStart(5, '0'), descricao: `PRODUTO FICTICIO ${i + 1}`, ...extra(i) }));

  it('250 itens de 1 linha: 30 na folha 1 e 62 nas seguintes, todos em ordem', () => {
    const d = danfe({ itens: muitos(250) });
    expect(d.itens).toHaveLength(250);
    expect(d.folhas.map((f) => f.itens.length)).toEqual([30, 62, 62, 62, 34]);
    expect(d.folhas.map((f) => f.rotulo)).toEqual(['Folha 1 / 5', 'Folha 2 / 5', 'Folha 3 / 5', 'Folha 4 / 5', 'Folha 5 / 5']);
    expect(itensDasFolhas(d).map((i) => i.nItem)).toEqual(Array.from({ length: 250 }, (_, i) => String(i + 1)));
    confereFolhas(d);
  });

  it('exatamente a capacidade da folha 1: uma folha só', () => {
    const d = danfe({ itens: muitos(30) });
    expect(d.folhas).toHaveLength(1);
    expect(danfe({ itens: muitos(31) }).folhas.map((f) => f.itens.length)).toEqual([30, 1]);
  });

  it('descrição longa e infAdProd: item ocupa várias linhas e nunca é partido', () => {
    const longa = 'PRODUTO FICTICIO COM DESCRICAO MUITO LONGA PARA OCUPAR MAIS DE UMA LINHA NA COLUNA DO DANFE';
    const d = danfe({ itens: muitos(210, (i) => (i % 3 === 0 ? { descricao: longa, infAdProd: 'LOTE FICTICIO 123 VALIDADE 12/2027' } : {})) });
    const multi = d.itens.find((i) => i.descricaoLinhas.length > 1)!;
    expect(multi.descricaoLinhas).toEqual([
      'PRODUTO FICTICIO COM DESCRICAO MUITO LONGA PARA OCUPAR MAIS',
      'DE UMA LINHA NA COLUNA DO DANFE',
      'LOTE FICTICIO 123 VALIDADE 12/2027',
    ]);
    expect(multi.informacaoAdicional).toBe('LOTE FICTICIO 123 VALIDADE 12/2027');
    confereFolhas(d);
    // Folha cheia: o próximo item não caberia nela.
    for (let i = 0; i < d.folhas.length - 1; i++) {
      const f = d.folhas[i];
      const cap = i === 0 ? LAYOUT_PADRAO.linhasItensPrimeira : LAYOUT_PADRAO.linhasItensDemais;
      expect(f.linhasItens + linhasDoItem(d.folhas[i + 1].itens[0])).toBeGreaterThan(cap);
    }
  });

  it('990 itens (máximo da NF-e) sem perder nem repetir item', () => {
    const d = danfe({ itens: muitos(990) });
    expect(new Set(itensDasFolhas(d).map((i) => i.nItem)).size).toBe(990);
    expect(d.folhas).toHaveLength(1 + Math.ceil((990 - 30) / 62));
    confereFolhas(d);
  });

  it('item maior que a folha inteira vai sozinho, sem travar', () => {
    const it = { descricaoLinhas: Array(5).fill('X') } as ItemDanfe;
    const folhas = paginaDanfe([it, it, it], { complementares: '', fisco: '' }, { ...LAYOUT_PADRAO, linhasItensPrimeira: 3, linhasItensDemais: 3 });
    expect(folhas.map((f) => f.itens.length)).toEqual([1, 1, 1]);
  });

  it('código longo quebrado: o item ocupa o maior entre código e descrição', () => {
    const d = danfe({ itens: [{ codigo: 'CODIGO-FICTICIO-MUITO-LONGO' }] }, { layout: { quebraCodigo: (c) => quebraTexto(c, 10) } });
    expect(d.itens[0].codigoLinhas).toEqual(['CODIGO-FIC', 'TICIO-MUIT', 'O-LONGO']);
    expect(d.folhas[0].linhasItens).toBe(3);
  });

  it('dados adicionais longos continuam na folha seguinte, sem perder linha', () => {
    const texto = Array.from({ length: 40 }, (_, i) => `OBSERVACAO FICTICIA NUMERO ${i + 1}.`).join('\n');
    const d = danfe({ infCpl: texto });
    expect(d.folhas).toHaveLength(2);
    expect(d.folhas[0].adicionais).toHaveLength(LAYOUT_PADRAO.linhasAdicionaisPrimeira);
    expect(d.folhas[1].itens).toEqual([]);
    expect(d.folhas.flatMap((f) => f.adicionais)).toEqual(texto.split('\n'));
    confereFolhas(d);
  });

  it('continuação dos dados adicionais aproveita a última folha de itens', () => {
    const texto = Array.from({ length: 20 }, (_, i) => `LINHA ${i + 1}`).join('\n');
    const d = danfe({ itens: muitos(40), infCpl: texto });
    expect(d.folhas).toHaveLength(2);
    expect(d.folhas[1].itens).toHaveLength(10);
    expect(d.folhas[1].adicionais).toEqual(texto.split('\n').slice(12));
  });

  it('obsCont e infAdFisco entram nos quadros certos', () => {
    const d = danfe({ infAdFisco: 'INFORMACAO FICTICIA DO FISCO', obsCont: [{ campo: 'PEDIDO', texto: '4567' }] });
    expect(d.adicionais.complementares.split('\n').at(-1)).toBe('PEDIDO: 4567');
    expect(d.folhas[0].fisco).toEqual(['INFORMACAO FICTICIA DO FISCO']);
  });
});

describe('XML recusado (nunca vira DANFE)', () => {
  const recusa = (xml: string) => {
    const r = montaDanfe(xml);
    expect(r.tipo).toBe('invalido');
    return r.tipo === 'invalido' ? r.motivo : '';
  };

  it('sem protocolo', () => expect(recusa(nfeFicticia({ semProtocolo: true }))).toMatch(/protocolo/));
  it('protocolo de outra chave', () => expect(recusa(nfeFicticia({ chNFeProtocolo: '3'.repeat(44) }))).toMatch(/outra chave/));
  it('não autorizada (cStat 110 denegada)', () => expect(recusa(nfeFicticia({ cStat: '110' }))).toMatch(/cStat/));
  it('mal formado', () => expect(recusa(nfeFicticia().replace('</nfeProc>', ''))).toMatch(/mal formado/));
  it('com DTD', () => expect(recusa(`<!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]>${nfeFicticia()}`)).toMatch(/DTD/));
  it('NF-e sem nfeProc (só a NFe assinada)', () => {
    const so = nfeFicticia().replace(/^.*?<NFe /, '<NFe ').replace(/<protNFe.*$/, '');
    expect(recusa(so)).toMatch(/esperado nfeProc/);
  });
  it('autorizada fora do prazo (cStat 150) é aceita', () => {
    expect(montaDanfe(nfeFicticia({ cStat: '150' })).tipo).toBe('ok');
  });
});

describe('formatação', () => {
  it('decimais como texto, sem arredondar', () => {
    expect(formataDecimal('2536.00', 2)).toBe('2536,00');
    expect(formataDecimal('12345678901.99', 2)).toBe('12345678901,99');
    expect(formataDecimal('4.0000', 0)).toBe('4');
    expect(formataDecimal('1.5000', 0)).toBe('1,5');
    expect(formataDecimal('45.0000000000', 2)).toBe('45,00');
    expect(formataDecimal('0.1234567891', 2)).toBe('0,1234567891');
    expect(formataDecimal('0.1', 2)).toBe('0,10');
    expect(formataDecimal('abc', 2)).toBe('abc');
  });

  it('documentos e IE', () => {
    expect(formataDocumento('99888777000155')).toBe('99.888.777/0001-55');
    expect(formataDocumento('EXT-123')).toBe('EXT-123');
    expect(formataIe('0018233470090', 'MG')).toBe('001.823347-0090');
    expect(formataIe('ISENTO', 'MG')).toBe('ISENTO');
    expect(formataIe('123456789', 'SP')).toBe('123456789');
  });

  it('quebra de texto nos espaços; palavra maior que a linha é partida', () => {
    expect(quebraTexto('AAA BBB CCC', 7)).toEqual(['AAA BBB', 'CCC']);
    expect(quebraTexto('ABCDEFGHIJ', 4)).toEqual(['ABCD', 'EFGH', 'IJ']);
    expect(quebraTexto('', 10)).toEqual([]);
  });

  it('entidades do XML viram o caractere', () => {
    expect(danfe().emitente.nome).toBe('EMITENTE FICTICIO & CIA LTDA');
  });
});
