import { eq } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { clientes } from '@/db/schema/clientes';
import { baseRequest } from './client';
import type { BaseCustomerInput, BaseEntityResponse } from './types';

export class ClienteSemCpfCnpjError extends Error {
  constructor(nome: string) {
    super(
      `Cliente "${nome}" está sem CPF/CNPJ. ` +
        `A SEFAZ exige o documento do destinatário para emitir NF-e.`,
    );
    this.name = 'ClienteSemCpfCnpjError';
  }
}

/** Remove pontuação: a API espera só dígitos. */
function apenasDigitos(valor: string): string {
  return valor.replace(/\D/g, '');
}

/**
 * Garante que o cliente existe no Base ERP e devolve o id externo.
 *
 * Estratégia lazy: só sobe para o Base ERP no momento em que uma NF-e
 * precisa dele. Se o id já está gravado, não há chamada de rede.
 */
export async function sincronizarCliente(clienteId: string): Promise<string> {
  const [cliente] = await db
    .select()
    .from(clientes)
    .where(eq(clientes.id, clienteId))
    .limit(1);

  if (!cliente) {
    throw new Error(`Cliente ${clienteId} não encontrado.`);
  }

  if (cliente.baseCustomerId) {
    return cliente.baseCustomerId;
  }

  if (!cliente.cpfCnpj) {
    throw new ClienteSemCpfCnpjError(cliente.nomeRazaoSocial);
  }

  const payload: BaseCustomerInput = {
    name: cliente.nomeRazaoSocial,
    cpfCnpj: apenasDigitos(cliente.cpfCnpj),
    externalReference: `CLIENTE-${cliente.codigo}`,
    ...(cliente.email ? { email: cliente.email } : {}),
    ...(cliente.celular
      ? { mobilePhone: apenasDigitos(cliente.celular) }
      : {}),
  };

  const { data } = await baseRequest<BaseEntityResponse>(
    '/api/v1/customers',
    { method: 'POST', body: JSON.stringify(payload) },
  );

  if (data?.id === undefined || data?.id === null || String(data.id).trim() === '') {
    throw new Error(
      `Base ERP aceitou o cliente "${cliente.nomeRazaoSocial}" mas não devolveu um id. ` +
        `A sincronização não pode continuar sem ele.`,
    );
  }

  const baseCustomerId = String(data.id);

  try {
    await db
      .update(clientes)
      .set({ baseCustomerId, updatedAt: new Date() })
      .where(eq(clientes.id, clienteId));
  } catch (err) {
    // O registro JÁ existe no Base ERP, mas não conseguimos guardar o id aqui.
    // Sem esta mensagem a próxima tentativa criaria um segundo cliente no ERP
    // fiscal, silenciosamente. O operador precisa vincular o id à mão.
    throw new Error(
      `Cliente "${cliente.nomeRazaoSocial}" foi criado no Base ERP com o id ` +
        `${baseCustomerId}, mas não foi possível gravar esse id no banco local. ` +
        `Vincule manualmente antes de emitir NF-e para este cliente, ou uma ` +
        `segunda via será criada no ERP. Erro original: ${
          err instanceof Error ? err.message : String(err)
        }`,
    );
  }

  return baseCustomerId;
}
