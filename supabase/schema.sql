-- =====================================================================
-- Painel do dia – banco no Supabase
-- Rode este arquivo inteiro uma vez em: Supabase → SQL Editor → New query.
-- Depois rode o bloco "LIBERAR OS DOIS E-MAILS" no fim, com os e-mails de vocês.
-- =====================================================================

create extension if not exists pgcrypto;

-- ---------- Quem pode entrar ----------
create table if not exists public.permitidos (
  email text primary key,
  nome  text not null,
  papel text not null check (papel in ('responsavel', 'filho'))
);

create table if not exists public.perfis (
  id          uuid primary key references auth.users on delete cascade,
  email       text not null unique,
  nome        text not null,
  papel       text not null check (papel in ('responsavel', 'filho')),
  telegram_id bigint,
  criado_em   timestamptz not null default now()
);

-- Ao entrar pela primeira vez com o Google, cria o perfil.
-- E-mail fora da lista "permitidos" é recusado (o cadastro falha).
create or replace function public.ao_criar_usuario() returns trigger
language plpgsql security definer set search_path = public as $$
declare p public.permitidos;
begin
  select * into p from public.permitidos where lower(email) = lower(new.email);
  if not found then
    raise exception 'E-mail não liberado para este app';
  end if;
  insert into public.perfis (id, email, nome, papel) values (new.id, new.email, p.nome, p.papel);
  return new;
end $$;

drop trigger if exists ao_criar_usuario on auth.users;
create trigger ao_criar_usuario after insert on auth.users
  for each row execute function public.ao_criar_usuario();

create or replace function public.eh_membro() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.perfis where id = auth.uid())
$$;

create or replace function public.eh_responsavel() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.perfis where id = auth.uid() and papel = 'responsavel')
$$;

-- ---------- Matérias ----------
create table if not exists public.materias (
  id   uuid primary key default gen_random_uuid(),
  nome text not null unique,
  cor  text not null default '#6366f1'
);

-- ---------- Tarefas (rotina, escola, avulsa) ----------
create table if not exists public.tarefas (
  id                  uuid primary key default gen_random_uuid(),
  tipo                text not null check (tipo in ('rotina', 'escola', 'avulsa')),
  categoria           text check (categoria in ('prova', 'trabalho', 'licao', 'estudo')),
  titulo              text not null,
  descricao           text,
  status              text not null default 'a_fazer'
                      check (status in ('a_fazer', 'fazendo', 'aguardando', 'feita')),
  prazo               date,
  materia_id          uuid references public.materias on delete set null,
  prova_id            uuid references public.tarefas on delete cascade,   -- sessão de estudo → prova
  duracao_min         int check (duracao_min > 0),
  dias_semana         int[],                                              -- rotina: 0 = domingo … 6 = sábado
  ativa               boolean not null default true,
  precisa_confirmacao boolean not null default false,
  nota                numeric(4,1) check (nota between 0 and 20),
  pontos              int,                                                -- fase 2
  criado_por          uuid references public.perfis default auth.uid(),
  criado_em           timestamptz not null default now(),
  concluida_em        timestamptz,
  concluida_por       uuid references public.perfis,
  aprovada_por        uuid references public.perfis
);
create index if not exists tarefas_prazo on public.tarefas (prazo);
create index if not exists tarefas_prova on public.tarefas (prova_id);

-- Cada dia cumprido de uma rotina
create table if not exists public.registros_rotina (
  id           uuid primary key default gen_random_uuid(),
  tarefa_id    uuid not null references public.tarefas on delete cascade,
  dia          date not null,
  status       text not null default 'feita' check (status in ('aguardando', 'feita')),
  marcado_por  uuid references public.perfis default auth.uid(),
  marcado_em   timestamptz not null default now(),
  aprovado_por uuid references public.perfis,
  unique (tarefa_id, dia)
);

create table if not exists public.comentarios (
  id         uuid primary key default gen_random_uuid(),
  tarefa_id  uuid not null references public.tarefas on delete cascade,
  dia        date,                                   -- preenchido quando o comentário é sobre um dia da rotina
  autor      uuid references public.perfis default auth.uid(),
  texto      text not null,
  criado_em  timestamptz not null default now()
);
create index if not exists comentarios_tarefa on public.comentarios (tarefa_id);

-- Avaliação por conceito (F/I/S/B/MB) e data final de rotina
alter table public.tarefas add column if not exists conceito text check (conceito in ('F', 'I', 'S', 'B', 'MB'));
alter table public.tarefas add column if not exists ate date;
alter table public.tarefas drop constraint if exists tarefas_categoria_check;
alter table public.tarefas add constraint tarefas_categoria_check
  check (categoria in ('prova', 'trabalho', 'licao', 'estudo', 'avaliacao'));

-- ---------- Regras de confirmação ----------
-- Tarefa com "precisa de confirmação": quando o filho marca como feita, vai para "aguardando".
-- Só o responsável leva de "aguardando" para "feita" e só ele liga/desliga a confirmação.
create or replace function public.regra_tarefa() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  resp  boolean := public.eh_responsavel();
  antes text := case when tg_op = 'UPDATE' then old.status else 'a_fazer' end;
begin
  if tg_op = 'UPDATE' and new.precisa_confirmacao is distinct from old.precisa_confirmacao and not resp then
    new.precisa_confirmacao := old.precisa_confirmacao;
  end if;
  if not new.precisa_confirmacao and new.status = 'aguardando' then
    new.status := 'feita';
  end if;
  if new.precisa_confirmacao and new.status = 'feita' and antes <> 'feita' and not resp then
    new.status := 'aguardando';
  end if;
  if new.status in ('feita', 'aguardando') and antes not in ('feita', 'aguardando') then
    new.concluida_em := now();
    new.concluida_por := auth.uid();
  end if;
  if new.status = 'feita' and new.precisa_confirmacao and antes <> 'feita' and resp then
    new.aprovada_por := auth.uid();
  end if;
  if new.status in ('a_fazer', 'fazendo') then
    new.concluida_em := null; new.concluida_por := null; new.aprovada_por := null;
  end if;
  return new;
end $$;

drop trigger if exists regra_tarefa on public.tarefas;
create trigger regra_tarefa before insert or update on public.tarefas
  for each row execute function public.regra_tarefa();

create or replace function public.regra_registro() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  resp boolean := public.eh_responsavel();
  conf boolean;
  antes text := case when tg_op = 'UPDATE' then old.status else null end;
begin
  select precisa_confirmacao into conf from public.tarefas where id = new.tarefa_id;
  if not coalesce(conf, false) then
    new.status := 'feita';
  elsif new.status = 'feita' and antes is distinct from 'feita' then
    if resp then new.aprovado_por := auth.uid(); else new.status := 'aguardando'; end if;
  end if;
  return new;
end $$;

drop trigger if exists regra_registro on public.registros_rotina;
create trigger regra_registro before insert or update on public.registros_rotina
  for each row execute function public.regra_registro();

-- ---------- Segurança: só vocês dois leem e escrevem ----------
alter table public.permitidos       enable row level security;
alter table public.perfis           enable row level security;
alter table public.materias         enable row level security;
alter table public.tarefas          enable row level security;
alter table public.registros_rotina enable row level security;
alter table public.comentarios      enable row level security;

drop policy if exists responsavel_ve on public.permitidos;
create policy responsavel_ve on public.permitidos for select to authenticated using (public.eh_responsavel());

drop policy if exists membros_leem on public.perfis;
create policy membros_leem on public.perfis for select to authenticated using (public.eh_membro());
drop policy if exists edita_o_proprio on public.perfis;
create policy edita_o_proprio on public.perfis for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid() and papel = (select papel from public.perfis where id = auth.uid()));

do $$
declare t text;
begin
  foreach t in array array['materias', 'tarefas', 'registros_rotina', 'comentarios'] loop
    execute format('drop policy if exists membros on public.%I', t);
    execute format('create policy membros on public.%I for all to authenticated using (public.eh_membro()) with check (public.eh_membro())', t);
  end loop;
end $$;

-- Permissões de tabela para quem está logado (projetos novos do Supabase não dão sozinhos).
-- As políticas acima continuam valendo: só os dois perfis enxergam e mudam os dados.
grant usage on schema public to authenticated;
grant select, insert, update, delete on public.materias, public.tarefas, public.registros_rotina, public.comentarios to authenticated;
grant select, update on public.perfis to authenticated;
grant select on public.permitidos to authenticated;
grant execute on function public.eh_membro(), public.eh_responsavel() to authenticated;

-- ---------- Tempo real: o que um muda aparece na hora para o outro ----------
do $$
declare t text;
begin
  foreach t in array array['materias', 'tarefas', 'registros_rotina', 'comentarios'] loop
    if not exists (select 1 from pg_publication_tables
                   where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

-- =====================================================================
-- LIBERAR OS DOIS E-MAILS (troque pelos e-mails Google de vocês e rode)
-- =====================================================================
-- insert into public.permitidos (email, nome, papel) values
--   ('seu.email@gmail.com',   'Pai',   'responsavel'),
--   ('email.dele@gmail.com',  'Nome dele', 'filho');
