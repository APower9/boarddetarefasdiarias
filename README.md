# Painel do dia

Rotinas, provas, trabalhos e tarefas da casa, acompanhados juntos por pai e filho, cada um no seu celular.

- **Hoje**: rotinas do dia (com sequência de dias 🔥), estudo do dia, atrasadas, o que vence hoje e amanhã, provas das próximas 2 semanas e provas que ainda precisam de nota.
- **Quadro**: tarefas da escola e avulsas por status (A fazer, Fazendo, Aguardando, Feita). No computador dá para arrastar os cartões.
- **Agenda**: calendário do mês com provas, trabalhos, lições, sessões de estudo e tarefas avulsas.
- **Notas**: média e evolução por matéria (escala de 0 a 20).
- **Mais**: rotinas, matérias, conta e instalação do app.

Regras:
- Tarefa com **"precisa de confirmação"**: quando o filho marca como feita, ela vai para *Aguardando* e só o responsável aprova ou devolve (com um comentário). Só o responsável liga ou desliga a confirmação de uma tarefa que já existe. As regras ficam no banco, não só na tela.
- Ao criar uma **prova**, o app sugere sessões de estudo nos dias anteriores (padrão: 3 × 45 min, editáveis).
- Ao preencher a nota de uma prova, ela vai para *Feita*.

## Rodar no computador

O app é só HTML, CSS e JavaScript, sem compilação. Precisa de um servidor simples, porque módulos JS não funcionam abrindo o arquivo direto:

```
python -m http.server 8000
```

Depois abra `http://localhost:8000`. Com o `config.js` vazio, o app abre em **modo demonstração**, com dados de exemplo salvos só no navegador. Em **Mais → Ver como Filho/Pai** você troca de papel para testar a confirmação.

## Colocar no ar (uma vez)

### 1. Supabase (banco e login)
1. Crie um projeto em https://supabase.com (região *South America (São Paulo)*).
2. **SQL Editor → New query**: cole todo o `supabase/schema.sql` e rode.
3. No fim do arquivo, troque os e-mails no bloco **LIBERAR OS DOIS E-MAILS**, tire os `--` e rode só esse trecho.
4. **Project Settings → API**: copie a *Project URL* e a chave *anon public* para o `config.js`.

### 2. Login com Google
1. Em https://console.cloud.google.com crie um projeto, vá em **APIs e serviços → Tela de consentimento OAuth** (tipo *Externo*, adicione os dois e-mails como usuários de teste).
2. **Credenciais → Criar credenciais → ID do cliente OAuth → Aplicativo da Web**. Em *URIs de redirecionamento autorizados*, coloque o que o Supabase mostra em **Authentication → Providers → Google** (algo como `https://xxxx.supabase.co/auth/v1/callback`).
3. Cole o *Client ID* e o *Client Secret* no Supabase, em **Authentication → Providers → Google**, e ative.
4. No Supabase, em **Authentication → URL Configuration**, coloque o endereço do GitHub Pages (passo 3) em *Site URL* e em *Redirect URLs*, e também `http://localhost:8000` para testar no computador.

### 3. GitHub Pages
1. Envie este repositório para o seu GitHub.
2. **Settings → Pages → Build and deployment**: *Deploy from a branch*, branch `main`, pasta `/ (root)`.
3. O endereço fica `https://SEU-USUARIO.github.io/NOME-DO-REPOSITORIO/`.

### 4. Instalar nos celulares
Abra o endereço no celular e entre com o Google.
- **Android (Chrome)**: menu ⋮ → *Adicionar à tela inicial* (ou **Mais → Instalar o app**).
- **iPhone (Safari)**: Compartilhar → *Adicionar à Tela de Início*.

## Estrutura

```
index.html             página
app.js                 o app inteiro (telas, regras, acesso ao Supabase e modo demonstração)
app.css                estilos (claro e escuro)
config.js              endereço e chave pública do Supabase, nome do app
sw.js                  service worker (abre rápido e funciona com internet ruim)
manifest.webmanifest   dados para instalar como app
icones/                ícones do app
supabase/schema.sql    tabelas, regras de confirmação, segurança (RLS) e tempo real
supabase/fase2-pontos.sql    pontos, recompensas, trocas e os gatilhos que lançam os pontos
supabase/fase2-telegram.sql  vínculo do Telegram, avisos do banco para o bot e relógio (pg_cron)
supabase/functions/bot/      o bot do Telegram (Supabase Edge Function)
```

## Pontos

- Cada tarefa ou rotina concluída (ou aprovada, se precisar de confirmação) vale 1 ponto.
- Bônus de sequência (a cada N dias seguidos de uma rotina) e de nota de teste (0 a 20). Avaliação por conceito não dá bônus.
- Troca: cada 100 pontos valem 5 €.
- Nunca se perde pontos; eles só saem numa troca aprovada. Desmarcar algo feito por engano tira os pontos daquilo.
- O responsável muda os valores na aba **Pontos → Valores dos pontos** e pode dar um valor próprio a uma tarefa.

## Bot do Telegram (uma vez)

A função `bot` e o banco já estão prontos no Supabase. Falta:

1. No Telegram, fale com **@BotFather** → `/newbot` → escolha nome e usuário. Ele devolve um **token**.
2. No Supabase: **Edge Functions → Secrets → Add new secret**: nome `TELEGRAM_TOKEN`, valor = o token. Salve.
3. Abra no navegador `https://iajumkyehftpmhahonip.supabase.co/functions/v1/bot?setup=1`
   (liga o bot ao Supabase; deve mostrar `"webhook": true` e o nome do bot).
4. Crie um grupo no Telegram com vocês dois e adicione o bot.
5. No app, **Mais → Telegram → Gerar código**, e mande no grupo `/vincular CÓDIGO`.
   Primeiro o responsável (isso define o grupo), depois o filho, cada um no seu celular.

Avisos: resumo às 07:30, lembrete às 21:00 (só se houver algo pendente) e resumo da semana no domingo às 19:00, hora de Lisboa.
Comandos no grupo: `/hoje`, `/provas`, `/saldo`, `/semana`, `/ajuda`.
Os botões **Aprovar/Devolver/Recusar** só funcionam para o responsável.

Para republicar a função depois de mudar o código: cole `supabase/functions/bot/index.ts` em
Edge Functions → bot → Code → Deploy (a verificação de JWT fica **desligada**).

## Próximas fases

- **Fase 3**: comunicados da escola (PDF, imagem, docx) lidos pelo Claude Code, com as provas e trabalhos sugeridos e aprovados no app.
