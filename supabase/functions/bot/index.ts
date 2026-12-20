// Bot do Telegram do Painel do dia (Supabase Edge Function "bot").
//
// Recebe três tipos de chamada:
//  1. Telegram (webhook): comandos no grupo e botões Aprovar/Devolver/Recusar.
//  2. Banco (gatilho avisar_bot): { evento: 'tarefas' | 'registros_rotina' | 'trocas' | 'pontos_mov', id }.
//  3. Relógio (pg_cron a cada 15 min): { evento: 'relogio' } → resumo da manhã e lembrete da noite.
// GET ?setup=1 liga o webhook no Telegram e grava a URL da função no banco.
//
// Secrets: TELEGRAM_TOKEN (do @BotFather). SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY já vêm do Supabase.
// Publicar SEM verificação de JWT (o Telegram não manda JWT). As chamadas do banco não são confiadas:
// a função relê o registro e só avisa o que de fato está no banco, uma vez só (tabela avisos_enviados).

import { createClient } from 'npm:@supabase/supabase-js@2';

const TOKEN = Deno.env.get('TELEGRAM_TOKEN') ?? '';
const SB_URL = Deno.env.get('SUPABASE_URL')!;
const sb = createClient(SB_URL, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
const FUNCAO_URL = `${SB_URL}/functions/v1/bot`;
const APP_URL = 'https://apower9.github.io/boarddetarefasdiarias/';
const TZ = 'Europe/Lisbon';

/* ---------------- utilidades ---------------- */
const esc = (s: unknown) => String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]!));
const DIAS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
function agoraLisboa() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
    .formatToParts(new Date()).map((x) => [x.type, x.value]));
  return { dia: `${p.year}-${p.month}-${p.day}`, hora: `${p.hour === '24' ? '00' : p.hour}:${p.minute}` };
}
const addDias = (s: string, n: number) => { const d = new Date(s + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const dow = (s: string) => new Date(s + 'T12:00:00Z').getUTCDay();
const fmtData = (s: string) => `${DIAS[dow(s)]} ${s.slice(8)}/${s.slice(5, 7)}`;
const diaLisboa = (ts: string) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(ts));
const minutos = (h: string) => { const [a, b] = h.split(':').map(Number); return a * 60 + b; };
const fmtNota = (n: number) => String(Number(n)).replace('.', ',');

// segredo do webhook derivado do token (assim só existe um segredo para guardar)
async function segredoWebhook() {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('painel-webhook:' + TOKEN));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 48);
}

async function tg(metodo: string, corpo: Record<string, unknown>) {
  const r = await fetch(`https://api.telegram.org/bot${TOKEN}/${metodo}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo),
  });
  const j = await r.json();
  if (!j.ok) console.error(metodo, j.description);
  return j.result;
}

async function config() {
  const { data } = await sb.from('config').select('*').eq('id', 1).single();
  return data as { pontos: Record<string, unknown>; telegram: Record<string, string> };
}
async function perfis() {
  const { data } = await sb.from('perfis').select('id, nome, papel, telegram_id');
  return (data ?? []) as { id: string; nome: string; papel: string; telegram_id: number | null }[];
}
const saldo = async () => {
  const { data } = await sb.from('pontos_mov').select('valor');
  return (data ?? []).reduce((s, m) => s + m.valor, 0);
};

// Guarda a chave antes de mandar; se já existia, não manda de novo.
async function primeiraVez(chave: string) {
  const { error } = await sb.from('avisos_enviados').insert({ chave });
  return !error;
}

async function enviar(texto: string, botoes?: { text: string; callback_data: string }[][], extra: Record<string, unknown> = {}) {
  const cfg = await config();
  const chat = cfg.telegram?.chat_id;
  if (!chat) return null;
  return await tg('sendMessage', {
    chat_id: chat, text: texto, parse_mode: 'HTML', disable_web_page_preview: true,
    ...(botoes ? { reply_markup: { inline_keyboard: botoes } } : {}), ...extra,
  });
}

/* ---------------- cálculos do dia (iguais aos do app) ---------------- */
type Tarefa = Record<string, any>;
function agendada(r: Tarefa, dia: string) {
  if (!r.ativa) return false;
  if (r.ate && dia > r.ate) return false;
  if (dia < diaLisboa(r.criado_em)) return false;
  return !r.dias_semana?.length || r.dias_semana.includes(dow(dia));
}

async function resumo(dia: string, modo: 'manha' | 'noite' | 'comando') {
  const [{ data: ts }, { data: regs }, { data: mats }] = await Promise.all([
    sb.from('tarefas').select('*'),
    sb.from('registros_rotina').select('tarefa_id, dia, status').eq('dia', dia),
    sb.from('materias').select('id, nome'),
  ]);
  const tarefas = (ts ?? []) as Tarefa[];
  const mat = (id: string) => (mats ?? []).find((m) => m.id === id)?.nome;
  const feitoHoje = new Set((regs ?? []).map((r) => r.tarefa_id));
  const rotinas = tarefas.filter((t) => t.tipo === 'rotina' && agendada(t, dia));
  const rotFaltam = rotinas.filter((r) => !feitoHoje.has(r.id));
  const abertas = tarefas.filter((t) => t.tipo !== 'rotina' && ['a_fazer', 'fazendo'].includes(t.status));
  const estudo = abertas.filter((t) => t.categoria === 'estudo' && t.prazo && t.prazo <= dia);
  const paraHoje = abertas.filter((t) => t.categoria !== 'estudo' && t.categoria !== 'prova' && t.prazo === dia);
  const atrasadas = abertas.filter((t) => t.categoria !== 'estudo' && t.categoria !== 'prova' && t.prazo && t.prazo < dia);
  const provas = tarefas.filter((t) => ['prova', 'trabalho'].includes(t.categoria) && t.status !== 'feita' && t.prazo >= dia && t.prazo <= addDias(dia, modo === 'noite' ? 1 : 3))
    .sort((a, b) => a.prazo.localeCompare(b.prazo));
  const item = (t: Tarefa) => `• ${esc(t.titulo)}${t.materia_id && mat(t.materia_id) && !t.titulo.includes(mat(t.materia_id)) ? ` <i>(${esc(mat(t.materia_id))})</i>` : ''}`;
  const quando = (s: string) => (s === dia ? 'hoje' : s === addDias(dia, 1) ? 'amanhã' : fmtData(s));
  const linhas: string[] = [];

  if (modo === 'noite') {
    if (rotFaltam.length) linhas.push(`<b>Rotinas que faltam hoje</b>\n${rotFaltam.map(item).join('\n')}`);
    if (estudo.length) linhas.push(`<b>Estudo pendente</b>\n${estudo.map(item).join('\n')}`);
    if (paraHoje.length) linhas.push(`<b>Era para hoje</b>\n${paraHoje.map(item).join('\n')}`);
    const amanha = provas.filter((p) => p.prazo === addDias(dia, 1));
    if (amanha.length) linhas.push(`<b>Amanhã tem</b>\n${amanha.map((p) => `• ${esc(p.titulo)} — boa sorte! 🍀`).join('\n')}`);
    if (!linhas.length) return null;   // nada pendente: não incomoda
    return `🌙 <b>Antes de dormir</b>\n\n${linhas.join('\n\n')}`;
  }

  linhas.push(rotinas.length
    ? `<b>Rotinas</b> (${rotinas.length - rotFaltam.length}/${rotinas.length})\n${rotinas.map((r) => `${feitoHoje.has(r.id) ? '✅' : '▫️'} ${esc(r.titulo)}`).join('\n')}`
    : '<b>Rotinas</b>: nenhuma hoje');
  if (estudo.length) linhas.push(`<b>Estudo</b>\n${estudo.map(item).join('\n')}`);
  if (paraHoje.length) linhas.push(`<b>Para hoje</b>\n${paraHoje.map(item).join('\n')}`);
  if (atrasadas.length) linhas.push(`<b>Atrasadas</b>\n${atrasadas.map((t) => `${item(t)} <i>(${fmtData(t.prazo)})</i>`).join('\n')}`);
  if (provas.length) linhas.push(`<b>Provas e trabalhos</b>\n${provas.map((p) => `• ${esc(p.titulo)} — <b>${quando(p.prazo)}</b>`).join('\n')}`);
  linhas.push(`⭐ Saldo: <b>${await saldo()}</b> pontos`);
  const cab = modo === 'manha' ? `☀️ <b>Bom dia!</b> ${fmtData(dia)}` : `📋 <b>Hoje</b>, ${fmtData(dia)}`;
  return `${cab}\n\n${linhas.join('\n\n')}`;
}

/* ---------------- eventos do banco ---------------- */
async function evento(tab: string, id: string) {
  const ps = await perfis();
  const nome = (pid: string | null) => ps.find((p) => p.id === pid)?.nome ?? 'Alguém';

  if (tab === 'registros_rotina') {
    const { data: r } = await sb.from('registros_rotina').select('*, tarefas(titulo)').eq('id', id).maybeSingle();
    if (!r || r.status !== 'aguardando' || !(await primeiraVez(`ag:r:${id}:${r.marcado_em}`))) return;
    await enviar(`🟣 <b>${esc(nome(r.marcado_por))}</b> marcou como feita:\n<b>${esc(r.tarefas?.titulo)}</b> (${fmtData(r.dia)})`,
      [[{ text: '✅ Aprovar', callback_data: `ap:r:${id}` }, { text: '↩️ Devolver', callback_data: `dv:r:${id}` }]]);
  }

  if (tab === 'tarefas') {
    const { data: t } = await sb.from('tarefas').select('*').eq('id', id).maybeSingle();
    if (!t) return;
    if (t.status === 'aguardando' && (await primeiraVez(`ag:t:${id}:${t.concluida_em}`))) {
      await enviar(`🟣 <b>${esc(nome(t.concluida_por))}</b> marcou como feita:\n<b>${esc(t.titulo)}</b>`,
        [[{ text: '✅ Aprovar', callback_data: `ap:t:${id}` }, { text: '↩️ Devolver', callback_data: `dv:t:${id}` }]]);
    }
    const nota = t.categoria === 'avaliacao' ? t.conceito : t.nota;
    if (nota != null && (await primeiraVez(`nota:${id}:${nota}`))) {
      const { data: b } = await sb.from('pontos_mov').select('valor').eq('ref', `nota:${id}`).maybeSingle();
      const valor = t.categoria === 'avaliacao' ? nota : `${fmtNota(nota)} / 20`;
      await enviar(`📝 <b>${t.categoria === 'avaliacao' ? 'Avaliação' : 'Nota'}</b>: ${esc(t.titulo)} — <b>${esc(valor)}</b>${b ? `\n⭐ +${b.valor} pontos de bônus` : ''}`);
    }
  }

  if (tab === 'trocas') {
    const { data: x } = await sb.from('trocas').select('*').eq('id', id).maybeSingle();
    if (!x) return;
    if (x.status === 'pedida' && (await primeiraVez(`troca:${id}:pedida`))) {
      await enviar(`🎁 <b>${esc(nome(x.pedido_por))}</b> quer trocar <b>${x.custo} pontos</b> por:\n<b>${esc(x.titulo)}</b>\nSaldo atual: ${await saldo()}`,
        [[{ text: '✅ Aprovar', callback_data: `tr:a:${id}` }, { text: '✖️ Recusar', callback_data: `tr:r:${id}` }]]);
    } else if (['aprovada', 'recusada'].includes(x.status) && (await primeiraVez(`troca:${id}:${x.status}`))) {
      await enviar(x.status === 'aprovada'
        ? `🎉 Troca aprovada: <b>${esc(x.titulo)}</b> (−${x.custo}). Saldo: ${await saldo()} ⭐`
        : `Troca recusada: ${esc(x.titulo)}.${x.obs ? ` ${esc(x.obs)}` : ''}`);
    }
  }

  if (tab === 'pontos_mov') {
    const { data: m } = await sb.from('pontos_mov').select('*').eq('id', id).maybeSingle();
    if (!m || !(await primeiraVez(`mov:${id}`))) return;
    if (m.origem === 'sequencia') await enviar(`🔥 ${esc(m.descricao)}! <b>+${m.valor}</b> ⭐`);
    if (m.origem === 'manual') await enviar(`🎉 Bônus de <b>${m.valor}</b> ⭐ dado por ${esc(nome(m.criado_por))}: ${esc(m.descricao)}`);
  }
}

/* ---------------- resumo da semana (domingo) ---------------- */
async function semana(dia: string) {
  const ini = addDias(dia, -6);
  const [{ data: ts }, { data: regs }, { data: movs }] = await Promise.all([
    sb.from('tarefas').select('*'),
    sb.from('registros_rotina').select('tarefa_id, dia, status').gte('dia', ini).lte('dia', dia),
    sb.from('pontos_mov').select('valor, origem').gte('dia', ini).lte('dia', dia),
  ]);
  const tarefas = (ts ?? []) as Tarefa[];
  let previstas = 0;
  for (let d = ini; d <= dia; d = addDias(d, 1)) previstas += tarefas.filter((t) => t.tipo === 'rotina' && agendada(t, d)).length;
  const cumpridas = (regs ?? []).filter((r) => r.status === 'feita').length;
  const ganhos = (movs ?? []).filter((m) => m.valor > 0).reduce((s, m) => s + m.valor, 0);
  const feitas = tarefas.filter((t) => t.tipo !== 'rotina' && t.status === 'feita' && t.concluida_em && diaLisboa(t.concluida_em) >= ini).length;
  const notas = tarefas.filter((t) => t.prazo >= ini && t.prazo <= dia && (t.nota != null || t.conceito));
  const proximas = tarefas.filter((t) => ['prova', 'trabalho'].includes(t.categoria) && t.status !== 'feita' && t.prazo > dia && t.prazo <= addDias(dia, 7))
    .sort((a, b) => a.prazo.localeCompare(b.prazo));
  const l = [
    `📊 <b>Resumo da semana</b> (${fmtData(ini)} a ${fmtData(dia)})`,
    '',
    `✅ Rotinas: <b>${cumpridas}</b> de ${previstas}${previstas ? ` (${Math.round((100 * cumpridas) / previstas)}%)` : ''}`,
    `📌 Tarefas concluídas: <b>${feitas}</b>`,
    `⭐ Pontos ganhos: <b>${ganhos}</b> · saldo ${await saldo()}`,
  ];
  if (notas.length) l.push('', '<b>Notas</b>', ...notas.map((t) => `• ${esc(t.titulo)}: <b>${t.categoria === 'avaliacao' ? t.conceito : fmtNota(t.nota)}</b>`));
  l.push('', proximas.length ? '<b>Próxima semana</b>' : 'Nenhuma prova ou trabalho na próxima semana.', ...proximas.map((p) => `• ${fmtData(p.prazo)} — ${esc(p.titulo)}`));
  return l.join('\n');
}

/* ---------------- relógio ---------------- */
async function relogio() {
  const cfg = await config();
  const { dia, hora } = agoraLisboa();
  const dentro = (h?: string) => { if (!h) return false; const a = minutos(hora) - minutos(h); return a >= 0 && a <= 90; };   // até 1h30 depois
  for (const modo of ['manha', 'noite'] as const) {
    if (!dentro(cfg.telegram?.[modo])) continue;
    const texto = await resumo(dia, modo);
    if (texto && (await primeiraVez(`resumo:${modo}:${dia}`))) await enviar(texto);
  }
  if (dow(dia) === 0 && dentro(cfg.telegram?.semana ?? '19:00') && (await primeiraVez(`semana:${dia}`))) await enviar(await semana(dia));
}

/* ---------------- Telegram ---------------- */
const AJUDA = [
  '<b>Comandos</b>',
  '/hoje — o que há para hoje',
  '/provas — provas e trabalhos das próximas 2 semanas',
  '/semana — resumo dos últimos 7 dias (sai sozinho no domingo à noite)',
  '/saldo — pontos e últimas movimentações',
  '/vincular CÓDIGO — liga o seu Telegram ao app (o código está em Mais → Telegram)',
  '',
  'Quando algo precisar de confirmação, aparece aqui com os botões. Só o responsável aprova.',
].join('\n');

async function mensagem(m: any) {
  const texto: string = (m.text ?? '').trim();
  const chat = m.chat.id;
  const cfg = await config();
  const ps = await perfis();
  const eu = ps.find((p) => p.telegram_id === m.from?.id);
  const responder = (t: string, extra: Record<string, unknown> = {}) =>
    tg('sendMessage', { chat_id: chat, text: t, parse_mode: 'HTML', disable_web_page_preview: true, reply_parameters: { message_id: m.message_id, allow_sending_without_reply: true }, ...extra });

  if (m.migrate_to_chat_id && String(cfg.telegram?.chat_id) === String(chat)) {
    await sb.from('config').update({ telegram: { ...cfg.telegram, chat_id: m.migrate_to_chat_id } }).eq('id', 1);
    return;
  }

  // /vincular CÓDIGO
  const v = texto.match(/^\/vincular(?:@\w+)?\s+([A-Za-z0-9]{4,12})/);
  if (v) {
    const { data: c } = await sb.from('telegram_codigos').select('*').eq('codigo', v[1].toUpperCase()).maybeSingle();
    if (!c || Date.now() - new Date(c.criado_em).getTime() > 60 * 60 * 1000) return responder('Código inválido ou vencido. Gere outro no app (Mais → Telegram).');
    const p = ps.find((x) => x.id === c.perfil_id)!;
    await sb.from('perfis').update({ telegram_id: null }).eq('telegram_id', m.from.id);   // um Telegram = um perfil
    await sb.from('perfis').update({ telegram_id: m.from.id }).eq('id', p.id);
    await sb.from('telegram_codigos').delete().eq('perfil_id', p.id);
    let extra = '';
    if (p.papel === 'responsavel' && m.chat.type !== 'private') {
      await sb.from('config').update({ telegram: { ...cfg.telegram, chat_id: chat } }).eq('id', 1);
      extra = '\nEste grupo passa a receber os avisos do app.';
    }
    return responder(`✅ Pronto, <b>${esc(p.nome)}</b> está ligado a este Telegram.${extra}`);
  }

  // Só conversa com o grupo do app ou com quem já está vinculado
  const doGrupo = cfg.telegram?.chat_id && String(cfg.telegram.chat_id) === String(chat);
  if (!doGrupo && !eu) {
    if (texto.startsWith('/')) await responder('Este bot é só da família. Para ligar o seu Telegram, use /vincular com o código que aparece no app.');
    return;
  }

  // Resposta com o motivo de uma devolução
  const alvo = m.reply_to_message?.text?.match(/#(t|r):([0-9a-f-]{36})/);
  if (alvo && m.reply_to_message?.from?.is_bot && texto) {
    if (eu?.papel !== 'responsavel') return responder('Só o responsável devolve.');
    const { data: res } = await sb.rpc('bot_executar', { p_quem: eu.id, p_acao: alvo[1] === 't' ? 'devolver_tarefa' : 'devolver_registro', p_id: alvo[2], p_texto: texto });
    return responder(res === 'ok' ? '↩️ Devolvida com o comentário.' : 'Essa já tinha sido resolvida.');
  }

  const cmd = texto.match(/^\/(\w+)/)?.[1]?.toLowerCase();
  if (!cmd) return;
  const { dia } = agoraLisboa();
  if (cmd === 'hoje') return responder((await resumo(dia, 'comando'))!);
  if (cmd === 'semana') return responder(await semana(dia));
  if (cmd === 'provas') {
    const { data } = await sb.from('tarefas').select('titulo, prazo, categoria').in('categoria', ['prova', 'trabalho'])
      .neq('status', 'feita').gte('prazo', dia).lte('prazo', addDias(dia, 14)).order('prazo');
    return responder(data?.length ? `<b>Próximas 2 semanas</b>\n${data.map((p) => `• ${fmtData(p.prazo)} — ${esc(p.titulo)}`).join('\n')}` : 'Nenhuma prova ou trabalho nas próximas 2 semanas. 🎉');
  }
  if (cmd === 'saldo') {
    const { data } = await sb.from('pontos_mov').select('valor, descricao, dia').order('criado_em', { ascending: false }).limit(5);
    return responder(`⭐ Saldo: <b>${await saldo()}</b> pontos${data?.length ? `\n\n<b>Últimos</b>\n${data.map((x) => `${x.valor > 0 ? '+' : ''}${x.valor} · ${esc(x.descricao)}`).join('\n')}` : ''}`);
  }
  if (['start', 'ajuda', 'help'].includes(cmd)) return responder(`${AJUDA}\n\n<a href="${APP_URL}">Abrir o app</a>`);
}

async function botao(q: any) {
  const ps = await perfis();
  const eu = ps.find((p) => p.telegram_id === q.from.id);
  const msg = q.message;
  const fechar = (texto: string) => tg('editMessageText', { chat_id: msg.chat.id, message_id: msg.message_id, text: texto, parse_mode: 'HTML' });
  const alerta = (texto: string) => tg('answerCallbackQuery', { callback_query_id: q.id, text: texto, show_alert: true });
  if (eu?.papel !== 'responsavel') return alerta('Só o responsável pode aprovar. 🙂');

  const [tipo, a, id] = String(q.data).split(':');
  const original = esc(msg.text ?? '').split('\n').slice(0, 2).join('\n');
  if (tipo === 'ap') {
    const { data: res } = await sb.rpc('bot_executar', { p_quem: eu.id, p_acao: a === 't' ? 'aprovar_tarefa' : 'aprovar_registro', p_id: id });
    if (res !== 'ok') { await fechar(`${original}\n\n<i>Já tinha sido resolvida.</i>`); return alerta('Essa já tinha sido resolvida.'); }
    const ref = a === 't' ? `tarefa:${id}` : `rotina:${id}`;
    const { data: mov } = await sb.from('pontos_mov').select('valor').eq('ref', ref).maybeSingle();
    await fechar(`${original}\n\n✅ Aprovada por ${esc(eu.nome)}${mov ? ` · +${mov.valor} ⭐` : ''}`);
    return tg('answerCallbackQuery', { callback_query_id: q.id, text: 'Aprovada ✓' });
  }
  if (tipo === 'dv') {
    await tg('answerCallbackQuery', { callback_query_id: q.id });
    await fechar(`${original}\n\n<i>Devolvendo… responda à mensagem abaixo com o que faltou.</i>`);
    return tg('sendMessage', { chat_id: msg.chat.id, text: `O que faltou? Responda a esta mensagem.\n#${a}:${id}`, reply_markup: { force_reply: true, selective: true }, reply_parameters: { message_id: msg.message_id, allow_sending_without_reply: true } });
  }
  if (tipo === 'tr') {
    // marca o aviso como enviado ANTES, para o gatilho do banco não repetir a mensagem
    const chave = `troca:${id}:${a === 'a' ? 'aprovada' : 'recusada'}`;
    await sb.from('avisos_enviados').insert({ chave });
    const { data: res, error } = await sb.rpc('bot_executar', { p_quem: eu.id, p_acao: a === 'a' ? 'troca_aprovada' : 'troca_recusada', p_id: id });
    if (res !== 'ok') {
      await sb.from('avisos_enviados').delete().eq('chave', chave);
      if (res === 'ja_resolvida') { await fechar(`${original}\n\n<i>Já tinha sido resolvida.</i>`); return alerta('Essa já tinha sido resolvida.'); }
      return alerta('Não deu: ' + (error?.message ?? res));
    }
    await fechar(`${original}\n\n${a === 'a' ? `🎉 Aprovada por ${esc(eu.nome)}. Saldo: ${await saldo()} ⭐` : `✖️ Recusada por ${esc(eu.nome)}`}`);
    return tg('answerCallbackQuery', { callback_query_id: q.id, text: a === 'a' ? 'Troca aprovada ✓' : 'Troca recusada' });
  }
}

/* ---------------- entrada ---------------- */
Deno.serve(async (req) => {
  try {
    if (!TOKEN) return new Response('Falta o secret TELEGRAM_TOKEN', { status: 500 });
    const url = new URL(req.url);

    if (req.method === 'GET' && url.searchParams.has('setup')) {
      const ok = await tg('setWebhook', { url: FUNCAO_URL, secret_token: await segredoWebhook(), allowed_updates: ['message', 'callback_query'], drop_pending_updates: true });
      await tg('setMyCommands', { commands: [
        { command: 'hoje', description: 'O que há para hoje' },
        { command: 'provas', description: 'Provas e trabalhos das próximas 2 semanas' },
        { command: 'saldo', description: 'Pontos' },
        { command: 'semana', description: 'Resumo dos últimos 7 dias' },
        { command: 'ajuda', description: 'Como usar' },
      ] });
      const cfg = await config();
      await sb.from('config').update({ telegram: { ...cfg.telegram, funcao_url: FUNCAO_URL } }).eq('id', 1);
      const me = await tg('getMe', {});
      return Response.json({ webhook: ok, bot: me?.username, funcao_url: FUNCAO_URL, grupo: cfg.telegram?.chat_id ?? 'ainda não vinculado' });
    }
    if (req.method !== 'POST') return new Response('ok');

    const corpo = await req.json();
    if (req.headers.get('x-telegram-bot-api-secret-token')) {
      if (req.headers.get('x-telegram-bot-api-secret-token') !== (await segredoWebhook())) return new Response('não', { status: 401 });
      if (corpo.callback_query) await botao(corpo.callback_query);
      else if (corpo.message) await mensagem(corpo.message);
      return new Response('ok');
    }
    if (corpo.evento === 'relogio') await relogio();
    else if (corpo.evento && /^[0-9a-f-]{36}$/.test(corpo.id ?? '')) await evento(corpo.evento, corpo.id);
    return new Response('ok');
  } catch (e) {
    console.error(e);
    return new Response('erro', { status: 200 });   // 200 para o Telegram não ficar reenviando
  }
});
