-- =====================================================================
-- Fase 2 – bot do Telegram (grupo pai + filho + bot)
-- Rode depois do fase2-pontos.sql. Pode rodar de novo sem estragar nada.
--
-- Como funciona:
--  • O app gera um código; no grupo, cada um manda /vincular CÓDIGO e o bot liga o Telegram ao perfil.
--    O código do responsável também define qual é o grupo.
--  • Quando algo acontece (tarefa aguardando, pedido de troca, nota, bônus), o banco chama a função "bot",
--    que confere o registro e manda a mensagem no grupo. Os botões Aprovar/Devolver só funcionam para o pai.
--  • Um relógio (pg_cron, a cada 15 min) chama o bot para o resumo da manhã e o lembrete da noite.
--  • O token do bot NÃO fica no banco: fica só nos Secrets da Edge Function (TELEGRAM_TOKEN).
-- =====================================================================

create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron;

-- Código de vínculo: cada um só vê o seu (os perfis são visíveis aos dois, por isso fica numa tabela à parte).
create table if not exists public.telegram_codigos (
  perfil_id uuid primary key references public.perfis on delete cascade default auth.uid(),
  codigo    text not null,
  criado_em timestamptz not null default now()
);
alter table public.telegram_codigos enable row level security;
drop policy if exists o_proprio on public.telegram_codigos;
create policy o_proprio on public.telegram_codigos for all to authenticated
  using (perfil_id = auth.uid()) with check (perfil_id = auth.uid());
grant select, insert, update, delete on public.telegram_codigos to authenticated;

-- Ninguém muda o próprio telegram_id pelo app (só o bot, depois do /vincular)
revoke update on public.perfis from authenticated;
grant update (nome) on public.perfis to authenticated;

-- Horários padrão (hora de Lisboa). funcao_url é preenchida pelo próprio bot no /setup.
update public.config
   set telegram = '{"manha": "07:30", "noite": "21:00"}'::jsonb || telegram
 where id = 1 and not (telegram ? 'manha');

-- Mensagens já enviadas (evita repetir aviso)
create table if not exists public.avisos_enviados (
  chave     text primary key,
  msg_id    bigint,
  criado_em timestamptz not null default now()
);
alter table public.avisos_enviados enable row level security;   -- sem políticas: só a função do bot (service role) usa

-- ---------- O bot age em nome do responsável ----------
-- Os gatilhos de confirmação usam auth.uid(); aqui ele passa a ser o pai que apertou o botão.
create or replace function public.bot_executar(p_quem uuid, p_acao text, p_id uuid, p_texto text default null)
returns text language plpgsql security definer set search_path = public as $$
declare
  reg public.registros_rotina;
begin
  if not exists (select 1 from public.perfis where id = p_quem and papel = 'responsavel') then
    return 'so_responsavel';
  end if;
  perform set_config('request.jwt.claims', json_build_object('sub', p_quem, 'role', 'authenticated')::text, true);

  if p_acao = 'aprovar_tarefa' then
    update public.tarefas set status = 'feita' where id = p_id and status = 'aguardando';
  elsif p_acao = 'aprovar_registro' then
    update public.registros_rotina set status = 'feita' where id = p_id and status = 'aguardando';
  elsif p_acao = 'devolver_tarefa' then
    update public.tarefas set status = 'a_fazer' where id = p_id and status = 'aguardando';
    if found then
      insert into public.comentarios (tarefa_id, texto, autor) values (p_id, 'Devolvida: ' || coalesce(p_texto, ''), p_quem);
    end if;
  elsif p_acao = 'devolver_registro' then
    select * into reg from public.registros_rotina where id = p_id and status = 'aguardando';
    if found then
      insert into public.comentarios (tarefa_id, dia, texto, autor) values (reg.tarefa_id, reg.dia, 'Devolvida: ' || coalesce(p_texto, ''), p_quem);
      delete from public.registros_rotina where id = p_id;
    end if;
  elsif p_acao in ('troca_aprovada', 'troca_recusada') then
    update public.trocas set status = replace(p_acao, 'troca_', '') where id = p_id and status = 'pedida';
  else
    return 'acao_invalida';
  end if;

  if not found then return 'ja_resolvida'; end if;
  return 'ok';
end $$;
revoke execute on function public.bot_executar(uuid, text, uuid, text) from public, anon, authenticated;
grant execute on function public.bot_executar(uuid, text, uuid, text) to service_role;

-- ---------- O banco avisa o bot ----------
create or replace function public.avisar_bot() returns trigger
language plpgsql security definer set search_path = public, extensions as $$
declare
  url text := (select telegram ->> 'funcao_url' from public.config where id = 1);
  vai boolean := false;
begin
  if url is null then return null; end if;
  if tg_table_name = 'registros_rotina' then
    vai := new.status = 'aguardando' and (tg_op = 'INSERT' or old.status <> 'aguardando');
  elsif tg_table_name = 'tarefas' then
    vai := (new.status = 'aguardando' and (tg_op = 'INSERT' or old.status <> 'aguardando'))
        or (new.nota is not null and (tg_op = 'INSERT' or new.nota is distinct from old.nota))
        or (new.conceito is not null and (tg_op = 'INSERT' or new.conceito is distinct from old.conceito));
  elsif tg_table_name = 'trocas' then
    vai := tg_op = 'INSERT' or new.status is distinct from old.status;
  elsif tg_table_name = 'pontos_mov' then
    vai := new.origem in ('sequencia', 'manual');
  end if;
  if vai then
    perform net.http_post(url := url,
      body := jsonb_build_object('evento', tg_table_name, 'id', new.id),
      headers := '{"Content-Type": "application/json"}'::jsonb);
  end if;
  return null;
end $$;

do $$
declare t text;
begin
  foreach t in array array['registros_rotina', 'tarefas', 'trocas', 'pontos_mov'] loop
    execute format('drop trigger if exists avisar_bot on public.%I', t);
    execute format('create trigger avisar_bot after insert or update on public.%I for each row execute function public.avisar_bot()', t);
  end loop;
end $$;

-- ---------- Relógio: resumo da manhã e lembrete da noite ----------
select cron.unschedule(jobid) from cron.job where jobname = 'bot-relogio';
select cron.schedule('bot-relogio', '*/15 * * * *', $cron$
  select net.http_post(url := telegram ->> 'funcao_url', body := '{"evento": "relogio"}'::jsonb,
                       headers := '{"Content-Type": "application/json"}'::jsonb)
    from public.config where id = 1 and telegram ? 'funcao_url'
$cron$);

-- O bot (Edge Function) usa a chave service_role: ela precisa de acesso às tabelas.
grant usage on schema public to service_role;
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
