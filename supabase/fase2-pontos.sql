-- =====================================================================
-- Fase 2 – pontos, recompensas e trocas
-- Rode depois do schema.sql. Pode rodar de novo sem estragar nada.
--
-- Regras:
--  • Pontos só entram (sem penalidade). Saem apenas quando uma troca é aprovada.
--  • Desmarcar uma tarefa/rotina feita por engano tira os pontos dela (é correção, não castigo).
--  • Os valores ficam em config.pontos e só o responsável muda (pela aba Pontos do app).
--  • Cada tarefa pode ter um valor próprio (tarefas.pontos), que também só o responsável define.
-- =====================================================================

-- ---------- Configuração (uma linha só) ----------
create table if not exists public.config (
  id       int primary key default 1 check (id = 1),
  pontos   jsonb not null default '{
    "rotina": 5, "avulsa": 10, "estudo": 10, "licao": 5, "trabalho": 15, "prova": 0, "avaliacao": 0,
    "seq_dias": 7, "seq_bonus": 20,
    "nota": [[17, 50], [14, 25], [10, 10]],
    "conceito": {"S": 10, "B": 25, "MB": 50}
  }'::jsonb,
  telegram jsonb not null default '{}'::jsonb      -- chat_id do grupo e horários dos avisos (o token NÃO fica aqui)
);
insert into public.config (id) values (1) on conflict (id) do nothing;

-- ---------- Extrato ----------
create table if not exists public.pontos_mov (
  id          uuid primary key default gen_random_uuid(),
  valor       int not null check (valor <> 0),
  origem      text not null check (origem in ('tarefa', 'rotina', 'sequencia', 'nota', 'troca', 'manual')),
  ref         text unique,                                              -- evita lançar duas vezes a mesma coisa
  tarefa_id   uuid references public.tarefas on delete set null,
  registro_id uuid references public.registros_rotina on delete set null, -- ver "desmarcar" abaixo
  troca_id    uuid,
  descricao   text,
  dia         date not null default (now() at time zone 'Europe/Lisbon')::date,
  criado_por  uuid references public.perfis default auth.uid(),
  criado_em   timestamptz not null default now()
);
create index if not exists pontos_mov_criado on public.pontos_mov (criado_em desc);

-- ---------- Catálogo de recompensas ----------
create table if not exists public.recompensas (
  id        uuid primary key default gen_random_uuid(),
  titulo    text not null,
  descricao text,
  custo     int not null check (custo > 0),
  ativa     boolean not null default true,
  criado_em timestamptz not null default now()
);

-- ---------- Pedidos de troca ----------
create table if not exists public.trocas (
  id            uuid primary key default gen_random_uuid(),
  recompensa_id uuid references public.recompensas on delete set null,
  titulo        text not null,
  custo         int not null check (custo > 0),
  status        text not null default 'pedida' check (status in ('pedida', 'aprovada', 'recusada', 'cancelada')),
  obs           text,
  pedido_por    uuid references public.perfis default auth.uid(),
  pedido_em     timestamptz not null default now(),
  decidido_por  uuid references public.perfis,
  decidido_em   timestamptz
);
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'pontos_mov_troca_fk') then
    alter table public.pontos_mov add constraint pontos_mov_troca_fk
      foreign key (troca_id) references public.trocas on delete cascade;
  end if;
end $$;

-- ---------- Funções de apoio ----------
create or replace function public.cfg_pontos() returns jsonb
language sql stable security definer set search_path = public as $$
  select pontos from public.config where id = 1
$$;

create or replace function public.saldo_pontos() returns int
language sql stable security definer set search_path = public as $$
  select coalesce(sum(valor), 0)::int from public.pontos_mov
$$;

-- Quanto vale concluir esta tarefa (valor próprio ou o padrão do tipo)
create or replace function public.valor_tarefa(t public.tarefas) returns int
language sql stable security definer set search_path = public as $$
  select coalesce(t.pontos, (public.cfg_pontos() ->> (
    case when t.tipo = 'escola' then coalesce(t.categoria, 'licao') else t.tipo end))::int, 0)
$$;

-- Dias seguidos cumpridos de uma rotina, contando para trás a partir de p_dia
create or replace function public.sequencia_rotina(p_tarefa uuid, p_dia date) returns int
language plpgsql stable security definer set search_path = public as $$
declare
  t public.tarefas;
  d date := p_dia;
  inicio date;
  n int := 0;
begin
  select * into t from public.tarefas where id = p_tarefa;
  if not found then return 0; end if;
  inicio := (t.criado_em at time zone 'Europe/Lisbon')::date;
  for i in 1..400 loop
    exit when d < inicio;
    if (t.ate is null or d <= t.ate)
       and (coalesce(cardinality(t.dias_semana), 0) = 0 or extract(dow from d)::int = any (t.dias_semana)) then
      if exists (select 1 from public.registros_rotina where tarefa_id = p_tarefa and dia = d and status = 'feita') then
        n := n + 1;
      else
        exit;
      end if;
    end if;
    d := d - 1;
  end loop;
  return n;
end $$;

-- Bônus de nota: maior faixa atingida (nota 0–20) ou valor do conceito
create or replace function public.bonus_nota(t public.tarefas) returns int
language plpgsql stable security definer set search_path = public as $$
declare
  c jsonb := public.cfg_pontos();
  faixa jsonb;
begin
  if t.categoria = 'avaliacao' and t.conceito is not null then
    return coalesce((c -> 'conceito' ->> t.conceito)::int, 0);
  end if;
  if t.categoria in ('prova', 'trabalho') and t.nota is not null then
    for faixa in select * from jsonb_array_elements(coalesce(c -> 'nota', '[]'::jsonb)) loop
      if t.nota >= (faixa ->> 0)::numeric then return (faixa ->> 1)::int; end if;
    end loop;
  end if;
  return 0;
end $$;

-- ---------- Só o responsável define o valor de uma tarefa ----------
create or replace function public.regra_pontos_tarefa() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not public.eh_responsavel() and auth.uid() is not null then
    if tg_op = 'INSERT' then new.pontos := null;
    elsif new.pontos is distinct from old.pontos then new.pontos := old.pontos;
    end if;
  end if;
  return new;
end $$;
drop trigger if exists regra_pontos_tarefa on public.tarefas;
create trigger regra_pontos_tarefa before insert or update on public.tarefas
  for each row execute function public.regra_pontos_tarefa();

-- ---------- Lançamentos automáticos: tarefas ----------
create or replace function public.pontos_tarefa() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v int;
  b int;
  ref_t text := 'tarefa:' || new.id;
  ref_n text := 'nota:' || new.id;
begin
  -- concluir
  if new.status = 'feita' and (tg_op = 'INSERT' or old.status <> 'feita') then
    v := public.valor_tarefa(new);
    if v > 0 then
      insert into public.pontos_mov (valor, origem, ref, tarefa_id, descricao, criado_por)
      values (v, 'tarefa', ref_t, new.id, new.titulo, coalesce(new.aprovada_por, new.concluida_por))
      on conflict (ref) do nothing;
    end if;
  elsif tg_op = 'UPDATE' and old.status = 'feita' and new.status <> 'feita' then
    delete from public.pontos_mov where ref = ref_t;   -- desfeita: era engano
  end if;

  -- nota / conceito
  if tg_op = 'INSERT' or new.nota is distinct from old.nota or new.conceito is distinct from old.conceito
     or new.categoria is distinct from old.categoria then
    b := public.bonus_nota(new);
    if b > 0 then
      insert into public.pontos_mov (valor, origem, ref, tarefa_id, descricao)
      values (b, 'nota', ref_n, new.id,
              'Bônus de ' || case when new.categoria = 'avaliacao' then 'avaliação ' || new.conceito
                                   else 'nota ' || replace(rtrim(rtrim(new.nota::text, '0'), '.'), '.', ',') end || ' · ' || new.titulo)
      on conflict (ref) do update set valor = excluded.valor, descricao = excluded.descricao;
    else
      delete from public.pontos_mov where ref = ref_n;
    end if;
  end if;
  return null;
end $$;
drop trigger if exists pontos_tarefa on public.tarefas;
create trigger pontos_tarefa after insert or update on public.tarefas
  for each row execute function public.pontos_tarefa();

-- ---------- Lançamentos automáticos: rotinas e sequência ----------
create or replace function public.pontos_registro() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  t public.tarefas;
  c jsonb := public.cfg_pontos();
  v int;
  n int;
  cada int := coalesce((c ->> 'seq_dias')::int, 0);
  bonus int := coalesce((c ->> 'seq_bonus')::int, 0);
begin
  if new.status <> 'feita' or (tg_op = 'UPDATE' and old.status = 'feita') then return null; end if;
  select * into t from public.tarefas where id = new.tarefa_id;
  v := public.valor_tarefa(t);
  if v > 0 then
    insert into public.pontos_mov (valor, origem, ref, tarefa_id, registro_id, descricao, dia, criado_por)
    values (v, 'rotina', 'rotina:' || new.id, t.id, new.id, t.titulo, new.dia, new.marcado_por)
    on conflict (ref) do nothing;
  end if;
  if cada > 0 and bonus > 0 then
    n := public.sequencia_rotina(t.id, new.dia);
    if n > 0 and n % cada = 0 then
      insert into public.pontos_mov (valor, origem, ref, tarefa_id, registro_id, descricao, dia)
      values (bonus, 'sequencia', 'seq:' || new.id, t.id, new.id, n || ' dias seguidos · ' || t.titulo, new.dia)
      on conflict (ref) do nothing;
    end if;
  end if;
  return null;
end $$;
drop trigger if exists pontos_registro on public.registros_rotina;
create trigger pontos_registro after insert or update on public.registros_rotina
  for each row execute function public.pontos_registro();

-- Desmarcar um dia (ou devolver) tira os pontos daquele dia.
-- Apagar a rotina inteira NÃO tira os pontos já ganhos (a rotina já não existe quando isto roda).
alter table public.pontos_mov drop constraint if exists pontos_mov_registro_id_fkey;
alter table public.pontos_mov add constraint pontos_mov_registro_id_fkey
  foreign key (registro_id) references public.registros_rotina on delete set null;

create or replace function public.desmarcar_registro() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from public.tarefas where id = old.tarefa_id) then
    delete from public.pontos_mov where registro_id = old.id;
  end if;
  return old;
end $$;
drop trigger if exists desmarcar_registro on public.registros_rotina;
create trigger desmarcar_registro before delete on public.registros_rotina
  for each row execute function public.desmarcar_registro();

-- ---------- Trocas ----------
create or replace function public.regra_troca() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  resp boolean := public.eh_responsavel();
  r public.recompensas;
  reservado int;
begin
  if tg_op = 'INSERT' then
    select * into r from public.recompensas where id = new.recompensa_id and ativa;
    if not found then raise exception 'Recompensa não encontrada'; end if;
    new.titulo := r.titulo; new.custo := r.custo; new.status := 'pedida';
    new.pedido_por := auth.uid(); new.pedido_em := now(); new.decidido_por := null; new.decidido_em := null;
    select coalesce(sum(custo), 0) into reservado from public.trocas where status = 'pedida';
    if public.saldo_pontos() - reservado < new.custo then
      raise exception 'Pontos insuficientes para esta troca';
    end if;
    return new;
  end if;
  -- UPDATE: título e custo não mudam depois do pedido
  new.titulo := old.titulo; new.custo := old.custo; new.recompensa_id := old.recompensa_id;
  new.pedido_por := old.pedido_por; new.pedido_em := old.pedido_em;
  if new.status is distinct from old.status then
    if not resp and not (old.status = 'pedida' and new.status = 'cancelada') then
      raise exception 'Só o responsável aprova ou recusa trocas';
    end if;
    if new.status = 'aprovada' and public.saldo_pontos() < new.custo then
      raise exception 'Saldo insuficiente para aprovar';
    end if;
    new.decidido_por := auth.uid(); new.decidido_em := now();
  end if;
  return new;
end $$;
drop trigger if exists regra_troca on public.trocas;
create trigger regra_troca before insert or update on public.trocas
  for each row execute function public.regra_troca();

create or replace function public.pontos_troca() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'aprovada' and old.status <> 'aprovada' then
    insert into public.pontos_mov (valor, origem, ref, troca_id, descricao)
    values (-new.custo, 'troca', 'troca:' || new.id, new.id, 'Troca: ' || new.titulo)
    on conflict (ref) do nothing;
  elsif old.status = 'aprovada' and new.status <> 'aprovada' then
    delete from public.pontos_mov where ref = 'troca:' || new.id;
  end if;
  return null;
end $$;
drop trigger if exists pontos_troca on public.trocas;
create trigger pontos_troca after update on public.trocas
  for each row execute function public.pontos_troca();

-- ---------- Segurança ----------
alter table public.config      enable row level security;
alter table public.pontos_mov  enable row level security;
alter table public.recompensas enable row level security;
alter table public.trocas      enable row level security;

drop policy if exists membros_leem on public.config;
create policy membros_leem on public.config for select to authenticated using (public.eh_membro());
drop policy if exists responsavel_muda on public.config;
create policy responsavel_muda on public.config for update to authenticated
  using (public.eh_responsavel()) with check (public.eh_responsavel());

drop policy if exists membros_leem on public.pontos_mov;
create policy membros_leem on public.pontos_mov for select to authenticated using (public.eh_membro());
-- Lançamento manual: só o responsável, só bônus (valor positivo)
drop policy if exists responsavel_bonus on public.pontos_mov;
create policy responsavel_bonus on public.pontos_mov for insert to authenticated
  with check (public.eh_responsavel() and origem = 'manual' and valor > 0 and ref is null);
drop policy if exists responsavel_apaga_bonus on public.pontos_mov;
create policy responsavel_apaga_bonus on public.pontos_mov for delete to authenticated
  using (public.eh_responsavel() and origem = 'manual');

drop policy if exists membros_leem on public.recompensas;
create policy membros_leem on public.recompensas for select to authenticated using (public.eh_membro());
drop policy if exists responsavel_edita on public.recompensas;
create policy responsavel_edita on public.recompensas for all to authenticated
  using (public.eh_responsavel()) with check (public.eh_responsavel());

drop policy if exists membros on public.trocas;
create policy membros on public.trocas for select to authenticated using (public.eh_membro());
drop policy if exists membros_pedem on public.trocas;
create policy membros_pedem on public.trocas for insert to authenticated with check (public.eh_membro());
drop policy if exists membros_mudam on public.trocas;
create policy membros_mudam on public.trocas for update to authenticated
  using (public.eh_membro()) with check (public.eh_membro());

grant select, update on public.config to authenticated;
grant select, insert, delete on public.pontos_mov to authenticated;
grant select, insert, update, delete on public.recompensas to authenticated;
grant select, insert, update on public.trocas to authenticated;
grant execute on function public.saldo_pontos(), public.cfg_pontos() to authenticated;

-- ---------- Tempo real ----------
do $$
declare t text;
begin
  foreach t in array array['config', 'pontos_mov', 'recompensas', 'trocas'] loop
    if not exists (select 1 from pg_publication_tables
                   where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

-- ---------- Recompensas de exemplo (só se o catálogo estiver vazio; o responsável edita no app) ----------
insert into public.recompensas (titulo, custo)
select * from (values
  ('30 min extra de videojogo', 50),
  ('Escolher o jantar de sábado', 80),
  ('Saída com os amigos (com boleia)', 150),
  ('10 € para gastar', 300)) v(titulo, custo)
where not exists (select 1 from public.recompensas);
