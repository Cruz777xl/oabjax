# OAB REVOADARJ S6

## Visão Geral
- Site institucional leve e responsivo em HTML, CSS e JavaScript puro.
- Login exclusivo via Discord (OAuth2) com backend serverless.
- Painel administrativo para aprovações, permissões e configuração de webhooks.
- Envio de solicitações jurídicas para Discord via webhooks com proteções básicas.

## Estrutura
- `index.html`, `admin.html`
- `styles/` base.css, theme.css, components.css, animations.css
- `scripts/` auth.js, admin.js, webhooks.js, ui.js, toast.js
- `api/` funções serverless (OAuth, sessão, admin, webhooks)

## Variáveis de Ambiente
- `DISCORD_CLIENT_ID`
- `DISCORD_CLIENT_SECRET`
- `DISCORD_REDIRECT_URI` (ex.: `https://seu-dominio.vercel.app/api/auth/discord/callback`)
- `ADMIN_DISCORD_IDS` (IDs de Discord de admins, separados por vírgula)
- `KV_REST_API_URL` (Vercel KV / Upstash)
- `KV_REST_API_TOKEN` (Vercel KV / Upstash)

## Configuração do Discord
1. Crie um aplicativo em https://discord.com/developers/applications.
2. Em OAuth2, adicione o Redirect URI: `https://seu-dominio.vercel.app/api/auth/discord/callback`.
3. Copie `Client ID` e `Client Secret` para as variáveis de ambiente.
4. Scope utilizado: `identify`.

## Deploy (Vercel)
1. Instale e configure Vercel CLI ou conecte o repositório ao Vercel.
2. Defina as variáveis de ambiente no projeto (Dashboard → Settings → Environment Variables).
3. Faça o deploy. As rotas serverless estarão em `/api/...`.
4. Acesse `/admin.html` para gerenciar usuários, permissões e webhooks.

## Webhooks Discord
- Configure as URLs dos webhooks no painel admin (uma por botão).
- Payload enviado: `content` com nome do usuário, ID, tipo e timestamp ISO.
- Proteções: rate limiting por usuário/botão (5/min), validação de sessão e permissões.

## Estados de Usuário
- `pending`: usuário aguarda aprovação; botões ocultos.
- `approved`: usuário vê painel e botões permitidos.
- `denied`: acesso negado; sem botões.

## Segurança
- Sessão via cookie HttpOnly `sid` com validação no servidor.
- Nenhum segredo exposto no cliente.
- SameSite=Lax e Secure para cookies.

## Observações
- Para listar usuários e logs, a aplicação mantém índices em KV: `users:index` e `logs:index`.
- Ícones podem ser adicionados como SVG inline no futuro mantendo leveza.
