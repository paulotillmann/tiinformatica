// nfeProc 4.00 FICTÍCIO e completo para os testes do modelo do DANFE (6E.4).
// Nenhum dado real: CNPJs, nomes, endereços e chaves são inventados.

export interface ItemFicticio {
  codigo?: string;
  descricao?: string;
  infAdProd?: string;
  ncm?: string;
  cfop?: string;
  unidade?: string;
  qCom?: string;
  vUnCom?: string;
  vProd?: string;
  vDesc?: string;
  /** Grupo ICMS completo (padrão: ICMSSN102, origem 0). */
  icms?: string;
  ipi?: string;
}

export interface OpcoesNfeFicticia {
  chave?: string;
  tpAmb?: '1' | '2';
  tpEmis?: string;
  cStat?: string;
  chNFeProtocolo?: string;
  semProtocolo?: boolean;
  itens?: ItemFicticio[];
  /** Grupos opcionais: false = não aparecem no XML. */
  dhSaiEnt?: string | false;
  cobr?: boolean;
  transporta?: boolean;
  infCpl?: string | false;
  infAdFisco?: string;
  obsCont?: Array<{ campo: string; texto: string }>;
  destIe?: string | false;
  destCpf?: string;
  issqn?: boolean;
  vNF?: string;
}

export const CHAVE_FICTICIA = '31261099888777000155550030000001091759749797';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export const ITEM_PADRAO: Required<Omit<ItemFicticio, 'infAdProd' | 'vDesc' | 'ipi'>> = {
  codigo: '00007',
  descricao: 'CARTUCHO DE TINTA FICTICIO AMARELO',
  ncm: '32151900',
  cfop: '5102',
  unidade: 'UND',
  qCom: '4.0000',
  vUnCom: '45.0000000000',
  vProd: '180.00',
  icms: '<ICMS><ICMSSN102><orig>0</orig><CSOSN>102</CSOSN></ICMSSN102></ICMS>',
};

function det(n: number, it: ItemFicticio): string {
  const i = { ...ITEM_PADRAO, ...it };
  return `<det nItem="${n}"><prod><cProd>${esc(i.codigo)}</cProd><cEAN>SEM GTIN</cEAN><xProd>${esc(i.descricao)}</xProd>` +
    `<NCM>${i.ncm}</NCM><CFOP>${i.cfop}</CFOP><uCom>${i.unidade}</uCom><qCom>${i.qCom}</qCom><vUnCom>${i.vUnCom}</vUnCom>` +
    `<vProd>${i.vProd}</vProd><cEANTrib>SEM GTIN</cEANTrib><uTrib>${i.unidade}</uTrib><qTrib>${i.qCom}</qTrib>` +
    `<vUnTrib>${i.vUnCom}</vUnTrib>${i.vDesc ? `<vDesc>${i.vDesc}</vDesc>` : ''}<indTot>1</indTot></prod>` +
    `<imposto><vTotTrib>0.00</vTotTrib>${i.icms}${i.ipi ?? ''}` +
    `<PIS><PISOutr><CST>49</CST><vBC>0.00</vBC><pPIS>0.00</pPIS><vPIS>0.00</vPIS></PISOutr></PIS>` +
    `<COFINS><COFINSOutr><CST>49</CST><vBC>0.00</vBC><pCOFINS>0.00</pCOFINS><vCOFINS>0.00</vCOFINS></COFINSOutr></COFINS></imposto>` +
    `${i.infAdProd ? `<infAdProd>${esc(i.infAdProd)}</infAdProd>` : ''}</det>`;
}

export function nfeFicticia(o: OpcoesNfeFicticia = {}): string {
  const chave = o.chave ?? CHAVE_FICTICIA;
  const tpAmb = o.tpAmb ?? '2';
  const itens = o.itens ?? [{}];
  const dhSaiEnt = o.dhSaiEnt === undefined ? '2026-10-21T13:05:20-03:00' : o.dhSaiEnt;
  const infCpl = o.infCpl === undefined
    ? 'DOCUMENTO EMITIDO POR ME OU EPP OPTANTE PELO SIMPLES NACIONAL. VAL APROX TRIBUTOS: 1,00 FEDERAL (FONTE: IBPT)'
    : o.infCpl;
  const destDoc = o.destCpf ? `<CPF>${o.destCpf}</CPF>` : '<CNPJ>12345678000195</CNPJ>';
  const destIe = o.destIe === undefined ? '<indIEDest>1</indIEDest><IE>0018327070037</IE>' : o.destIe === false ? '<indIEDest>9</indIEDest>' : `<indIEDest>1</indIEDest><IE>${o.destIe}</IE>`;
  const vNF = o.vNF ?? '2536.00';
  const prot = o.semProtocolo ? '' :
    `<protNFe versao="4.00"><infProt Id="ID131268017658682"><tpAmb>${tpAmb}</tpAmb><verAplic>MG-FICTICIO</verAplic>` +
    `<chNFe>${o.chNFeProtocolo ?? chave}</chNFe><dhRecbto>2026-10-21T13:05:20-03:00</dhRecbto><nProt>131268017658682</nProt>` +
    `<digVal>ZmljdGljaW8=</digVal><cStat>${o.cStat ?? '100'}</cStat><xMotivo>Autorizado o uso da NF-e</xMotivo></infProt></protNFe>`;

  return `<?xml version="1.0" encoding="UTF-8"?><nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00">` +
    `<NFe xmlns="http://www.portalfiscal.inf.br/nfe"><infNFe Id="NFe${chave}" versao="4.00">` +
    `<ide><cUF>31</cUF><cNF>75974979</cNF><natOp>VENDA</natOp><mod>55</mod><serie>3</serie><nNF>109</nNF>` +
    `<dhEmi>2026-10-21T13:05:20-03:00</dhEmi>${dhSaiEnt ? `<dhSaiEnt>${dhSaiEnt}</dhSaiEnt>` : ''}<tpNF>1</tpNF><idDest>1</idDest>` +
    `<cMunFG>3103504</cMunFG><tpImp>1</tpImp><tpEmis>${o.tpEmis ?? '1'}</tpEmis><cDV>7</cDV><tpAmb>${tpAmb}</tpAmb>` +
    `<finNFe>1</finNFe><indFinal>0</indFinal><indPres>1</indPres><procEmi>0</procEmi><verProc>FICTICIO 1.0</verProc>` +
    (o.tpEmis && o.tpEmis !== '1' ? `<dhCont>2026-10-21T12:00:00-03:00</dhCont><xJust>SEFAZ FORA DO AR PARA TESTE FICTICIO</xJust>` : '') +
    `</ide>` +
    `<emit><CNPJ>99888777000155</CNPJ><xNome>EMITENTE FICTICIO &amp; CIA LTDA</xNome><xFant>FICTICIO</xFant>` +
    `<enderEmit><xLgr>RUA DAS FLORES</xLgr><nro>115</nro><xCpl>SALA 2</xCpl><xBairro>CENTRO</xBairro><cMun>3103504</cMun>` +
    `<xMun>ARAGUARI</xMun><UF>MG</UF><CEP>38440000</CEP><cPais>1058</cPais><xPais>BRASIL</xPais><fone>3432410000</fone></enderEmit>` +
    `<IE>0018233470090</IE><CRT>1</CRT></emit>` +
    `<dest>${destDoc}<xNome>CLIENTE FICTICIO LTDA</xNome>` +
    `<enderDest><xLgr>R GUATEMALA</xLgr><nro>725</nro><xBairro>TIBERY</xBairro><cMun>3170206</cMun><xMun>UBERLANDIA</xMun>` +
    `<UF>MG</UF><CEP>38405062</CEP><cPais>1058</cPais><xPais>BRASIL</xPais></enderDest>${destIe}<email>cliente@exemplo.invalid</email></dest>` +
    itens.map((it, i) => det(i + 1, it)).join('') +
    `<total><ICMSTot><vBC>0.00</vBC><vICMS>0.00</vICMS><vICMSDeson>0.00</vICMSDeson><vFCP>0.00</vFCP><vBCST>0.00</vBCST>` +
    `<vST>0.00</vST><vFCPST>0.00</vFCPST><vFCPSTRet>0.00</vFCPSTRet><vProd>${vNF}</vProd><vFrete>0.00</vFrete><vSeg>0.00</vSeg>` +
    `<vDesc>0.00</vDesc><vII>0.00</vII><vIPI>0.00</vIPI><vIPIDevol>0.00</vIPIDevol><vPIS>0.00</vPIS><vCOFINS>0.00</vCOFINS>` +
    `<vOutro>0.00</vOutro><vNF>${vNF}</vNF><vTotTrib>797.58</vTotTrib></ICMSTot>` +
    (o.issqn ? `<ISSQNtot><vServ>100.00</vServ><vBC>100.00</vBC><vISS>5.00</vISS></ISSQNtot>` : '') +
    `</total>` +
    `<transp><modFrete>1</modFrete>` +
    (o.transporta ? `<transporta><CNPJ>11222333000181</CNPJ><xNome>TRANSPORTADORA FICTICIA</xNome><IE>0011112220033</IE>` +
      `<xEnder>AV BRASIL 10</xEnder><xMun>UBERLANDIA</xMun><UF>MG</UF></transporta>` +
      `<veicTransp><placa>ABC1D23</placa><UF>MG</UF><RNTC>12345678</RNTC></veicTransp>` : '') +
    `<vol><qVol>1</qVol><esp>CAIXA</esp><nVol>0513700086</nVol><pesoL>1.500</pesoL><pesoB>1.750</pesoB></vol></transp>` +
    (o.cobr ? `<cobr><fat><nFat>109</nFat><vOrig>${vNF}</vOrig><vDesc>0.00</vDesc><vLiq>${vNF}</vLiq></fat>` +
      `<dup><nDup>001</nDup><dVenc>2026-11-20</dVenc><vDup>1268.00</vDup></dup>` +
      `<dup><nDup>002</nDup><dVenc>2026-12-20</dVenc><vDup>1268.00</vDup></dup></cobr>` : '') +
    `<pag><detPag><indPag>1</indPag><tPag>15</tPag><vPag>${vNF}</vPag></detPag></pag>` +
    (infCpl !== false || o.infAdFisco || o.obsCont
      ? `<infAdic>${o.infAdFisco ? `<infAdFisco>${esc(o.infAdFisco)}</infAdFisco>` : ''}` +
        `${infCpl ? `<infCpl>${esc(infCpl)}</infCpl>` : ''}` +
        (o.obsCont ?? []).map((c) => `<obsCont xCampo="${esc(c.campo)}"><xTexto>${esc(c.texto)}</xTexto></obsCont>`).join('') +
        `</infAdic>`
      : '') +
    `</infNFe><Signature xmlns="http://www.w3.org/2000/09/xmldsig#"><SignatureValue>ZmljdGljaW8=</SignatureValue></Signature></NFe>` +
    prot + `</nfeProc>`;
}
