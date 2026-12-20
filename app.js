import { CONFIG } from './config.js';

const DEMO = !CONFIG.supabaseUrl || !CONFIG.supabaseAnonKey || new URLSearchParams(location.search).has('demo');
const NOME_APP = CONFIG.nomeApp || 'Painel do dia';

/* ================= utilidades ================= */
const $ = (sel, el = document) => el.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => crypto.randomUUID();
const agora = () => new Date().toISOString();
function iso(d) { return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); }
const hoje = () => iso(new Date());
function addDias(s, n) { const d = new Date(s + 'T12:00:00'); d.setDate(d.getDate() + n); return iso(d); }
const dow = (s) => new Date(s + 'T12:00:00').getDay();
const diffDias = (a, b) => Math.round((new Date(b + 'T12:00:00') - new Date(a + 'T12:00:00')) / 864e5);
const diaLocal = (ts) => (ts ? iso(new Date(ts)) : null);

const DIAS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
const DIAS_LONGOS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const STATUS = { a_fazer: 'A fazer', fazendo: 'Fazendo', aguardando: 'Aguardando', feita: 'Feita' };
const CATEG = { prova: 'Prova', trabalho: 'Trabalho', licao: 'Lição', estudo: 'Estudo', avaliacao: 'Avaliação' };
const CONCEITOS = { F: 'Fraco', I: 'Insuficiente', S: 'Suficiente', B: 'Bom', MB: 'Muito Bom' };
const TIPO = { rotina: 'Rotina', escola: 'Escola', avulsa: 'Avulsa' };
// Valores padrão dos pontos (os mesmos do banco; o responsável muda na aba Pontos)
const PADRAO_PONTOS = {
  rotina: 5, avulsa: 10, estudo: 10, licao: 5, trabalho: 15, prova: 0, avaliacao: 0,
  seq_dias: 7, seq_bonus: 20, nota: [[17, 50], [14, 25], [10, 10]], conceito: { S: 10, B: 25, MB: 50 },
};
const ORIGEM = { tarefa: 'Tarefa', rotina: 'Rotina', sequencia: 'Sequência', nota: 'Nota', troca: 'Troca', manual: 'Bônus' };
const TROCA = { pedida: 'Pedida', aprovada: 'Aprovada', recusada: 'Recusada', cancelada: 'Cancelada' };
const SIT = {
  atrasada: ['Atrasada', 'red'], hoje: ['Hoje', 'amber'], amanha: ['Amanhã', 'blue'], semana: ['Esta semana', 'blue'],
  depois: ['Depois', 'gray'], semdata: ['Sem data', 'gray'], aguardando: ['Aguardando', 'purple'], feita: ['Feita', 'green'],
};

function fmtData(s) { if (!s) return ''; const [, m, d] = s.split('-'); return `${DIAS[dow(s)]} ${d}/${m}`; }
function relativo(s) {
  const n = diffDias(hoje(), s);
  if (n === 0) return 'hoje';
  if (n === 1) return 'amanhã';
  if (n === -1) return 'ontem';
  if (n > 1 && n < 7) return DIAS_LONGOS[dow(s)];
  if (n < 0 && n > -7) return `há ${-n} dias`;
  return fmtData(s);
}
function numNota(v) {
  if (v === '' || v == null) return null;
  const n = Number(String(v).replace(',', '.'));
  return Number.isFinite(n) ? Math.max(0, Math.min(20, n)) : null;
}
const fmtNota = (n) => (n == null ? '—' : Number(n).toLocaleString('pt-BR', { maximumFractionDigits: 1 }));

/* ================= estado ================= */
const S = {
  eu: null, perfis: [], materias: [], tarefas: [], registros: [], comentarios: [],
  config: null, movs: [], recompensas: [], trocas: [],
  aba: localStorage.getItem('painel-aba') || 'hoje', filtro: 'tudo', verFeitas: false,
  mes: hoje().slice(0, 7), diaSel: hoje(),
};
let api;
let instalar = null;

const ehResp = () => S.eu?.papel === 'responsavel';
const nome = (id) => S.perfis.find((p) => p.id === id)?.nome || '—';
const materia = (id) => S.materias.find((m) => m.id === id);
const tarefa = (id) => S.tarefas.find((t) => t.id === id);

/* ================= pontos ================= */
const cfgPontos = (c = S.config) => ({ ...PADRAO_PONTOS, ...(c?.pontos || {}) });
function valorTarefa(t, c) {
  if (t.pontos != null) return Number(t.pontos);
  const k = t.tipo === 'escola' ? t.categoria || 'licao' : t.tipo;
  return Number(cfgPontos(c)[k]) || 0;
}
function bonusNota(t, c) {
  const cfg = cfgPontos(c);
  if (t.categoria === 'avaliacao' && t.conceito) return Number(cfg.conceito?.[t.conceito]) || 0;
  if (['prova', 'trabalho'].includes(t.categoria) && t.nota != null) {
    for (const [min, v] of cfg.nota || []) if (Number(t.nota) >= min) return Number(v);
  }
  return 0;
}
const somaMovs = (movs) => movs.reduce((s, m) => s + Number(m.valor), 0);
const saldo = () => somaMovs(S.movs);
const reservado = () => S.trocas.filter((x) => x.status === 'pedida').reduce((s, x) => s + x.custo, 0);
const fmtPts = (n) => `${n > 0 ? '+' : ''}${n}`;
const ESTRELA = '⭐';

/* ================= regras (as mesmas do banco, usadas no modo demonstração) ================= */
function regraTarefa(n, v, eu) {
  const resp = eu.papel === 'responsavel';
  const antes = v ? v.status : 'a_fazer';
  if (v && n.precisa_confirmacao !== v.precisa_confirmacao && !resp) n.precisa_confirmacao = v.precisa_confirmacao;
  if (!n.precisa_confirmacao && n.status === 'aguardando') n.status = 'feita';
  if (n.precisa_confirmacao && n.status === 'feita' && antes !== 'feita' && !resp) n.status = 'aguardando';
  if (['feita', 'aguardando'].includes(n.status) && !['feita', 'aguardando'].includes(antes)) { n.concluida_em = agora(); n.concluida_por = eu.id; }
  if (n.status === 'feita' && n.precisa_confirmacao && antes !== 'feita' && resp) n.aprovada_por = eu.id;
  if (['a_fazer', 'fazendo'].includes(n.status)) { n.concluida_em = null; n.concluida_por = null; n.aprovada_por = null; }
  return n;
}
function regraRegistro(n, v, t, eu) {
  const resp = eu.papel === 'responsavel';
  if (!t?.precisa_confirmacao) n.status = 'feita';
  else if (n.status === 'feita' && v?.status !== 'feita') {
    if (resp) n.aprovado_por = eu.id; else n.status = 'aguardando';
  }
  return n;
}

/* ================= acesso aos dados ================= */
async function criarApi() {
  if (DEMO) return criarApiLocal();
  const { createClient } = await import('https://esm.sh/@supabase/supabase-js@2');
  const sb = createClient(CONFIG.supabaseUrl, CONFIG.supabaseAnonKey);
  const ok = ({ data, error }) => { if (error) throw error; return data; };
  return {
    demo: false,
    async sessao() { return ok(await sb.auth.getSession()).session; },
    entrar() { return sb.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: location.origin + location.pathname } }); },
    async sair() { await sb.auth.signOut(); location.reload(); },
    async meuPerfil(sessao) { return ok(await sb.from('perfis').select('*').eq('id', sessao.user.id).maybeSingle()); },
    async carregar() {
      const desde = addDias(hoje(), -400);
      const [perfis, materias, tarefas, registros, comentarios, config, movs, recompensas, trocas] = await Promise.all([
        sb.from('perfis').select('*'),
        sb.from('materias').select('*').order('nome'),
        sb.from('tarefas').select('*').order('criado_em'),
        sb.from('registros_rotina').select('*').gte('dia', desde),
        sb.from('comentarios').select('*').order('criado_em'),
        sb.from('config').select('*').eq('id', 1).maybeSingle(),
        sb.from('pontos_mov').select('*').order('criado_em', { ascending: false }),
        sb.from('recompensas').select('*').order('custo'),
        sb.from('trocas').select('*').order('pedido_em', { ascending: false }),
      ]).then((rs) => rs.map(ok));
      return { perfis, materias, tarefas, registros, comentarios, config, movs, recompensas, trocas };
    },
    async inserir(tab, row) { return ok(await sb.from(tab).insert(row).select().single()); },
    async atualizar(tab, id, patch) { return ok(await sb.from(tab).update(patch).eq('id', id).select().single()); },
    async apagar(tab, id) { ok(await sb.from(tab).delete().eq('id', id)); },
    async codigoTelegram(codigo) { ok(await sb.from('telegram_codigos').upsert({ perfil_id: S.eu.id, codigo, criado_em: agora() })); },
    ouvir(cb) { sb.channel('painel').on('postgres_changes', { event: '*', schema: 'public' }, cb).subscribe(); },
    ouvirAuth(cb) { sb.auth.onAuthStateChange((ev, s) => cb(ev, s)); },
  };
}

function criarApiLocal() {
  const KEY = 'painel-demo-v1';
  let db = JSON.parse(localStorage.getItem(KEY) || 'null') || dadosDemo();
  // demonstrações salvas antes da fase 2
  db.config ||= { id: 1, pontos: structuredClone(PADRAO_PONTOS), telegram: {} };
  db.movs ||= []; db.recompensas ||= recompensasExemplo(); db.trocas ||= [];
  const salvar = () => localStorage.setItem(KEY, JSON.stringify(db));
  salvar();
  const lista = { perfis: 'perfis', materias: 'materias', tarefas: 'tarefas', registros_rotina: 'registros', comentarios: 'comentarios', pontos_mov: 'movs', recompensas: 'recompensas', trocas: 'trocas' };
  const eu = () => db.perfis.find((p) => p.id === db.eu);
  const resp = () => eu().papel === 'responsavel';
  const padrao = {
    tarefas: () => ({ status: 'a_fazer', ativa: true, precisa_confirmacao: false, criado_por: db.eu, criado_em: agora() }),
    registros_rotina: () => ({ status: 'feita', marcado_por: db.eu, marcado_em: agora() }),
    comentarios: () => ({ autor: db.eu, criado_em: agora() }),
    pontos_mov: () => ({ dia: hoje(), criado_por: db.eu, criado_em: agora(), ref: null }),
    recompensas: () => ({ ativa: true, criado_em: agora() }),
    trocas: () => ({ status: 'pedida', pedido_por: db.eu, pedido_em: agora() }),
  };
  // As mesmas regras dos gatilhos do banco (fase2-pontos.sql)
  const lancar = (m) => { if (m.ref && db.movs.some((x) => x.ref === m.ref)) return; db.movs.unshift({ id: uid(), dia: hoje(), criado_em: agora(), ...m }); };
  const tirar = (ref) => { db.movs = db.movs.filter((x) => x.ref !== ref); };
  const seq = (t, dia) => {
    let n = 0; let d = dia;
    for (let i = 0; i < 400 && d >= diaLocal(t.criado_em); i++, d = addDias(d, -1)) {
      if (t.ate && d > t.ate) continue;
      if (t.dias_semana?.length && !t.dias_semana.includes(dow(d))) continue;
      if (db.registros.some((r) => r.tarefa_id === t.id && r.dia === d && r.status === 'feita')) n++; else break;
    }
    return n;
  };
  const antes = (tab, n, v) => {
    if (tab === 'tarefas') {
      if (!resp()) n.pontos = v ? v.pontos ?? null : null;
      return regraTarefa(n, v, eu());
    }
    if (tab === 'registros_rotina') return regraRegistro(n, v, db.tarefas.find((t) => t.id === n.tarefa_id), eu());
    if (tab === 'pontos_mov' && !(resp() && n.origem === 'manual' && n.valor > 0)) throw new Error('Só o responsável dá bônus');
    if (tab === 'recompensas' && !resp()) throw new Error('Só o responsável muda as recompensas');
    if (tab === 'trocas') {
      if (!v) {
        const r = db.recompensas.find((x) => x.id === n.recompensa_id && x.ativa);
        if (!r) throw new Error('Recompensa não encontrada');
        Object.assign(n, { titulo: r.titulo, custo: r.custo, status: 'pedida', pedido_por: db.eu });
        const res = db.trocas.filter((x) => x.status === 'pedida').reduce((s, x) => s + x.custo, 0);
        if (somaMovs(db.movs) - res < n.custo) throw new Error('Pontos insuficientes para esta troca');
      } else if (n.status !== v.status) {
        if (!resp() && !(v.status === 'pedida' && n.status === 'cancelada')) throw new Error('Só o responsável aprova ou recusa trocas');
        if (n.status === 'aprovada' && somaMovs(db.movs) < n.custo) throw new Error('Saldo insuficiente para aprovar');
        n.decidido_por = db.eu; n.decidido_em = agora();
      }
    }
    return n;
  };
  const depois = (tab, n, v) => {
    const c = db.config;
    if (tab === 'tarefas') {
      if (n.status === 'feita' && v?.status !== 'feita') {
        const val = valorTarefa(n, c);
        if (val > 0) lancar({ valor: val, origem: 'tarefa', ref: `tarefa:${n.id}`, tarefa_id: n.id, descricao: n.titulo, criado_por: n.aprovada_por || n.concluida_por });
      } else if (v?.status === 'feita' && n.status !== 'feita') tirar(`tarefa:${n.id}`);
      if (!v || n.nota !== v.nota || n.conceito !== v.conceito || n.categoria !== v.categoria) {
        const b = bonusNota(n, c);
        tirar(`nota:${n.id}`);
        if (b > 0) lancar({ valor: b, origem: 'nota', ref: `nota:${n.id}`, tarefa_id: n.id, descricao: `Bônus de ${n.categoria === 'avaliacao' ? 'avaliação ' + n.conceito : 'nota ' + fmtNota(n.nota)} · ${n.titulo}` });
      }
    }
    if (tab === 'registros_rotina' && n.status === 'feita' && v?.status !== 'feita') {
      const t = db.tarefas.find((x) => x.id === n.tarefa_id);
      const val = valorTarefa(t, c);
      if (val > 0) lancar({ valor: val, origem: 'rotina', ref: `rotina:${n.id}`, tarefa_id: t.id, registro_id: n.id, descricao: t.titulo, dia: n.dia, criado_por: n.marcado_por });
      const cada = Number(cfgPontos(c).seq_dias); const bonus = Number(cfgPontos(c).seq_bonus);
      const k = seq(t, n.dia);
      if (cada > 0 && bonus > 0 && k > 0 && k % cada === 0) lancar({ valor: bonus, origem: 'sequencia', ref: `seq:${n.id}`, tarefa_id: t.id, registro_id: n.id, descricao: `${k} dias seguidos · ${t.titulo}`, dia: n.dia });
    }
    if (tab === 'trocas' && v) {
      if (n.status === 'aprovada' && v.status !== 'aprovada') lancar({ valor: -n.custo, origem: 'troca', ref: `troca:${n.id}`, troca_id: n.id, descricao: `Troca: ${n.titulo}` });
      else if (v.status === 'aprovada' && n.status !== 'aprovada') tirar(`troca:${n.id}`);
    }
  };
  return {
    demo: true,
    async sessao() { return { demo: true }; },
    entrar() {},
    async sair() { localStorage.removeItem(KEY); location.reload(); },
    async meuPerfil() { return eu(); },
    trocarPapel() { db.eu = db.perfis.find((p) => p.id !== db.eu).id; salvar(); },
    async carregar() {
      return structuredClone({
        perfis: db.perfis, materias: [...db.materias].sort((a, b) => a.nome.localeCompare(b.nome)), tarefas: db.tarefas, registros: db.registros, comentarios: db.comentarios,
        config: db.config, movs: db.movs, recompensas: [...db.recompensas].sort((a, b) => a.custo - b.custo), trocas: db.trocas,
      });
    },
    async inserir(tab, row) {
      if (tab === 'registros_rotina' && db.registros.some((r) => r.tarefa_id === row.tarefa_id && r.dia === row.dia)) throw new Error('Esse dia já foi marcado');
      const r = antes(tab, { id: uid(), ...(padrao[tab]?.() || {}), ...row }, null);
      if (tab === 'pontos_mov' || tab === 'trocas') db[lista[tab]].unshift(r); else db[lista[tab]].push(r);
      depois(tab, r, null); salvar(); return structuredClone(r);
    },
    async atualizar(tab, id, patch) {
      if (tab === 'config') {
        if (!resp()) throw new Error('Só o responsável muda os valores');
        Object.assign(db.config, patch); salvar(); return structuredClone(db.config);
      }
      const l = db[lista[tab]]; const i = l.findIndex((x) => x.id === id);
      if (i < 0) throw new Error('Não encontrado');
      const v = l[i];
      l[i] = antes(tab, { ...v, ...patch }, v); depois(tab, l[i], v); salvar(); return structuredClone(l[i]);
    },
    async apagar(tab, id) {
      if (tab === 'recompensas' && !resp()) throw new Error('Só o responsável muda as recompensas');
      if (tab === 'pontos_mov' && !(resp() && db.movs.find((m) => m.id === id)?.origem === 'manual')) throw new Error('Só bônus manuais podem ser apagados');
      db[lista[tab]] = db[lista[tab]].filter((x) => x.id !== id);
      if (tab === 'registros_rotina') db.movs = db.movs.filter((m) => m.registro_id !== id);
      if (tab === 'tarefas') db.movs.forEach((m) => { if (m.tarefa_id === id) m.tarefa_id = null; });
      if (tab === 'tarefas') {
        const filhas = db.tarefas.filter((t) => t.prova_id === id).map((t) => t.id);
        const ids = new Set([id, ...filhas]);
        db.tarefas = db.tarefas.filter((t) => !ids.has(t.id));
        db.registros = db.registros.filter((r) => !ids.has(r.tarefa_id));
        db.comentarios = db.comentarios.filter((c) => !ids.has(c.tarefa_id));
      }
      if (tab === 'materias') db.tarefas.forEach((t) => { if (t.materia_id === id) t.materia_id = null; });
      salvar();
    },
    async codigoTelegram() {},
    ouvir() {}, ouvirAuth() {},
  };
}

function dadosDemo() {
  const h = hoje(); const pai = uid(); const filho = uid();
  const m = (nome, cor) => ({ id: uid(), nome, cor });
  const mat = [m('Matemática', '#6366f1'), m('Português', '#ec4899'), m('Química', '#14b8a6'), m('História', '#f59e0b'), m('Inglês', '#0ea5e9')];
  const criado = addDias(h, -30) + 'T09:00:00.000Z';
  const t = (o) => ({ id: uid(), status: 'a_fazer', ativa: true, precisa_confirmacao: false, criado_por: pai, criado_em: criado, ...o });
  const quarto = t({ tipo: 'rotina', titulo: 'Arrumar o quarto', dias_semana: [0, 1, 2, 3, 4, 5, 6], precisa_confirmacao: true });
  const louca = t({ tipo: 'rotina', titulo: 'Lavar a louça do jantar', dias_semana: [1, 2, 3, 4, 5] });
  const ler = t({ tipo: 'rotina', titulo: 'Ler 20 minutos', dias_semana: [0, 1, 2, 3, 4, 5, 6], criado_por: filho });
  const prova = t({ tipo: 'escola', categoria: 'prova', titulo: 'Prova de funções', materia_id: mat[0].id, prazo: addDias(h, 4), descricao: 'Função afim e quadrática, capítulos 3 e 4.' });
  const sess = [3, 2, 1].map((n) => t({ tipo: 'escola', categoria: 'estudo', titulo: 'Estudar Matemática – Prova de funções', materia_id: mat[0].id, prazo: addDias(prova.prazo, -n), duracao_min: 45, prova_id: prova.id, criado_por: filho }));
  const tarefas = [
    quarto, louca, ler, prova, ...sess,
    t({ tipo: 'escola', categoria: 'trabalho', titulo: 'Trabalho sobre a Revolução Industrial', materia_id: mat[3].id, prazo: addDias(h, 9), status: 'fazendo' }),
    t({ tipo: 'escola', categoria: 'licao', titulo: 'Lista de exercícios 5', materia_id: mat[2].id, prazo: addDias(h, -1) }),
    t({ tipo: 'avulsa', titulo: 'Ir ao mercado (lista na geladeira)', prazo: h, precisa_confirmacao: true }),
    t({ tipo: 'avulsa', titulo: 'Renovar a carteirinha da biblioteca', prazo: addDias(h, 6), criado_por: filho }),
    t({ tipo: 'escola', categoria: 'prova', titulo: 'Prova de estequiometria', materia_id: mat[2].id, prazo: addDias(h, -6), nota: 15, status: 'feita' }),
    t({ tipo: 'escola', categoria: 'prova', titulo: 'Prova de interpretação', materia_id: mat[1].id, prazo: addDias(h, -12), nota: 12.5, status: 'feita' }),
    t({ tipo: 'escola', categoria: 'prova', titulo: 'Prova de equações', materia_id: mat[0].id, prazo: addDias(h, -20), nota: 11, status: 'feita' }),
    t({ tipo: 'escola', categoria: 'prova', titulo: 'Prova de sistemas lineares', materia_id: mat[0].id, prazo: addDias(h, -35), nota: 9.5, status: 'feita' }),
    t({ tipo: 'escola', categoria: 'prova', titulo: 'Prova de inglês – unit 4', materia_id: mat[4].id, prazo: addDias(h, -2) }),
  ];
  const registros = [];
  for (let i = 1; i <= 6; i++) registros.push({ id: uid(), tarefa_id: quarto.id, dia: addDias(h, -i), status: 'feita', marcado_por: filho, marcado_em: agora(), aprovado_por: pai });
  for (let i = 1; i <= 10; i++) { const d = addDias(h, -i); if (louca.dias_semana.includes(dow(d))) registros.push({ id: uid(), tarefa_id: louca.id, dia: d, status: 'feita', marcado_por: filho, marcado_em: agora() }); }
  for (let i = 1; i <= 3; i++) registros.push({ id: uid(), tarefa_id: ler.id, dia: addDias(h, -i), status: 'feita', marcado_por: filho, marcado_em: agora() });
  const comentarios = [{ id: uid(), tarefa_id: quarto.id, dia: addDias(h, -3), autor: pai, texto: 'Ficou ótimo, valeu!', criado_em: agora() }];
  return {
    eu: pai,
    perfis: [{ id: pai, nome: 'Pai', papel: 'responsavel', email: 'pai@exemplo' }, { id: filho, nome: 'Filho', papel: 'filho', email: 'filho@exemplo' }],
    materias: mat, tarefas, registros, comentarios,
    config: { id: 1, pontos: structuredClone(PADRAO_PONTOS), telegram: {} },
    movs: [
      { id: uid(), valor: 25, origem: 'nota', ref: 'demo:1', descricao: 'Bônus de nota 15 · Prova de estequiometria', dia: addDias(h, -6), criado_em: addDias(h, -6) + 'T18:00:00.000Z' },
      { id: uid(), valor: 20, origem: 'manual', ref: null, descricao: 'Ajudou na mudança da sala', dia: addDias(h, -3), criado_por: pai, criado_em: addDias(h, -3) + 'T18:00:00.000Z' },
      ...registros.map((r) => ({ id: uid(), valor: 5, origem: 'rotina', ref: `rotina:${r.id}`, tarefa_id: r.tarefa_id, registro_id: r.id, descricao: tarefas.find((x) => x.id === r.tarefa_id).titulo, dia: r.dia, criado_em: r.dia + 'T20:00:00.000Z' })),
    ].sort((a, b) => b.criado_em.localeCompare(a.criado_em)),
    recompensas: recompensasExemplo(),
    trocas: [],
  };
}

function recompensasExemplo() {
  const r = (titulo, custo, descricao = null) => ({ id: uid(), titulo, custo, descricao, ativa: true, criado_em: agora() });
  return [
    r('30 min extra de videojogo', 50),
    r('Escolher o jantar de sábado', 80),
    r('Saída com os amigos (com boleia)', 150),
    r('10 € para gastar', 300),
  ];
}

/* ================= cálculos ================= */
function agendada(r, dia) {
  if (!r.ativa) return false;
  if (r.ate && dia > r.ate) return false;
  if (dia < diaLocal(r.criado_em)) return false;
  return !r.dias_semana?.length || r.dias_semana.includes(dow(dia));
}
const registro = (tarefaId, dia) => S.registros.find((r) => r.tarefa_id === tarefaId && r.dia === dia);
function sequencia(r) {
  const feitos = new Set(S.registros.filter((x) => x.tarefa_id === r.id).map((x) => x.dia));
  const inicio = diaLocal(r.criado_em);
  let dia = feitos.has(hoje()) ? hoje() : addDias(hoje(), -1);
  let n = 0;
  for (let i = 0; i < 400 && dia >= inicio; i++, dia = addDias(dia, -1)) {
    if (!agendada(r, dia)) continue;
    if (feitos.has(dia)) n++; else break;
  }
  return n;
}
function situacao(t) {
  if (t.status === 'feita') return 'feita';
  if (t.status === 'aguardando') return 'aguardando';
  if (!t.prazo) return 'semdata';
  const d = diffDias(hoje(), t.prazo);
  if (d < 0) return 'atrasada';
  if (d === 0) return 'hoje';
  if (d === 1) return 'amanha';
  if (d <= 7) return 'semana';
  return 'depois';
}
const ehAvaliacao = (t) => t.tipo === 'escola' && ['prova', 'trabalho'].includes(t.categoria);
const porPrazo = (a, b) => (a.prazo || '9999').localeCompare(b.prazo || '9999');
const nComent = (id) => S.comentarios.filter((c) => c.tarefa_id === id).length;
const diasTexto = (d) => (!d?.length || d.length === 7 ? 'todos os dias' : d.length === 5 && [1, 2, 3, 4, 5].every((x) => d.includes(x)) ? 'dias úteis' : [...d].sort().map((x) => DIAS[x]).join(', '));

/* ================= pedaços de tela ================= */
const ICONES = {
  hoje: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  quadro: '<rect x="3" y="4" width="5" height="16" rx="1.5"/><rect x="10" y="4" width="5" height="11" rx="1.5"/><rect x="17" y="4" width="4" height="7" rx="1.5"/>',
  agenda: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
  notas: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  pontos: '<path d="M12 3.5l2.6 5.3 5.8.8-4.2 4.1 1 5.8L12 16.8l-5.2 2.7 1-5.8-4.2-4.1 5.8-.8z"/>',
  mais: '<circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/>',
};
const ABAS = [['hoje', 'Hoje'], ['quadro', 'Quadro'], ['agenda', 'Agenda'], ['notas', 'Notas'], ['pontos', 'Pontos'], ['mais', 'Mais']];
const chipPts = (v) => (v > 0 ? `<span class="pts" title="Pontos ao concluir">+${v}</span>` : '');
const icone = (k) => `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICONES[k]}</svg>`;

const chipMateria = (m) => (m ? `<span class="chip-mat" style="--c:${esc(m.cor)}">${esc(m.nome)}</span>` : '');
function badgePrazo(t) {
  if (!t.prazo) return '';
  const sit = situacao(t);
  const passouProva = t.categoria === 'prova' && sit === 'atrasada';
  const cor = ['feita', 'aguardando'].includes(sit) || passouProva ? 'gray' : SIT[sit][1];
  return `<span class="badge b-${cor}">${sit === 'atrasada' && !passouProva ? 'atrasada · ' : ''}${relativo(t.prazo)}</span>`;
}

function cartao(t, { check = false } = {}) {
  const sit = situacao(t);
  const rotulo = t.tipo === 'escola' ? CATEG[t.categoria] || 'Escola' : 'Avulsa';
  const nc = nComent(t.id);
  const podeMarcar = check && !['feita', 'aguardando'].includes(t.status) && !(t.categoria === 'prova');
  return `<article class="card tipo-${t.tipo} sit-${t.categoria === 'prova' && sit === 'atrasada' ? 'passou' : sit}" data-acao="abrir" data-id="${t.id}" draggable="true">
    ${podeMarcar ? `<button class="check" data-acao="concluir" data-id="${t.id}" aria-label="Marcar como feita"></button>` : ''}
    <div class="card-corpo">
      <div class="card-top"><span class="tag t-${t.categoria || t.tipo}">${rotulo}</span>${chipMateria(materia(t.materia_id))}${t.precisa_confirmacao ? '<span class="tag t-conf" title="Precisa de confirmação">confirmação</span>' : ''}</div>
      <div class="card-tit">${esc(t.titulo)}</div>
      <div class="card-rod">${badgePrazo(t)}${t.status !== 'feita' ? chipPts(valorTarefa(t)) : ''}${t.duracao_min ? `<span class="mini">${t.duracao_min} min</span>` : ''}${t.nota != null ? `<span class="mini nota">nota ${fmtNota(t.nota)}</span>` : ''}${t.status === 'aguardando' ? '<span class="badge b-purple">aguardando confirmação</span>' : ''}${nc ? `<span class="mini">💬 ${nc}</span>` : ''}</div>
    </div>
  </article>`;
}

function itemRotina(r, dia = hoje()) {
  const reg = registro(r.id, dia);
  const est = reg?.status || '';
  const seq = sequencia(r);
  return `<li class="rot ${est}">
    <button class="check ${est}" data-acao="rotina" data-id="${r.id}" data-dia="${dia}" aria-label="Marcar ${esc(r.titulo)}"></button>
    <span class="rot-tit" data-acao="abrir" data-id="${r.id}">${esc(r.titulo)}${r.precisa_confirmacao ? ' <span class="tag t-conf">confirmação</span>' : ''}${est === 'aguardando' ? ' <span class="badge b-purple">aguardando</span>' : ''}</span>
    ${est ? '' : chipPts(valorTarefa(r))}
    ${seq ? `<span class="seq" title="Dias seguidos">🔥 ${seq}</span>` : ''}
  </li>`;
}

function secao(titulo, corpo, extra = '') {
  return corpo ? `<section class="sec"><h2>${titulo}${extra}</h2>${corpo}</section>` : '';
}

/* ================= telas ================= */
function telaHoje() {
  const h = hoje();
  const d = new Date();
  const saud = d.getHours() < 12 ? 'Bom dia' : d.getHours() < 18 ? 'Boa tarde' : 'Boa noite';
  const rotinas = S.tarefas.filter((t) => t.tipo === 'rotina' && agendada(t, h));
  const abertas = S.tarefas.filter((t) => t.tipo !== 'rotina' && ['a_fazer', 'fazendo'].includes(t.status)).sort(porPrazo);
  const estudo = abertas.filter((t) => t.categoria === 'estudo' && t.prazo && t.prazo <= h);
  const outras = abertas.filter((t) => t.categoria !== 'estudo');
  const atrasadas = outras.filter((t) => t.prazo && t.prazo < h && t.categoria !== 'prova');
  const paraHoje = outras.filter((t) => t.prazo === h);
  const amanha = outras.filter((t) => t.prazo === addDias(h, 1));
  const proximas = S.tarefas.filter((t) => ehAvaliacao(t) && t.status !== 'feita' && t.prazo > addDias(h, 1) && t.prazo <= addDias(h, 14)).sort(porPrazo);
  const semNota = S.tarefas.filter((t) => t.tipo === 'escola' && t.categoria === 'prova' && t.prazo && t.prazo < h && t.nota == null).sort(porPrazo);
  const feitasRot = rotinas.filter((r) => registro(r.id, h)).length;

  const lista = (ts) => (ts.length ? `<div class="cards">${ts.map((t) => cartao(t, { check: true })).join('')}</div>` : '');
  const rotHTML = rotinas.length
    ? `<ul class="rotinas">${rotinas.map((r) => itemRotina(r)).join('')}</ul>${feitasRot === rotinas.length ? '<p class="parabens">Todas as rotinas de hoje feitas. 👏</p>' : ''}`
    : '<p class="vazio">Nenhuma rotina para hoje.</p>';

  const nada = !atrasadas.length && !paraHoje.length && !estudo.length;
  return `
    <div class="ola"><h1>${saud}, ${esc(S.eu.nome)}</h1><p>${DIAS_LONGOS[dow(h)]}, ${Number(h.slice(8))} de ${MESES[Number(h.slice(5, 7)) - 1]}</p></div>
    <div class="legenda-tipos"><span style="--k:var(--k-rotina)">Rotina</span><span style="--k:var(--k-escola)">Escola</span><span style="--k:var(--k-avulsa)">Avulsa</span></div>
    ${blocoAguardando()}
    ${secao('Rotinas de hoje', rotHTML, rotinas.length ? `<span class="cont">${feitasRot}/${rotinas.length}</span>` : '')}
    ${secao('Estudo de hoje', lista(estudo))}
    ${secao('Atrasadas', lista(atrasadas))}
    ${secao('Para hoje', lista(paraHoje))}
    ${nada ? '<p class="vazio">Nada pendente para hoje além das rotinas.</p>' : ''}
    ${secao('Amanhã', lista(amanha))}
    ${secao('Provas e trabalhos nas próximas 2 semanas', lista(proximas))}
    ${secao('Registrar nota', semNota.length ? `<div class="cards">${semNota.map((t) => cartao(t)).join('')}</div>` : '')}
  `;
}

function blocoAguardando() {
  const ts = S.tarefas.filter((t) => t.status === 'aguardando');
  const rs = S.registros.filter((r) => r.status === 'aguardando').sort((a, b) => a.dia.localeCompare(b.dia));
  const trs = S.trocas.filter((x) => x.status === 'pedida');
  if (!ts.length && !rs.length && !trs.length) return '';
  const resp = ehResp();
  const trocasHTML = trs.map((x) => `<li><div><b data-acao="aba" data-aba="pontos">${ESTRELA} ${esc(x.titulo)}</b><small>troca de ${x.custo} pontos · pedida por ${esc(nome(x.pedido_por))} ${relativo(diaLocal(x.pedido_em))}</small></div>${resp ? `<div class="acoes"><button class="ok" data-acao="troca" data-status="aprovada" data-id="${x.id}">Aprovar</button><button data-acao="troca" data-status="recusada" data-id="${x.id}">Recusar</button></div>` : ''}</li>`).join('');
  const botoes = (tipo, id) => (resp ? `<div class="acoes"><button class="ok" data-acao="aprovar" data-tipo="${tipo}" data-id="${id}">Aprovar</button><button data-acao="devolver" data-tipo="${tipo}" data-id="${id}">Devolver</button></div>` : '');
  const itens = [
    ...rs.map((r) => { const t = tarefa(r.tarefa_id); return t ? `<li><div><b data-acao="abrir" data-id="${t.id}">${esc(t.titulo)}</b><small>${relativo(r.dia)} · marcada por ${esc(nome(r.marcado_por))}</small></div>${botoes('registro', r.id)}</li>` : ''; }),
    ...ts.map((t) => `<li><div><b data-acao="abrir" data-id="${t.id}">${esc(t.titulo)}</b><small>marcada por ${esc(nome(t.concluida_por))}${t.concluida_em ? ' · ' + relativo(diaLocal(t.concluida_em)) : ''}</small></div>${botoes('tarefa', t.id)}</li>`),
    trocasHTML,
  ].join('');
  return `<section class="sec aguardando"><h2>${resp ? 'Aguardando você' : 'Aguardando confirmação'}</h2><ul class="lista-ag">${itens}</ul></section>`;
}

function telaQuadro() {
  const filtros = [['tudo', 'Tudo'], ['escola', 'Escola'], ['estudo', 'Estudo'], ['avulsa', 'Avulsas']];
  let ts = S.tarefas.filter((t) => t.tipo !== 'rotina');
  if (S.filtro === 'escola') ts = ts.filter((t) => t.tipo === 'escola' && t.categoria !== 'estudo');
  if (S.filtro === 'estudo') ts = ts.filter((t) => t.categoria === 'estudo');
  if (S.filtro === 'avulsa') ts = ts.filter((t) => t.tipo === 'avulsa');
  const limite = addDias(hoje(), -14);
  const cols = Object.entries(STATUS).map(([st, rot]) => {
    let lista = ts.filter((t) => t.status === st).sort(porPrazo);
    let rodape = '';
    if (st === 'feita') {
      lista = lista.filter((t) => (diaLocal(t.concluida_em) || t.prazo || '') >= limite).reverse();
      if (!S.verFeitas) { rodape = `<button class="link" data-acao="ver-feitas">Mostrar ${lista.length} feitas (14 dias)</button>`; lista = []; }
      else rodape = '<button class="link" data-acao="ver-feitas">Esconder feitas</button>';
    }
    return `<div class="col" data-status="${st}"><h3>${rot} <span class="cont">${st === 'feita' && !S.verFeitas ? '' : lista.length}</span></h3><div class="col-cards">${lista.map((t) => cartao(t)).join('') || (st === 'feita' ? '' : '<p class="vazio">—</p>')}</div>${rodape}</div>`;
  }).join('');
  return `<div class="filtros">${filtros.map(([k, r]) => `<button class="${S.filtro === k ? 'ativo' : ''}" data-acao="filtro" data-valor="${k}">${r}</button>`).join('')}</div>
    <div class="legenda-tipos"><span style="--k:var(--k-escola)">Escola</span><span style="--k:var(--k-avulsa)">Avulsa</span></div>
    <div class="quadro">${cols}</div>
    <p class="dica">Arraste um cartão para mudar o status (no computador), ou toque nele para editar.</p>`;
}

function telaAgenda() {
  const [y, m] = S.mes.split('-').map(Number);
  const primeiro = `${S.mes}-01`;
  const ini = addDias(primeiro, -dow(primeiro));
  const ultimo = iso(new Date(y, m, 0));
  const semanas = Math.ceil((diffDias(ini, ultimo) + 1) / 7);
  const comData = S.tarefas.filter((t) => t.tipo !== 'rotina' && t.prazo);
  // No calendário entram só as rotinas que não são de todo dia (ex.: apoio da sexta), para não lotar as células.
  const rotinasAgenda = S.tarefas.filter((t) => t.tipo === 'rotina' && t.dias_semana?.length && t.dias_semana.length < 5);
  const h = hoje();
  let celulas = '';
  for (let i = 0; i < semanas * 7; i++) {
    const d = addDias(ini, i);
    const its = [
      ...comData.filter((t) => t.prazo === d).sort((a, b) => (ehAvaliacao(b) ? 1 : 0) - (ehAvaliacao(a) ? 1 : 0)),
      ...rotinasAgenda.filter((r) => agendada(r, d)),
    ];
    const cls = [d.slice(0, 7) !== S.mes && 'fora', d === h && 'hoje', d === S.diaSel && 'sel'].filter(Boolean).join(' ');
    celulas += `<button class="dia ${cls}" data-acao="dia" data-dia="${d}"><span class="num">${Number(d.slice(8))}</span>${its.slice(0, 3).map((t) => `<span class="ev t-${t.categoria || t.tipo}${t.status === 'feita' || (t.tipo === 'rotina' && registro(t.id, d)) ? ' ok' : ''}">${esc(t.titulo)}</span>`).join('')}${its.length > 3 ? `<span class="mais-ev">+${its.length - 3}</span>` : ''}</button>`;
  }
  const doDia = comData.filter((t) => t.prazo === S.diaSel).sort((a, b) => (ehAvaliacao(b) ? 1 : 0) - (ehAvaliacao(a) ? 1 : 0));
  const rotDia = S.tarefas.filter((t) => t.tipo === 'rotina' && agendada(t, S.diaSel));
  return `<div class="agenda-cab"><button data-acao="mes" data-delta="-1" aria-label="Mês anterior">‹</button><h1>${MESES[m - 1]} ${y}</h1><button data-acao="mes" data-delta="1" aria-label="Próximo mês">›</button><button class="link" data-acao="mes" data-delta="0">hoje</button></div>
    <div class="cal"><div class="cal-sem">${DIAS.map((d) => `<span>${d}</span>`).join('')}</div><div class="cal-grade">${celulas}</div></div>
    <div class="legenda"><span class="ev t-prova">Prova</span><span class="ev t-trabalho">Trabalho</span><span class="ev t-licao">Lição</span><span class="ev t-estudo">Estudo</span><span class="ev t-avulsa">Avulsa</span><span class="ev t-rotina">Rotina</span></div>
    <section class="sec"><h2>${DIAS_LONGOS[dow(S.diaSel)]}, ${fmtData(S.diaSel).slice(4)} <button class="link" data-acao="nova" data-tipo="escola" data-prazo="${S.diaSel}">+ prova ou tarefa da escola</button></h2>
      ${doDia.length ? `<div class="cards">${doDia.map((t) => cartao(t)).join('')}</div>` : '<p class="vazio">Nada marcado neste dia.</p>'}
      ${rotDia.length ? `<h3 class="sub">Rotinas</h3><ul class="rotinas">${rotDia.map((r) => (S.diaSel <= h ? itemRotina(r, S.diaSel) : `<li class="rot"><span class="check futuro" aria-hidden="true"></span><span class="rot-tit" data-acao="abrir" data-id="${r.id}">${esc(r.titulo)}</span></li>`)).join('')}</ul>` : ''}
    </section>`;
}

function grafico(pontos) {
  if (pontos.length < 2) return '';
  const W = 300, H = 90, P = 8;
  const x = (i) => P + (i * (W - 2 * P)) / (pontos.length - 1);
  const y = (v) => H - P - (v / 20) * (H - 2 * P);
  const linha = pontos.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.nota).toFixed(1)}`).join(' ');
  return `<svg class="graf" viewBox="0 0 ${W} ${H}" role="img" aria-label="Evolução das notas">
    <line x1="${P}" x2="${W - P}" y1="${y(10)}" y2="${y(10)}" class="ref"/>
    <path d="${linha}" class="lin"/>
    ${pontos.map((p, i) => `<circle cx="${x(i)}" cy="${y(p.nota)}" r="3.5"><title>${esc(p.titulo)}: ${fmtNota(p.nota)}</title></circle>`).join('')}
  </svg>`;
}

function telaNotas() {
  const aval = S.tarefas.filter((t) => ehAvaliacao(t) && t.nota != null).sort(porPrazo);
  const conc = S.tarefas.filter((t) => t.categoria === 'avaliacao' && t.conceito).sort(porPrazo);
  const grupos = [...S.materias, { id: null, nome: 'Sem matéria', cor: '#94a3b8' }]
    .map((m) => ({ m, ps: aval.filter((t) => (t.materia_id || null) === m.id), cs: conc.filter((t) => (t.materia_id || null) === m.id) }))
    .filter((g) => g.ps.length || g.cs.length);
  const geral = aval.length ? aval.reduce((s, t) => s + Number(t.nota), 0) / aval.length : null;
  const cards = grupos.map(({ m, ps, cs }) => {
    const media = ps.length ? ps.reduce((s, t) => s + Number(t.nota), 0) / ps.length : null;
    const ult = ps[ps.length - 1], ant = ps[ps.length - 2];
    const ultC = cs[cs.length - 1];
    const tend = ant ? (ult.nota > ant.nota ? '<span class="sobe">▲</span>' : ult.nota < ant.nota ? '<span class="desce">▼</span>' : '') : '';
    const topo = media != null
      ? `<div class="media"><b>${fmtNota(media)}</b><small>média</small></div>`
      : `<div class="media"><b class="conc c-${ultC.conceito}">${esc(ultC.conceito)}</b><small>${CONCEITOS[ultC.conceito] || ''}</small></div>`;
    const linhas = [...ps, ...cs].sort(porPrazo).reverse().map((t) => t.categoria === 'avaliacao'
      ? `<li data-acao="abrir" data-id="${t.id}"><span>${fmtData(t.prazo)}</span><span class="nt">${esc(t.titulo)}</span><b class="conc c-${t.conceito}" title="${CONCEITOS[t.conceito] || ''}">${esc(t.conceito)}</b></li>`
      : `<li data-acao="abrir" data-id="${t.id}"><span>${fmtData(t.prazo)}</span><span class="nt">${esc(t.titulo)}</span><b class="${t.nota < 10 ? 'baixa' : ''}">${fmtNota(t.nota)}</b></li>`).join('');
    return `<article class="nota-card" style="--c:${esc(m.cor)}">
      <header><h3>${esc(m.nome)}</h3>${topo}</header>
      ${grafico(ps)}
      <ul>${linhas}</ul>
      <footer>${ult ? `Última nota: <b>${fmtNota(ult.nota)}</b> ${tend}` : ''}${ult && ultC ? ' · ' : ''}${ultC ? `Avaliação: <b>${CONCEITOS[ultC.conceito] || ultC.conceito}</b>` : ''}</footer>
    </article>`;
  }).join('');
  return `<div class="ola"><h1>Notas</h1><p>${aval.length ? `${aval.length} testes com nota · média geral <b>${fmtNota(geral)}</b> (0 a 20)` : conc.length ? 'Ainda sem notas de testes (0 a 20). Abaixo, as avaliações por conceito.' : 'Ainda não há notas registradas. Depois de cada prova, abra ela e preencha a nota.'}${conc.length ? '<br><small>Conceitos: F Fraco · I Insuficiente · S Suficiente · B Bom · MB Muito Bom</small>' : ''}</p></div>
    <div class="notas-grade">${cards}</div>`;
}

function telaPontos() {
  const resp = ehResp();
  const s = saldo(); const res = reservado(); const livre = s - res;
  const semana = somaMovs(S.movs.filter((m) => m.valor > 0 && m.dia >= addDias(hoje(), -6)));
  const pedidas = S.trocas.filter((x) => x.status === 'pedida');
  const antigas = S.trocas.filter((x) => x.status !== 'pedida').slice(0, 10);
  const recs = S.recompensas.filter((r) => resp || r.ativa);

  const pedidoHTML = (x) => `<li><div><b>${esc(x.titulo)}</b><small>${x.custo} pontos · ${esc(nome(x.pedido_por))} · ${relativo(diaLocal(x.pedido_em))}</small></div>
    ${resp ? `<div class="acoes"><button class="ok" data-acao="troca" data-status="aprovada" data-id="${x.id}">Aprovar</button><button data-acao="troca" data-status="recusada" data-id="${x.id}">Recusar</button></div>`
      : x.pedido_por === S.eu.id ? `<div class="acoes"><button data-acao="troca" data-status="cancelada" data-id="${x.id}">Cancelar</button></div>` : ''}</li>`;

  const recHTML = (r) => {
    const falta = r.custo - livre;
    const botao = resp
      ? `<button class="link" data-acao="editar-recompensa" data-id="${r.id}">editar</button>`
      : falta > 0 ? `<small class="falta">faltam ${falta}</small>` : `<button class="prim" data-acao="pedir-troca" data-id="${r.id}">Trocar</button>`;
    return `<li class="rec ${r.ativa ? '' : 'inativa'} ${!resp && falta <= 0 ? 'pode' : ''}">
      <div class="rec-custo">${r.custo}<small>pontos</small></div>
      <div class="rec-txt"><b>${esc(r.titulo)}</b>${r.descricao ? `<small>${esc(r.descricao)}</small>` : ''}${r.ativa ? '' : '<small>escondida</small>'}</div>
      ${botao}</li>`;
  };

  const movHTML = (m) => {
    const t = m.tarefa_id ? tarefa(m.tarefa_id) : null;
    return `<li ${t ? `data-acao="abrir" data-id="${t.id}"` : ''}><span class="mov-dia">${fmtData(m.dia)}</span>
      <span class="mov-txt">${esc(m.descricao || ORIGEM[m.origem])}<small>${ORIGEM[m.origem] || m.origem}${m.origem === 'manual' && m.criado_por ? ` · ${esc(nome(m.criado_por))}` : ''}</small></span>
      <b class="${m.valor < 0 ? 'neg' : 'posi'}">${fmtPts(m.valor)}</b>
      ${resp && m.origem === 'manual' ? `<button class="link perigo" data-acao="apagar-bonus" data-id="${m.id}">apagar</button>` : ''}</li>`;
  };

  const c = cfgPontos();
  const campo = (k, rot) => `<label>${rot}<input type="number" name="${k}" min="0" step="1" value="${c[k] ?? 0}"></label>`;
  const valores = resp ? `<details class="sec valores"><summary>Valores dos pontos</summary>
    <form id="f-valores" class="form">
      <p class="dica">Quanto vale cada coisa quando é concluída (ou aprovada, se precisar de confirmação). Uma tarefa também pode ter um valor próprio, no campo “Pontos” dela.</p>
      <div class="grade-campos">${campo('rotina', 'Rotina (por dia)')}${campo('avulsa', 'Avulsa')}${campo('estudo', 'Sessão de estudo')}${campo('licao', 'Lição')}${campo('trabalho', 'Trabalho')}${campo('prova', 'Prova (fazer)')}</div>
      <h3 class="sub">Sequência de rotina</h3>
      <div class="grade-campos"><label>A cada (dias seguidos)<input type="number" name="seq_dias" min="0" value="${c.seq_dias}"></label><label>Bônus<input type="number" name="seq_bonus" min="0" value="${c.seq_bonus}"></label></div>
      <h3 class="sub">Bônus de nota (0 a 20) — vale a maior faixa atingida</h3>
      <div class="grade-campos">${[0, 1, 2].map((i) => `<label>Nota a partir de<input type="number" name="nota_min_${i}" min="0" max="20" step="0.5" value="${c.nota?.[i]?.[0] ?? ''}"></label><label>Bônus<input type="number" name="nota_val_${i}" min="0" value="${c.nota?.[i]?.[1] ?? ''}"></label>`).join('')}</div>
      <h3 class="sub">Bônus de avaliação por conceito</h3>
      <div class="grade-campos">${Object.keys(CONCEITOS).map((k) => `<label>${k} · ${CONCEITOS[k]}<input type="number" name="conc_${k}" min="0" value="${c.conceito?.[k] ?? 0}"></label>`).join('')}</div>
      <footer class="modal-rod"><span class="flex"></span><button class="prim">Salvar valores</button></footer>
    </form></details>` : '';

  return `<div class="ola"><h1>Pontos</h1><p>${resp ? 'Os pontos entram sozinhos quando as tarefas são concluídas ou aprovadas. Nunca se perde pontos; eles só saem numa troca aprovada.' : 'Conclua tarefas, rotinas e boas notas para ganhar pontos e trocar por recompensas.'}</p></div>
    <div class="saldo-box">
      <div><b>${s}</b><small>pontos</small></div>
      <div><b class="posi">+${semana}</b><small>nos últimos 7 dias</small></div>
      ${res ? `<div><b>${res}</b><small>reservados em pedidos</small></div>` : ''}
    </div>
    ${pedidas.length ? secao('Pedidos de troca', `<ul class="lista-ag">${pedidas.map(pedidoHTML).join('')}</ul>`) : ''}
    ${secao('Recompensas', `${recs.length ? `<ul class="recs">${recs.map(recHTML).join('')}</ul>` : '<p class="vazio">Nenhuma recompensa no catálogo ainda.</p>'}`, resp ? ' <button class="link" data-acao="editar-recompensa">+ nova recompensa</button>' : '')}
    ${resp ? secao('Dar um bônus', `<form id="f-bonus" class="linha-form"><input name="valor" type="number" min="1" step="1" placeholder="Pontos" required class="curto"><input name="descricao" placeholder="Motivo (ex.: ajudou na mudança)" required><button>Dar</button></form>`) : ''}
    ${secao('Extrato', S.movs.length ? `<ul class="extrato">${S.movs.slice(0, 80).map(movHTML).join('')}</ul>` : '<p class="vazio">Ainda não há pontos. Conclua uma tarefa para começar.</p>')}
    ${antigas.length ? secao('Trocas anteriores', `<ul class="lista-cfg">${antigas.map((x) => `<li><span>${esc(x.titulo)}</span><small>${x.custo} pontos · ${relativo(diaLocal(x.pedido_em))}</small><span class="badge b-${x.status === 'aprovada' ? 'green' : 'gray'}">${TROCA[x.status]}</span></li>`).join('')}</ul>`) : ''}
    ${valores}`;
}

function abrirRecompensa(id) {
  const r = id ? S.recompensas.find((x) => x.id === id) : { ativa: true };
  $('#modal-corpo').innerHTML = `<form id="f-recompensa" class="form" data-id="${id || ''}">
    <header class="modal-cab"><h2>${id ? 'Editar recompensa' : 'Nova recompensa'}</h2><button type="button" class="x" data-acao="fechar" aria-label="Fechar">×</button></header>
    <label>O que é<input name="titulo" required value="${esc(r.titulo || '')}" placeholder="Ex.: 30 min extra de videojogo"></label>
    <div class="linha"><label>Custo em pontos<input type="number" name="custo" min="1" step="1" required value="${r.custo || ''}"></label></div>
    <label>Detalhes<textarea name="descricao" rows="2" placeholder="Regras, quando pode usar…">${esc(r.descricao || '')}</textarea></label>
    <label class="chk"><input type="checkbox" name="ativa" ${r.ativa ? 'checked' : ''}> Aparece no catálogo</label>
    <footer class="modal-rod">${id ? `<button type="button" class="perigo" data-acao="apagar-recompensa" data-id="${id}">Apagar</button>` : ''}<span class="flex"></span><button type="button" data-acao="fechar">Cancelar</button><button class="prim">Salvar</button></footer>
  </form>`;
  $('#modal').showModal();
}

function telaMais() {
  const rotinas = S.tarefas.filter((t) => t.tipo === 'rotina').sort((a, b) => Number(b.ativa) - Number(a.ativa) || a.titulo.localeCompare(b.titulo));
  return `
    <section class="sec"><h2>Conta</h2>
      <div class="conta"><div><b>${esc(S.eu.nome)}</b><small>${S.eu.papel === 'responsavel' ? 'Responsável' : 'Filho'}${api.demo ? ' · modo demonstração' : ` · ${esc(S.eu.email)}`}</small></div>
      ${api.demo ? `<button data-acao="trocar-papel">Ver como ${esc(S.perfis.find((p) => p.id !== S.eu.id)?.nome)}</button>` : ''}
      <button data-acao="sair">${api.demo ? 'Apagar dados de exemplo' : 'Sair'}</button></div>
      ${instalar ? '<button class="prim largo" data-acao="instalar">Instalar o app neste aparelho</button>' : '<p class="dica">Para instalar no celular: no Chrome (Android), menu ⋮ → <i>Adicionar à tela inicial</i>. No iPhone, Safari → Compartilhar → <i>Adicionar à Tela de Início</i>.</p>'}
    </section>
    <section class="sec"><h2>Telegram</h2>
      <div class="conta"><div><b>${S.eu.telegram_id ? '✅ Seu Telegram está ligado' : 'Seu Telegram ainda não está ligado'}</b>
        <small>${S.perfis.map((p) => `${esc(p.nome)}: ${p.telegram_id ? 'ligado' : 'não ligado'}`).join(' · ')}${S.config?.telegram?.chat_id ? ' · grupo configurado' : ' · grupo ainda não configurado'}</small></div>
        <button data-acao="codigo-telegram">${S.eu.telegram_id ? 'Ligar de novo' : 'Gerar código'}</button></div>
      ${S.codigoTg ? `<p class="codigo-tg">No grupo da família, mande:<br><code>/vincular ${S.codigoTg}</code><br><small>Vale por 1 hora.${ehResp() ? ' O seu código também define qual grupo recebe os avisos.' : ''}</small></p>` : ''}
    </section>
    <section class="sec"><h2>Rotinas <button class="link" data-acao="nova" data-tipo="rotina">+ nova rotina</button></h2>
      ${rotinas.length ? `<ul class="lista-cfg">${rotinas.map((r) => `<li data-acao="abrir" data-id="${r.id}" class="${r.ativa ? '' : 'inativa'}"><span>${esc(r.titulo)}</span><small>${diasTexto(r.dias_semana)}${r.precisa_confirmacao ? ' · com confirmação' : ''}${r.ativa ? '' : ' · pausada'}</small>${sequencia(r) ? `<span class="seq">🔥 ${sequencia(r)}</span>` : ''}</li>`).join('')}</ul>` : '<p class="vazio">Nenhuma rotina ainda.</p>'}
    </section>
    <section class="sec"><h2>Matérias</h2>
      <ul class="lista-cfg">${S.materias.map((m) => `<li><span class="bolinha" style="--c:${esc(m.cor)}"></span><span>${esc(m.nome)}</span><button class="link perigo" data-acao="apagar-materia" data-id="${m.id}">remover</button></li>`).join('')}</ul>
      <form id="f-materia" class="linha-form"><input name="nome" placeholder="Nova matéria" required><input type="color" name="cor" value="#6366f1" aria-label="Cor"><button>Adicionar</button></form>
    </section>
    ${api.demo ? '<p class="dica">Modo demonstração: os dados ficam só neste navegador. Preencha o <code>config.js</code> com o projeto do Supabase para usar de verdade.</p>' : ''}`;
}

/* ================= formulário de tarefa ================= */
function opcoes(mapa, sel) { return Object.entries(mapa).map(([k, v]) => `<option value="${k}" ${k === sel ? 'selected' : ''}>${v}</option>`).join(''); }

function sugerirSessoes(prazo, n) {
  if (!prazo || n < 1) return [];
  const h = hoje();
  const dias = [];
  for (let i = n; i >= 1; i--) { const d = addDias(prazo, -i); if (d >= h) dias.push(d); }
  return dias;
}

function abrirTarefa(id, tipoNovo, extra = {}) {
  const novo = !id;
  const t = novo
    ? { tipo: tipoNovo, status: 'a_fazer', precisa_confirmacao: false, ativa: true, dias_semana: [0, 1, 2, 3, 4, 5, 6], categoria: tipoNovo === 'escola' ? 'prova' : null, ...extra }
    : tarefa(id);
  if (!t) return;
  const tipo = t.tipo;
  const confBloq = !novo && !ehResp();
  const titulos = { rotina: 'Nova rotina', escola: 'Nova tarefa da escola', avulsa: 'Nova tarefa avulsa' };
  const prova = t.prova_id ? tarefa(t.prova_id) : null;
  const sessoes = !novo && ehAvaliacao(t) ? S.tarefas.filter((x) => x.prova_id === t.id).sort(porPrazo) : [];

  $('#modal-corpo').innerHTML = `
  <form id="f-tarefa" class="form" data-cat="${t.categoria || ''}" data-id="${novo ? '' : t.id}" data-tipo="${tipo}">
    <header class="modal-cab"><span class="tag t-${t.categoria || tipo}">${TIPO[tipo]}</span><h2>${novo ? titulos[tipo] : 'Editar'}</h2><button type="button" class="x" data-acao="fechar" aria-label="Fechar">×</button></header>
    <label>Título<input name="titulo" required value="${esc(t.titulo || '')}" placeholder="${tipo === 'rotina' ? 'Ex.: Arrumar o quarto' : tipo === 'escola' ? 'Ex.: Prova de funções' : 'Ex.: Ir ao mercado'}"></label>
    ${tipo === 'escola' ? `<div class="linha">
      <label>Tipo<select name="categoria">${opcoes(CATEG, t.categoria)}</select></label>
      <label>Matéria<select name="materia_id"><option value="">—</option>${S.materias.map((m) => `<option value="${m.id}" ${m.id === t.materia_id ? 'selected' : ''}>${esc(m.nome)}</option>`).join('')}</select></label>
    </div>` : ''}
    ${tipo !== 'rotina' ? `<div class="linha">
      <label>${tipo === 'escola' ? 'Data' : 'Prazo'}<input type="date" name="prazo" value="${t.prazo || ''}"></label>
      ${novo ? '' : `<label>Status<select name="status">${opcoes(STATUS, t.status)}</select></label>`}
    </div>` : ''}
    ${tipo === 'escola' ? `<div class="linha">
      <label class="so-estudo">Duração (min)<input type="number" name="duracao_min" min="5" step="5" value="${t.duracao_min || ''}"></label>
      <label class="so-nota">Nota (0 a 20)<input name="nota" inputmode="decimal" value="${t.nota ?? ''}" placeholder="—"></label>
      <label class="so-conceito">Conceito<select name="conceito"><option value="">—</option>${opcoes(CONCEITOS, t.conceito)}</select></label>
    </div>` : ''}
    ${tipo === 'rotina' ? `<fieldset class="dias"><legend>Dias da semana</legend>${DIAS.map((d, i) => `<label class="dia-chk"><input type="checkbox" name="dias" value="${i}" ${(t.dias_semana || []).includes(i) ? 'checked' : ''}><span>${d}</span></label>`).join('')}</fieldset>
      <div class="linha"><label>Começa em<input type="date" name="inicio" value="${diaLocal(t.criado_em) || hoje()}"></label><label>Termina em (opcional)<input type="date" name="ate" value="${t.ate || ''}"></label></div>
      ${novo ? '' : `<label class="chk"><input type="checkbox" name="ativa" ${t.ativa ? 'checked' : ''}> Rotina ativa (desmarque para pausar, ex.: férias)</label>`}` : ''}
    ${ehResp()
      ? `<label class="campo-pts">Pontos ${ESTRELA}<input type="number" name="pontos" min="0" step="1" value="${t.pontos ?? ''}" placeholder="padrão: ${valorTarefa({ ...t, pontos: null })}"></label>`
      : `<p class="dica">Vale <b>${valorTarefa(t)} pontos</b>${tipo === 'rotina' ? ' por dia' : ''}${t.categoria === 'prova' ? ' + bônus pela nota' : ''}. Só o responsável muda o valor.</p>`}
    <label>Detalhes<textarea name="descricao" rows="3" placeholder="Conteúdo, observações, lista…">${esc(t.descricao || '')}</textarea></label>
    <label class="chk"><input type="checkbox" name="precisa_confirmacao" ${t.precisa_confirmacao ? 'checked' : ''} ${confBloq ? 'disabled' : ''}> Precisa de confirmação do responsável ${confBloq ? '<small>(só o responsável muda)</small>' : ''}</label>
    ${novo && tipo === 'escola' ? `<fieldset class="sessoes so-aval"><legend><label class="chk"><input type="checkbox" name="criar_sessoes" ${t.categoria === 'prova' ? 'checked' : ''}> Criar sessões de estudo antes</label></legend>
      <div class="linha"><label>Quantas<input type="number" name="n_sessoes" min="1" max="10" value="3"></label><label>Minutos cada<input type="number" name="min_sessoes" min="10" step="5" value="45"></label></div>
      <div id="lista-sessoes" class="lista-sessoes"></div></fieldset>` : ''}
    ${prova ? `<p class="dica">Sessão de estudo para <a href="#" data-acao="abrir" data-id="${prova.id}">${esc(prova.titulo)}</a> (${fmtData(prova.prazo)}).</p>` : ''}
    ${sessoes.length ? `<div class="dica">Sessões de estudo: ${sessoes.map((s) => `<a href="#" data-acao="abrir" data-id="${s.id}">${fmtData(s.prazo)}${s.status === 'feita' ? ' ✓' : ''}</a>`).join(' · ')}</div>` : ''}
    ${novo ? '' : `<p class="autoria">Criada por ${esc(nome(t.criado_por))} em ${fmtData(diaLocal(t.criado_em))}${t.concluida_por ? ` · concluída por ${esc(nome(t.concluida_por))}` : ''}${t.aprovada_por ? ` · aprovada por ${esc(nome(t.aprovada_por))}` : ''}</p>`}
    <footer class="modal-rod">
      ${novo ? '' : `<button type="button" class="perigo" data-acao="apagar-tarefa" data-id="${t.id}">Apagar</button>`}
      <span class="flex"></span>
      <button type="button" data-acao="fechar">Cancelar</button>
      <button class="prim">Salvar</button>
    </footer>
  </form>
  ${novo ? '' : `<section class="coment"><h3>Comentários</h3><ul id="lista-coment">${comentariosHTML(t.id)}</ul>
    <form id="f-coment" data-id="${t.id}" class="linha-form"><input name="texto" placeholder="Escreva um comentário" required autocomplete="off"><button>Enviar</button></form></section>`}`;

  const f = $('#f-tarefa');
  const atualizarForm = () => {
    const cat = f.categoria?.value || '';
    f.dataset.cat = cat;
    const box = $('#lista-sessoes');
    if (!box) return;
    const dias = sugerirSessoes(f.prazo.value, Number(f.n_sessoes.value) || 0);
    box.innerHTML = !f.prazo.value ? '<p class="dica">Escolha a data para sugerir as sessões.</p>'
      : dias.length ? dias.map((d, i) => `<label>Sessão ${i + 1}<input type="date" name="sessao_dia" value="${d}"></label>`).join('')
        : '<p class="dica">Não há dias livres antes dessa data.</p>';
  };
  f.addEventListener('change', (e) => {
    if (['categoria', 'prazo', 'n_sessoes'].includes(e.target.name)) {
      if (e.target.name === 'categoria' && f.criar_sessoes) f.criar_sessoes.checked = e.target.value === 'prova';
      atualizarForm();
    }
  });
  f.n_sessoes?.addEventListener('input', atualizarForm);
  atualizarForm();
  const dlg = $('#modal');
  if (!dlg.open) dlg.showModal();
  if (novo) f.titulo.focus();
}

function comentariosHTML(tarefaId) {
  const cs = S.comentarios.filter((c) => c.tarefa_id === tarefaId);
  if (!cs.length) return '<li class="vazio">Nenhum comentário.</li>';
  return cs.map((c) => `<li class="${c.autor === S.eu.id ? 'meu' : ''}"><small>${esc(nome(c.autor))} · ${fmtData(diaLocal(c.criado_em))}${c.dia ? ` · sobre ${fmtData(c.dia)}` : ''}</small><p>${esc(c.texto)}</p></li>`).join('');
}

async function salvarTarefa(f) {
  const id = f.dataset.id || null;
  const tipo = f.dataset.tipo;
  const orig = id ? tarefa(id) : null;
  const conf = f.precisa_confirmacao;
  const row = {
    tipo,
    titulo: f.titulo.value.trim(),
    descricao: f.descricao.value.trim() || null,
    precisa_confirmacao: conf.disabled ? orig.precisa_confirmacao : conf.checked,
  };
  if (f.pontos) row.pontos = f.pontos.value === '' ? null : Math.max(0, Math.round(Number(f.pontos.value)));
  if (tipo === 'rotina') {
    row.dias_semana = [...f.querySelectorAll('input[name=dias]:checked')].map((x) => Number(x.value));
    if (!row.dias_semana.length) return toast('Escolha pelo menos um dia da semana');
    if (f.ativa) row.ativa = f.ativa.checked;
    row.ate = f.ate.value || null;
    // A rotina só começa a aparecer a partir desta data (guardada como data de criação).
    if (f.inicio.value && f.inicio.value !== diaLocal(orig?.criado_em)) row.criado_em = `${f.inicio.value}T12:00:00Z`;
  } else {
    row.prazo = f.prazo.value || null;
    if (f.status) row.status = f.status.value;
  }
  if (tipo === 'escola') {
    row.categoria = f.categoria.value;
    row.materia_id = f.materia_id.value || null;
    row.duracao_min = row.categoria === 'estudo' ? Number(f.duracao_min.value) || null : null;
    row.nota = ['prova', 'trabalho'].includes(row.categoria) ? numNota(f.nota.value) : null;
    row.conceito = row.categoria === 'avaliacao' ? f.conceito.value || null : null;
    if (row.categoria === 'prova' && row.nota != null && orig?.nota == null && ['a_fazer', 'fazendo'].includes(row.status || 'a_fazer')) row.status = 'feita';
  }
  const salvo = id ? await api.atualizar('tarefas', id, row) : await api.inserir('tarefas', row);
  if (!id && tipo === 'escola' && f.criar_sessoes?.checked) {
    const dias = [...f.querySelectorAll('input[name=sessao_dia]')].map((x) => x.value).filter(Boolean);
    const mat = materia(row.materia_id);
    const minutos = Number(f.min_sessoes.value) || 45;
    for (const d of dias) {
      await api.inserir('tarefas', { tipo: 'escola', categoria: 'estudo', titulo: `Estudar${mat ? ' ' + mat.nome : ''} – ${row.titulo}`, materia_id: row.materia_id, prazo: d, duracao_min: minutos, prova_id: salvo.id, precisa_confirmacao: false });
    }
    if (dias.length) toast(`${dias.length} sessões de estudo criadas`);
  }
  if (salvo.status === 'aguardando' && orig?.status !== 'aguardando') toast('Enviada para confirmação');
  $('#modal').close();
  const antes = saldo();
  await recarregar();
  if (saldo() > antes) toast(`+${saldo() - antes} ${ESTRELA} ${salvo.nota != null || salvo.conceito ? 'pela nota' : 'pela tarefa'}`);
}

function abrirDevolver(tipo, id) {
  const t = tipo === 'tarefa' ? tarefa(id) : tarefa(S.registros.find((r) => r.id === id)?.tarefa_id);
  $('#modal-corpo').innerHTML = `<form id="f-devolver" class="form" data-tipo="${tipo}" data-id="${id}">
    <header class="modal-cab"><h2>Devolver “${esc(t?.titulo)}”</h2><button type="button" class="x" data-acao="fechar">×</button></header>
    <label>O que faltou?<textarea name="motivo" rows="3" required placeholder="Ex.: faltou guardar a roupa do armário"></textarea></label>
    <footer class="modal-rod"><span class="flex"></span><button type="button" data-acao="fechar">Cancelar</button><button class="prim">Devolver</button></footer></form>`;
  $('#modal').showModal();
  $('#f-devolver textarea').focus();
}

function menuNovo() {
  $('#modal-corpo').innerHTML = `<div class="form">
    <header class="modal-cab"><h2>O que você quer criar?</h2><button type="button" class="x" data-acao="fechar">×</button></header>
    <div class="escolha">
      <button data-acao="nova" data-tipo="escola"><b>Escola</b><small>Prova, trabalho, lição ou sessão de estudo, com data</small></button>
      <button data-acao="nova" data-tipo="avulsa"><b>Avulsa</b><small>Acontece uma vez: mercado, consulta, devolver um livro</small></button>
      <button data-acao="nova" data-tipo="rotina"><b>Rotina</b><small>Se repete: arrumar o quarto, lavar a louça, ler</small></button>
    </div></div>`;
  $('#modal').showModal();
}

/* ================= ações ================= */
async function toggleRotina(id, dia) {
  const t = tarefa(id);
  const reg = registro(id, dia);
  if (reg) {
    if (t.precisa_confirmacao && reg.status === 'feita' && !ehResp()) return toast('Já foi aprovada. Só o responsável desfaz.');
    await api.apagar('registros_rotina', reg.id);
  } else {
    const r = await api.inserir('registros_rotina', { tarefa_id: id, dia, status: 'feita' });
    return recarregarComGanho(r.status === 'aguardando' ? 'Enviada para confirmação' : 'Feita ✓');
  }
  await recarregar();
}

async function recarregarComGanho(msg) {
  const antes = saldo();
  await recarregar();
  const g = saldo() - antes;
  toast(g > 0 ? `${msg} · +${g} ${ESTRELA}` : msg);
}

const acoes = {
  aba: (el) => { S.aba = el.dataset.aba; localStorage.setItem('painel-aba', S.aba); render(); window.scrollTo(0, 0); },
  abrir: (el) => abrirTarefa(el.dataset.id),
  'novo-menu': () => menuNovo(),
  nova: (el) => { const extra = el.dataset.prazo ? { prazo: el.dataset.prazo } : {}; abrirTarefa(null, el.dataset.tipo, extra); },
  fechar: () => $('#modal').close(),
  concluir: async (el) => {
    const r = await api.atualizar('tarefas', el.dataset.id, { status: 'feita' });
    await recarregarComGanho(r.status === 'aguardando' ? 'Enviada para confirmação' : 'Feita ✓');
  },
  rotina: (el) => toggleRotina(el.dataset.id, el.dataset.dia),
  aprovar: async (el) => {
    await api.atualizar(el.dataset.tipo === 'tarefa' ? 'tarefas' : 'registros_rotina', el.dataset.id, { status: 'feita' });
    await recarregarComGanho('Aprovada ✓');
  },
  troca: async (el) => {
    const st = el.dataset.status;
    await api.atualizar('trocas', el.dataset.id, { status: st });
    toast({ aprovada: 'Troca aprovada ✓', recusada: 'Troca recusada', cancelada: 'Pedido cancelado' }[st]);
    await recarregar();
  },
  'pedir-troca': (el) => confirmarDuplo(el, async () => {
    const r = S.recompensas.find((x) => x.id === el.dataset.id);
    await api.inserir('trocas', { recompensa_id: r.id, titulo: r.titulo, custo: r.custo });
    toast('Pedido enviado. Agora é esperar a aprovação.');
    await recarregar();
  }),
  'editar-recompensa': (el) => abrirRecompensa(el.dataset.id),
  'codigo-telegram': async () => {
    const letras = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const codigo = [...crypto.getRandomValues(new Uint8Array(6))].map((b) => letras[b % letras.length]).join('');
    await api.codigoTelegram(codigo);
    S.codigoTg = codigo; render();
  },
  'apagar-recompensa': (el) => confirmarDuplo(el, async () => {
    await api.apagar('recompensas', el.dataset.id);
    $('#modal').close(); toast('Recompensa apagada'); await recarregar();
  }),
  'apagar-bonus': (el) => confirmarDuplo(el, async () => { await api.apagar('pontos_mov', el.dataset.id); await recarregar(); }),
  devolver: (el) => abrirDevolver(el.dataset.tipo, el.dataset.id),
  filtro: (el) => { S.filtro = el.dataset.valor; render(); },
  'ver-feitas': () => { S.verFeitas = !S.verFeitas; render(); },
  mes: (el) => {
    const delta = Number(el.dataset.delta);
    if (!delta) { S.mes = hoje().slice(0, 7); S.diaSel = hoje(); } else {
      const [y, m] = S.mes.split('-').map(Number);
      S.mes = iso(new Date(y, m - 1 + delta, 15)).slice(0, 7);
    }
    render();
  },
  dia: (el) => { S.diaSel = el.dataset.dia; if (S.diaSel.slice(0, 7) !== S.mes) S.mes = S.diaSel.slice(0, 7); render(); },
  'apagar-tarefa': (el) => confirmarDuplo(el, async () => {
    await api.apagar('tarefas', el.dataset.id);
    $('#modal').close(); toast('Apagada'); await recarregar();
  }),
  'apagar-materia': (el) => confirmarDuplo(el, async () => { await api.apagar('materias', el.dataset.id); await recarregar(); }),
  'trocar-papel': async () => { api.trocarPapel(); S.eu = await api.meuPerfil(); await recarregar(); toast(`Agora você está vendo como ${S.eu.nome}`); },
  sair: (el) => (api.demo ? confirmarDuplo(el, () => api.sair()) : api.sair()),
  instalar: async () => { if (!instalar) return; instalar.prompt(); await instalar.userChoice; instalar = null; render(); },
  entrar: () => api.entrar(),
};

function confirmarDuplo(el, fn) {
  if (el.dataset.armado) return fn();
  el.dataset.armado = '1';
  const txt = el.textContent;
  el.textContent = 'Confirmar?';
  el.classList.add('armado');
  setTimeout(() => { delete el.dataset.armado; el.textContent = txt; el.classList.remove('armado'); }, 3000);
}

document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-acao]');
  if (!el || !acoes[el.dataset.acao]) return;
  e.preventDefault();
  try { await acoes[el.dataset.acao](el); } catch (err) { console.error(err); toast(err.message || 'Algo deu errado'); }
});

document.addEventListener('submit', async (e) => {
  const f = e.target;
  e.preventDefault();
  try {
    if (f.id === 'f-tarefa') await salvarTarefa(f);
    if (f.id === 'f-coment') {
      await api.inserir('comentarios', { tarefa_id: f.dataset.id, texto: f.texto.value.trim() });
      f.reset();
      await recarregar();
      const ul = $('#lista-coment'); if (ul) ul.innerHTML = comentariosHTML(f.dataset.id);
    }
    if (f.id === 'f-devolver') {
      const motivo = f.motivo.value.trim();
      if (f.dataset.tipo === 'tarefa') {
        await api.inserir('comentarios', { tarefa_id: f.dataset.id, texto: `Devolvida: ${motivo}` });
        await api.atualizar('tarefas', f.dataset.id, { status: 'a_fazer' });
      } else {
        const reg = S.registros.find((r) => r.id === f.dataset.id);
        await api.inserir('comentarios', { tarefa_id: reg.tarefa_id, dia: reg.dia, texto: `Devolvida: ${motivo}` });
        await api.apagar('registros_rotina', reg.id);
      }
      $('#modal').close(); toast('Devolvida com o comentário'); await recarregar();
    }
    if (f.id === 'f-recompensa') {
      const row = { titulo: f.titulo.value.trim(), custo: Math.max(1, Math.round(Number(f.custo.value))), descricao: f.descricao.value.trim() || null, ativa: f.ativa.checked };
      if (f.dataset.id) await api.atualizar('recompensas', f.dataset.id, row); else await api.inserir('recompensas', row);
      $('#modal').close(); toast('Recompensa salva'); await recarregar();
    }
    if (f.id === 'f-bonus') {
      const valor = Math.round(Number(f.valor.value));
      if (!(valor > 0)) return toast('O bônus precisa ser maior que zero');
      await api.inserir('pontos_mov', { valor, origem: 'manual', descricao: f.descricao.value.trim() });
      f.reset(); toast(`Bônus de ${valor} pontos dado ✓`); await recarregar();
    }
    if (f.id === 'f-valores') {
      const n = (name) => Math.max(0, Math.round(Number(f[name].value) || 0));
      const pontos = {
        rotina: n('rotina'), avulsa: n('avulsa'), estudo: n('estudo'), licao: n('licao'), trabalho: n('trabalho'), prova: n('prova'), avaliacao: 0,
        seq_dias: n('seq_dias'), seq_bonus: n('seq_bonus'),
        nota: [0, 1, 2].map((i) => [Number(f[`nota_min_${i}`].value), n(`nota_val_${i}`)]).filter(([m, v]) => m > 0 && v > 0).sort((a, b) => b[0] - a[0]),
        conceito: Object.fromEntries(Object.keys(CONCEITOS).map((k) => [k, n(`conc_${k}`)])),
      };
      await api.atualizar('config', 1, { pontos });
      toast('Valores salvos. Valem daqui para a frente.'); await recarregar();
    }
    if (f.id === 'f-materia') {
      await api.inserir('materias', { nome: f.nome.value.trim(), cor: f.cor.value });
      await recarregar();
    }
  } catch (err) { console.error(err); toast(err.message || 'Algo deu errado'); }
});

/* arrastar cartões entre colunas do quadro */
document.addEventListener('dragstart', (e) => { const c = e.target.closest?.('.card'); if (c) e.dataTransfer.setData('text/plain', c.dataset.id); });
document.addEventListener('dragover', (e) => { const col = e.target.closest?.('.col'); if (col) { e.preventDefault(); col.classList.add('alvo'); } });
document.addEventListener('dragleave', (e) => { e.target.closest?.('.col')?.classList.remove('alvo'); });
document.addEventListener('drop', async (e) => {
  const col = e.target.closest?.('.col');
  if (!col) return;
  e.preventDefault();
  col.classList.remove('alvo');
  const id = e.dataTransfer.getData('text/plain');
  const t = tarefa(id);
  if (!t || t.status === col.dataset.status) return;
  try {
    const r = await api.atualizar('tarefas', id, { status: col.dataset.status });
    if (r.status !== col.dataset.status) toast(r.status === 'aguardando' ? 'Enviada para confirmação' : `Ficou como ${STATUS[r.status]}`);
    await recarregar();
  } catch (err) { toast(err.message); }
});

/* ================= desenho ================= */
let toastTimer;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('vis');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('vis'), 2600);
}

function render() {
  const telas = { hoje: telaHoje, quadro: telaQuadro, agenda: telaAgenda, notas: telaNotas, pontos: telaPontos, mais: telaMais };
  const aberto = document.querySelector('details.valores')?.open;
  if (!telas[S.aba]) S.aba = 'hoje';
  $('#main').innerHTML = telas[S.aba]();
  $('#main').dataset.aba = S.aba;
  if (aberto) { const d = document.querySelector('details.valores'); if (d) d.open = true; }
  const nav = ABAS.map(([k, r]) => `<button data-acao="aba" data-aba="${k}" class="${S.aba === k ? 'ativo' : ''}">${icone(k)}<span>${r}</span></button>`).join('');
  $('#abas-topo').innerHTML = nav;
  $('#abas-baixo').innerHTML = nav;
  $('#abas-baixo').hidden = false;
  $('#fab').hidden = false;
  const pend = S.tarefas.filter((t) => t.status === 'aguardando').length + S.registros.filter((r) => r.status === 'aguardando').length + S.trocas.filter((x) => x.status === 'pedida').length;
  $('#quem').innerHTML = `${pend && ehResp() ? `<span class="pend" title="Aguardando você">${pend}</span>` : ''}<button class="saldo-chip" data-acao="aba" data-aba="pontos" title="Pontos">${ESTRELA} ${saldo()}</button><span class="nome-eu">${esc(S.eu.nome)}</span>${api.demo ? '<span class="tag t-conf">demo</span>' : ''}`;
}

async function recarregar() {
  Object.assign(S, await api.carregar());
  S.eu = S.perfis.find((p) => p.id === S.eu.id) || S.eu;
  render();
}

let recargaTimer;
function agendarRecarga() {
  clearTimeout(recargaTimer);
  recargaTimer = setTimeout(async () => {
    try {
      Object.assign(S, await api.carregar());
      render();
      const ul = $('#lista-coment'); const fc = $('#f-coment');
      if (ul && fc) ul.innerHTML = comentariosHTML(fc.dataset.id);
    } catch (e) { console.error(e); }
  }, 400);
}

function telaLogin(erro) {
  $('#main').innerHTML = `<div class="login">
    <img src="icones/icone.svg" alt="" width="72" height="72">
    <h1>${esc(NOME_APP)}</h1>
    <p>As tarefas, rotinas e provas da casa, num lugar só.</p>
    ${erro ? `<p class="erro">${esc(erro)}</p>` : ''}
    <button class="prim largo" data-acao="entrar">Entrar com Google</button>
  </div>`;
}

/* ================= tema claro/escuro ================= */
const escuroNoAparelho = matchMedia('(prefers-color-scheme: dark)');
function botaoTema() {
  // Se a página veio de uma versão antiga (sem o botão), cria o botão aqui.
  let b = $('#tema');
  if (!b) {
    b = document.createElement('button');
    b.className = 'tema'; b.id = 'tema'; b.setAttribute('aria-label', 'Alternar tema claro/escuro');
    b.innerHTML = '<svg class="sol" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg><svg class="lua" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/></svg>';
    $('.topo')?.appendChild(b);
  }
  return b;
}
function aplicarTema() {
  const escolhido = localStorage.getItem('painel-tema');
  const efetivo = escolhido || (escuroNoAparelho.matches ? 'escuro' : 'claro');
  const raiz = document.documentElement;
  if (escolhido) raiz.dataset.tema = escolhido; else delete raiz.dataset.tema;
  raiz.dataset.temaEfetivo = efetivo;
  const meta = $('meta[name=theme-color]'); if (meta) meta.content = efetivo === 'escuro' ? '#0f1220' : '#4f46e5';
  botaoTema().title = efetivo === 'escuro' ? 'Mudar para o tema claro' : 'Mudar para o tema escuro';
}
botaoTema().addEventListener('click', () => {
  const atual = document.documentElement.dataset.temaEfetivo;
  localStorage.setItem('painel-tema', atual === 'escuro' ? 'claro' : 'escuro');
  aplicarTema();
});
escuroNoAparelho.addEventListener('change', aplicarTema);
aplicarTema();

/* ================= início ================= */
async function iniciar() {
  document.title = NOME_APP;
  $('#nome-app').textContent = NOME_APP;
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    const tinhaControle = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((r) => r.update()).catch(() => {});
    // Quando uma versão nova do app é instalada, recarrega uma vez para usá-la.
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (tinhaControle && !$('#modal').open) location.reload(); });
  }
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); instalar = e; if (S.aba === 'mais' && S.eu) render(); });

  api = await criarApi();
  const params = new URLSearchParams(location.search + '&' + location.hash.slice(1));
  const erroUrl = params.get('error_description');
  if (erroUrl) history.replaceState(null, '', location.pathname);

  const sessao = await api.sessao();
  if (!sessao) {
    telaLogin(erroUrl ? (/liberado|Database error/i.test(erroUrl) ? 'Este e-mail não está liberado para o app.' : erroUrl) : '');
    api.ouvirAuth((ev, s) => { if (s) location.reload(); });
    return;
  }
  S.eu = await api.meuPerfil(sessao);
  if (!S.eu) {
    $('#main').innerHTML = `<div class="login"><h1>Acesso não liberado</h1><p>O e-mail ${esc(sessao.user?.email)} não está na lista do app.</p><button data-acao="sair">Sair</button></div>`;
    return;
  }
  await recarregar();
  api.ouvir(agendarRecarga);
  api.ouvirAuth((ev) => { if (ev === 'SIGNED_OUT') location.reload(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) agendarRecarga(); });
}

iniciar().catch((e) => { console.error(e); $('#main').innerHTML = `<div class="login"><h1>Não foi possível abrir</h1><p class="erro">${esc(e.message)}</p></div>`; });
