'use client';

import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  ArrowLeft,
  UserPlus,
  User,
  Building,
  Phone,
  Mail,
  MapPin,
  Search,
  CheckCircle2,
  Loader2,
  FileText,
  RotateCcw,
  ShoppingBag,
  Sparkles,
} from 'lucide-react';
import { createClienteAction } from '@/app/actions/clientes';
import type { TipoPessoa, ClienteFormData } from '@/components/clients/types';
import type { Cliente } from '@/db/schema/clientes';
import { toast } from 'sonner';
import { cn } from '@/lib/utils/cn';

const ESTADOS_BR = [
  'AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA',
  'MT', 'MS', 'MG', 'PA', 'PB', 'PR', 'PE', 'PI', 'RJ', 'RN',
  'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO',
];

export default function MobileNovoClientePage() {
  const router = useRouter();

  // Loading & Submitting
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isSearchingCep, setIsSearchingCep] = useState(false);

  // Success Modal
  const [createdCliente, setCreatedCliente] = useState<Cliente | null>(null);
  const [showSuccessModal, setShowSuccessModal] = useState(false);

  // Form State
  const [tipoPessoa, setTipoPessoa] = useState<TipoPessoa>('PF');
  const [nomeRazaoSocial, setNomeRazaoSocial] = useState('');
  const [nomeFantasia, setNomeFantasia] = useState('');
  const [cpfCnpj, setCpfCnpj] = useState('');
  const [rgIe, setRgIe] = useState('');

  // Contact
  const [nomeContato, setNomeContato] = useState('');
  const [celular, setCelular] = useState('');
  const [telefone, setTelefone] = useState('');
  const [email, setEmail] = useState('');

  // Address
  const [cep, setCep] = useState('');
  const [endereco, setEndereco] = useState('');
  const [numero, setNumero] = useState('');
  const [complemento, setComplemento] = useState('');
  const [bairro, setBairro] = useState('');
  const [cidade, setCidade] = useState('');
  const [estado, setEstado] = useState('RS');

  // Notes
  const [observacoes, setObservacoes] = useState('');

  // Format Helpers
  function formatCpfCnpj(val: string) {
    const raw = val.replace(/\D/g, '');
    if (tipoPessoa === 'PF') {
      // 000.000.000-00
      return raw
        .slice(0, 11)
        .replace(/(\d{3})(\d)/, '$1.$2')
        .replace(/(\d{3})(\d)/, '$1.$2')
        .replace(/(\d{3})(\d{1,2})$/, '$1-$2');
    } else {
      // 00.000.000/0000-00
      return raw
        .slice(0, 14)
        .replace(/^(\d{2})(\d)/, '$1.$2')
        .replace(/^(\d{2})\.(\d{3})(\d)/, '$1.$2.$3')
        .replace(/\.(\d{3})(\d)/, '.$1/$2')
        .replace(/(\d{4})(\d)/, '$1-$2');
    }
  }

  function formatPhone(val: string) {
    const raw = val.replace(/\D/g, '').slice(0, 11);
    if (raw.length <= 10) {
      return raw.replace(/^(\d{2})(\d{4})(\d{0,4})/, '($1) $2-$3');
    }
    return raw.replace(/^(\d{2})(\d{5})(\d{0,4})/, '($1) $2-$3');
  }

  function formatCep(val: string) {
    return val.replace(/\D/g, '').slice(0, 8).replace(/^(\d{5})(\d{0,3})/, '$1-$2');
  }

  // ViaCEP Search
  async function handleSearchCep() {
    const rawCep = cep.replace(/\D/g, '');
    if (rawCep.length !== 8) {
      toast.error('Informe um CEP válido com 8 dígitos.');
      return;
    }

    setIsSearchingCep(true);
    try {
      const res = await fetch(`https://viacep.com.br/ws/${rawCep}/json/`);
      const data = await res.json();

      if (data.erro) {
        toast.error('CEP não encontrado.');
      } else {
        setEndereco(data.logradouro || '');
        setBairro(data.bairro || '');
        setCidade(data.localidade || '');
        if (data.uf && ESTADOS_BR.includes(data.uf)) {
          setEstado(data.uf);
        }
        toast.success('Endereço preenchido automaticamente!');
      }
    } catch {
      toast.error('Erro ao consultar CEP.');
    } finally {
      setIsSearchingCep(false);
    }
  }

  // Reset Form
  function handleResetForm() {
    setTipoPessoa('PF');
    setNomeRazaoSocial('');
    setNomeFantasia('');
    setCpfCnpj('');
    setRgIe('');
    setNomeContato('');
    setCelular('');
    setTelefone('');
    setEmail('');
    setCep('');
    setEndereco('');
    setNumero('');
    setComplemento('');
    setBairro('');
    setCidade('');
    setEstado('RS');
    setObservacoes('');
    setCreatedCliente(null);
    setShowSuccessModal(false);
  }

  // Submit
  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();

    if (!nomeRazaoSocial.trim()) {
      toast.error(tipoPessoa === 'PF' ? 'Informe o Nome Completo do cliente.' : 'Informe a Razão Social.');
      return;
    }

    setIsSubmitting(true);

    try {
      const formData: ClienteFormData = {
        tipoPessoa,
        nomeRazaoSocial: nomeRazaoSocial.trim(),
        nomeFantasia: nomeFantasia.trim() || undefined,
        cpfCnpj: cpfCnpj.trim() || undefined,
        rgIe: rgIe.trim() || undefined,
        nomeContato: nomeContato.trim() || undefined,
        celular: celular.trim() || undefined,
        telefone: telefone.trim() || undefined,
        email: email.trim() || undefined,
        cep: cep.trim() || undefined,
        endereco: endereco.trim() || undefined,
        numero: numero.trim() || undefined,
        complemento: complemento.trim() || undefined,
        bairro: bairro.trim() || undefined,
        cidade: cidade.trim() || undefined,
        estado: estado.trim() || undefined,
        observacoes: observacoes.trim() || undefined,
        ativo: true,
      };

      const res = await createClienteAction(formData);

      if (!res.success || !res.data) {
        toast.error(res.error || 'Erro ao cadastrar cliente.');
        setIsSubmitting(false);
        return;
      }

      setCreatedCliente(res.data);
      setShowSuccessModal(true);
      toast.success('Cliente cadastrado com sucesso!');
    } catch {
      toast.error('Erro inesperado ao salvar cliente.');
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <div className="flex-1 flex flex-col pb-12">
      {/* Sticky Header */}
      <div className="sticky top-0 z-40 bg-white/90 dark:bg-[#050811]/90 backdrop-blur-xl border-b border-slate-200/80 dark:border-sky-500/15 px-4 py-3 flex items-center justify-between transition-colors">
        <Link
          href="/mobile/clientes"
          className="flex items-center gap-1.5 text-xs font-semibold text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white active:scale-95 transition-transform"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>Voltar</span>
        </Link>
        <span className="text-sm font-bold text-slate-900 dark:text-white">Cadastrar Cliente</span>
        <div className="w-12 text-right">
          <span className="text-[10px] font-bold text-sky-600 dark:text-[#00e5ff] uppercase">
            {tipoPessoa}
          </span>
        </div>
      </div>

      <div className="px-4 py-4 max-w-md mx-auto w-full space-y-4">
        <form onSubmit={handleSubmit} className="space-y-4">
          {/* ─── 1. TIPO DE PESSOA ─── */}
          <div className="rounded-2xl border border-slate-200/90 dark:border-sky-500/20 bg-white dark:bg-[#0a0f1d] p-3.5 space-y-2 shadow-xs">
            <label className="text-xs font-bold uppercase tracking-wider text-sky-700 dark:text-sky-400 flex items-center gap-1.5">
              <UserPlus className="h-3.5 w-3.5 text-sky-600 dark:text-[#00e5ff]" />
              Tipo de Pessoa
            </label>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  setTipoPessoa('PF');
                  setCpfCnpj('');
                }}
                className={cn(
                  'py-2.5 rounded-xl text-xs font-bold transition-all border flex items-center justify-center gap-1.5 cursor-pointer',
                  tipoPessoa === 'PF'
                    ? 'bg-sky-500/10 text-sky-700 border-sky-400 dark:bg-[#00e5ff]/15 dark:text-[#00e5ff] dark:border-[#00e5ff]/50 shadow-xs'
                    : 'bg-slate-50 dark:bg-[#050811] text-slate-600 dark:text-zinc-400 border-slate-200 dark:border-zinc-800'
                )}
              >
                <User className="h-3.5 w-3.5" />
                <span>Pessoa Física (PF)</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setTipoPessoa('PJ');
                  setCpfCnpj('');
                }}
                className={cn(
                  'py-2.5 rounded-xl text-xs font-bold transition-all border flex items-center justify-center gap-1.5 cursor-pointer',
                  tipoPessoa === 'PJ'
                    ? 'bg-sky-500/10 text-sky-700 border-sky-400 dark:bg-[#00e5ff]/15 dark:text-[#00e5ff] dark:border-[#00e5ff]/50 shadow-xs'
                    : 'bg-slate-50 dark:bg-[#050811] text-slate-600 dark:text-zinc-400 border-slate-200 dark:border-zinc-800'
                )}
              >
                <Building className="h-3.5 w-3.5" />
                <span>Pessoa Jurídica (PJ)</span>
              </button>
            </div>
          </div>

          {/* ─── 2. DADOS PRINCIPAIS ─── */}
          <div className="rounded-2xl border border-slate-200/90 dark:border-sky-500/20 bg-white dark:bg-[#0a0f1d] p-3.5 space-y-3 shadow-xs">
            <h2 className="text-xs font-bold uppercase tracking-wider text-sky-700 dark:text-sky-400 flex items-center gap-1.5">
              <User className="h-3.5 w-3.5 text-sky-600 dark:text-[#00e5ff]" />
              Identificação do Cliente
            </h2>

            {/* Nome / Razão Social */}
            <div className="space-y-1">
              <label className="text-xs font-semibold text-slate-700 dark:text-zinc-300">
                {tipoPessoa === 'PF' ? 'Nome Completo *' : 'Razão Social *'}
              </label>
              <input
                type="text"
                required
                value={nomeRazaoSocial}
                onChange={(e) => setNomeRazaoSocial(e.target.value)}
                placeholder={tipoPessoa === 'PF' ? 'Ex: Carlos Alberto Silva' : 'Ex: Tech Solutions Ltda'}
                className="w-full rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50/80 dark:bg-[#050811] py-2.5 px-3 text-xs text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-zinc-500 focus:border-sky-500 dark:focus:border-[#00e5ff] focus:outline-none uppercase"
              />
            </div>

            {/* Nome Fantasia (se PJ) */}
            {tipoPessoa === 'PJ' && (
              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-700 dark:text-zinc-300">
                  Nome Fantasia
                </label>
                <input
                  type="text"
                  value={nomeFantasia}
                  onChange={(e) => setNomeFantasia(e.target.value)}
                  placeholder="Ex: Tech Solutions"
                  className="w-full rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50/80 dark:bg-[#050811] py-2.5 px-3 text-xs text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-zinc-500 focus:border-sky-500 dark:focus:border-[#00e5ff] focus:outline-none uppercase"
                />
              </div>
            )}

            {/* CPF / CNPJ e RG / IE */}
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-700 dark:text-zinc-300">
                  {tipoPessoa === 'PF' ? 'CPF' : 'CNPJ'}
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  value={cpfCnpj}
                  onChange={(e) => setCpfCnpj(formatCpfCnpj(e.target.value))}
                  placeholder={tipoPessoa === 'PF' ? '000.000.000-00' : '00.000.000/0000-00'}
                  className="w-full rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50/80 dark:bg-[#050811] py-2.5 px-3 text-xs text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-zinc-500 focus:border-sky-500 dark:focus:border-[#00e5ff] focus:outline-none"
                />
              </div>

              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-700 dark:text-zinc-300">
                  {tipoPessoa === 'PF' ? 'RG' : 'Inscrição Estadual'}
                </label>
                <input
                  type="text"
                  value={rgIe}
                  onChange={(e) => setRgIe(e.target.value)}
                  placeholder={tipoPessoa === 'PF' ? 'Ex: 1234567890' : 'Ex: Isento ou número'}
                  className="w-full rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50/80 dark:bg-[#050811] py-2.5 px-3 text-xs text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-zinc-500 focus:border-sky-500 dark:focus:border-[#00e5ff] focus:outline-none uppercase"
                />
              </div>
            </div>
          </div>

          {/* ─── 3. CONTATO ─── */}
          <div className="rounded-2xl border border-slate-200/90 dark:border-sky-500/20 bg-white dark:bg-[#0a0f1d] p-3.5 space-y-3 shadow-xs">
            <h2 className="text-xs font-bold uppercase tracking-wider text-sky-700 dark:text-sky-400 flex items-center gap-1.5">
              <Phone className="h-3.5 w-3.5 text-sky-600 dark:text-[#00e5ff]" />
              Contato & Comunicação
            </h2>

            <div className="space-y-1">
              <label className="text-xs font-semibold text-slate-700 dark:text-zinc-300">
                Nome do Contato / Responsável
              </label>
              <input
                type="text"
                value={nomeContato}
                onChange={(e) => setNomeContato(e.target.value.toUpperCase())}
                placeholder="Ex: JOÃO SILVA"
                className="w-full rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50/80 dark:bg-[#050811] py-2.5 px-3 text-xs text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-zinc-500 focus:border-sky-500 dark:focus:border-[#00e5ff] focus:outline-none uppercase"
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-700 dark:text-zinc-300">
                  Celular / WhatsApp *
                </label>
                <input
                  type="tel"
                  inputMode="tel"
                  value={celular}
                  onChange={(e) => setCelular(formatPhone(e.target.value))}
                  placeholder="(00) 00000-0000"
                  className="w-full rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50/80 dark:bg-[#050811] py-2.5 px-3 text-xs text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-zinc-500 focus:border-sky-500 dark:focus:border-[#00e5ff] focus:outline-none font-medium"
                />
              </div>

              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-700 dark:text-zinc-300">
                  Telefone Fixo
                </label>
                <input
                  type="tel"
                  inputMode="tel"
                  value={telefone}
                  onChange={(e) => setTelefone(formatPhone(e.target.value))}
                  placeholder="(00) 0000-0000"
                  className="w-full rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50/80 dark:bg-[#050811] py-2.5 px-3 text-xs text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-zinc-500 focus:border-sky-500 dark:focus:border-[#00e5ff] focus:outline-none"
                />
              </div>
            </div>

            <div className="space-y-1">
              <label className="text-xs font-semibold text-slate-700 dark:text-zinc-300">
                E-mail
              </label>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="cliente@email.com"
                className="w-full rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50/80 dark:bg-[#050811] py-2.5 px-3 text-xs text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-zinc-500 focus:border-sky-500 dark:focus:border-[#00e5ff] focus:outline-none lowercase"
              />
            </div>
          </div>

          {/* ─── 4. ENDEREÇO (ESSENCIAL PARA ENTREGA E VENDA) ─── */}
          <div className="rounded-2xl border border-slate-200/90 dark:border-sky-500/20 bg-white dark:bg-[#0a0f1d] p-3.5 space-y-3 shadow-xs">
            <h2 className="text-xs font-bold uppercase tracking-wider text-sky-700 dark:text-sky-400 flex items-center gap-1.5">
              <MapPin className="h-3.5 w-3.5 text-sky-600 dark:text-[#00e5ff]" />
              Endereço de Entrega & Cobrança
            </h2>

            {/* CEP com Busca */}
            <div className="space-y-1">
              <label className="text-xs font-semibold text-slate-700 dark:text-zinc-300">
                CEP
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  inputMode="numeric"
                  value={cep}
                  onChange={(e) => setCep(formatCep(e.target.value))}
                  placeholder="00000-000"
                  className="flex-1 rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50/80 dark:bg-[#050811] py-2.5 px-3 text-xs text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-zinc-500 focus:border-sky-500 dark:focus:border-[#00e5ff] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={handleSearchCep}
                  disabled={isSearchingCep}
                  className="px-3.5 rounded-xl bg-sky-50 dark:bg-sky-500/20 border border-sky-200 dark:border-sky-500/40 text-sky-700 dark:text-[#00e5ff] text-xs font-bold flex items-center gap-1 active:scale-95 transition-all disabled:opacity-50 cursor-pointer shadow-xs"
                >
                  {isSearchingCep ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <>
                      <Search className="h-3.5 w-3.5" />
                      <span>Buscar</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            {/* Rua e Número */}
            <div className="grid grid-cols-3 gap-2">
              <div className="col-span-2 space-y-1">
                <label className="text-xs font-semibold text-slate-700 dark:text-zinc-300">
                  Logradouro / Rua
                </label>
                <input
                  type="text"
                  value={endereco}
                  onChange={(e) => setEndereco(e.target.value)}
                  placeholder="Ex: Av. Brasil"
                  className="w-full rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50/80 dark:bg-[#050811] py-2.5 px-3 text-xs text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-zinc-500 focus:border-sky-500 dark:focus:border-[#00e5ff] focus:outline-none uppercase"
                />
              </div>

              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-700 dark:text-zinc-300">
                  Número
                </label>
                <input
                  type="text"
                  value={numero}
                  onChange={(e) => setNumero(e.target.value)}
                  placeholder="123"
                  className="w-full rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50/80 dark:bg-[#050811] py-2.5 px-3 text-xs text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-zinc-500 focus:border-sky-500 dark:focus:border-[#00e5ff] focus:outline-none uppercase"
                />
              </div>
            </div>

            {/* Bairro e Complemento */}
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-700 dark:text-zinc-300">
                  Bairro
                </label>
                <input
                  type="text"
                  value={bairro}
                  onChange={(e) => setBairro(e.target.value)}
                  placeholder="Ex: Centro"
                  className="w-full rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50/80 dark:bg-[#050811] py-2.5 px-3 text-xs text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-zinc-500 focus:border-sky-500 dark:focus:border-[#00e5ff] focus:outline-none uppercase"
                />
              </div>

              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-700 dark:text-zinc-300">
                  Complemento
                </label>
                <input
                  type="text"
                  value={complemento}
                  onChange={(e) => setComplemento(e.target.value)}
                  placeholder="Apto, Sala, Bloco..."
                  className="w-full rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50/80 dark:bg-[#050811] py-2.5 px-3 text-xs text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-zinc-500 focus:border-sky-500 dark:focus:border-[#00e5ff] focus:outline-none uppercase"
                />
              </div>
            </div>

            {/* Cidade e UF */}
            <div className="grid grid-cols-3 gap-2">
              <div className="col-span-2 space-y-1">
                <label className="text-xs font-semibold text-slate-700 dark:text-zinc-300">
                  Cidade
                </label>
                <input
                  type="text"
                  value={cidade}
                  onChange={(e) => setCidade(e.target.value)}
                  placeholder="Ex: Porto Alegre"
                  className="w-full rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50/80 dark:bg-[#050811] py-2.5 px-3 text-xs text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-zinc-500 focus:border-sky-500 dark:focus:border-[#00e5ff] focus:outline-none uppercase"
                />
              </div>

              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-700 dark:text-zinc-300">
                  UF
                </label>
                <select
                  value={estado}
                  onChange={(e) => setEstado(e.target.value)}
                  className="w-full rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50/80 dark:bg-[#050811] py-2.5 px-3 text-xs text-slate-900 dark:text-white focus:border-sky-500 dark:focus:border-[#00e5ff] focus:outline-none"
                >
                  {ESTADOS_BR.map((uf) => (
                    <option key={uf} value={uf} className="bg-white dark:bg-[#0a0f1d]">
                      {uf}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          {/* ─── 5. OBSERVAÇÕES ─── */}
          <div className="rounded-2xl border border-slate-200/90 dark:border-sky-500/20 bg-white dark:bg-[#0a0f1d] p-3.5 space-y-1.5 shadow-xs">
            <label className="text-xs font-bold uppercase tracking-wider text-sky-700 dark:text-sky-400 flex items-center gap-1.5">
              <FileText className="h-3.5 w-3.5 text-sky-600 dark:text-[#00e5ff]" />
              Observações Adicionais
            </label>
            <textarea
              rows={2}
              value={observacoes}
              onChange={(e) => setObservacoes(e.target.value)}
              placeholder="Informações relevantes sobre este cliente..."
              className="w-full rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50/80 dark:bg-[#050811] p-2.5 text-xs text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-zinc-500 focus:outline-none"
            />
          </div>

          {/* ─── 6. BOTÃO DE SALVAR ─── */}
          <div className="pt-2">
            <button
              type="submit"
              disabled={isSubmitting}
              className="w-full flex h-12 items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#00e5ff] via-[#38bdf8] to-[#0284c7] font-bold text-black text-sm shadow-[0_0_20px_rgba(0,229,255,0.35)] active:scale-[0.98] disabled:opacity-50 disabled:pointer-events-none cursor-pointer transition-transform"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin text-black" />
                  <span>Cadastrando Cliente...</span>
                </>
              ) : (
                <>
                  <CheckCircle2 className="h-4 w-4 stroke-[2.5]" />
                  <span>Salvar Cadastro do Cliente</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>

      {/* ─── MODAL DE SUCESSO PÓS-CADASTRO ─── */}
      {showSuccessModal && createdCliente && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/80 backdrop-blur-md p-0 sm:p-4 animate-in fade-in duration-200">
          <div className="w-full max-w-md rounded-t-3xl sm:rounded-3xl border border-slate-200/90 dark:border-sky-500/40 bg-white dark:bg-[#0a0f1d] text-slate-900 dark:text-white p-5 pb-[max(env(safe-area-inset-bottom),24px)] shadow-2xl space-y-4 animate-in slide-in-from-bottom duration-300">
            {/* Header com ícone de Sucesso */}
            <div className="text-center space-y-2 pt-2">
              <div className="mx-auto h-14 w-14 rounded-full bg-emerald-50 dark:bg-emerald-500/20 border border-emerald-300 dark:border-emerald-500/40 flex items-center justify-center text-emerald-600 dark:text-emerald-400 shadow-[0_0_20px_rgba(16,185,129,0.3)]">
                <CheckCircle2 className="h-8 w-8 stroke-[2.5]" />
              </div>

              <div>
                <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">
                  Cadastro Realizado com Sucesso
                </span>
                <h2 className="text-lg font-black tracking-tight text-slate-900 dark:text-white mt-0.5">
                  {createdCliente.nomeRazaoSocial}
                </h2>
                {createdCliente.codigo && (
                  <p className="text-xs font-mono text-sky-600 dark:text-[#00e5ff] font-bold">
                    Código #{String(createdCliente.codigo).padStart(3, '0')}
                  </p>
                )}
              </div>
            </div>

            {/* Ações Rápidas */}
            <div className="space-y-2.5 pt-2">
              {/* Botão Principal: Iniciar Venda com este cliente */}
              <button
                type="button"
                onClick={() => router.push(`/mobile/vendas/nova?clienteId=${createdCliente.id}`)}
                className="w-full flex h-12 items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#00e5ff] via-[#38bdf8] to-[#0284c7] font-bold text-black text-sm shadow-[0_0_20px_rgba(0,229,255,0.4)] active:scale-95 transition-all cursor-pointer"
              >
                <ShoppingBag className="h-4 w-4 stroke-[2.5]" />
                <span>Iniciar Venda com este Cliente</span>
              </button>

              <div className="grid grid-cols-2 gap-2">
                {/* Cadastrar Outro */}
                <button
                  type="button"
                  onClick={handleResetForm}
                  className="flex h-10 items-center justify-center gap-1.5 rounded-xl bg-slate-100 dark:bg-zinc-800 text-slate-800 dark:text-zinc-200 hover:bg-slate-200 dark:hover:bg-zinc-700 text-xs font-semibold active:scale-95 transition-all cursor-pointer"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>Cadastrar Outro</span>
                </button>

                {/* Ir para Lista de Clientes */}
                <button
                  type="button"
                  onClick={() => router.push('/mobile/clientes')}
                  className="flex h-10 items-center justify-center gap-1.5 rounded-xl border border-slate-200 dark:border-zinc-700 bg-white dark:bg-[#0a0f1d] text-slate-800 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-zinc-800 text-xs font-semibold active:scale-95 transition-all cursor-pointer"
                >
                  <span>Ver Clientes</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
