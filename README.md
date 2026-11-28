# Ficha Fácil — API

API do Ficha Fácil: backoffice (cadastros, relatórios, conciliação) e sincronização dos aparelhos de caixa e balcão.
Node.js + Express 5 + PostgreSQL. A especificação do produto está em [`../docs/ESPECIFICACAO.md`](../docs/ESPECIFICACAO.md).

## Requisitos

- Node.js 20.19 ou mais novo
- PostgreSQL 14 ou mais novo (só para rodar a API; os testes sobem um PostgreSQL próprio)

## Começando

```bash
npm install
cp .env.example .env          # ajuste DATABASE_URL e JWT_SECRET
npm run migrate               # cria as tabelas
npm run criar-admin -- "Comissão do Carnaval" "Julio" julio@exemplo.com "uma-senha-forte"
npm run dev                   # http://localhost:3000/health
```

Para testar o app sem cadastrar nada à mão: `npm run seed:demo`. Ele cria o evento **Festa Demo** (Lanches, Bebidas e Doces),
os operadores Ana (1111), Caio (2222) e a supervisora Bia (9999), os caixas 1 e 2 e os balcões 11 e 12, e imprime os códigos
de pareamento. O login do backoffice da demo é `demo@fichafacil.com.br` / `demo1234`.

| Comando | O que faz |
|---|---|
| `npm run dev` | API com recarga automática |
| `npm start` | API em produção |
| `npm run migrate` | Aplica as migrações pendentes de `migrations/` |
| `npm run migrate:fresh [-- --seed]` | **Apaga todas as tabelas** do banco do `DATABASE_URL` e aplica as migrações do zero (como o `migrate:fresh` do Laravel). `--seed` cria a demo em seguida. Com `NODE_ENV=production` só roda com `--force` |
| `npm run criar-admin -- <organização> <nome> <e-mail> <senha>` | Cria a organização e o primeiro administrador |
| `npm run seed:demo [-- <minutos>]` | Cria uma demo pronta para testar o app (evento ativo, cardápio, operadores, 2 caixas e 2 balcões) e mostra os códigos de pareamento. Rodar de novo só renova os códigos (padrão: 60 minutos) |
| `npm run confirmar-pagamento [-- <id ou txid>]` | Lista as compras em aberto ou confirma um Pix recebido (o evento recebe os caixas e dias) |
| `npm run preco [-- <valor> [mínimo] [máx. dias]]` | Mostra ou altera o preço do caixa-dia (compras já criadas mantêm o valor) |
| `npm test` | Roda os testes |
| `npm run coverage` | Roda os testes com cobertura (exige 100%; relatório HTML em `coverage/`) |

## Testes

Os testes são de integração: sobem a API com supertest e usam um **PostgreSQL de verdade**. Por padrão,
o `embedded-postgres` baixa e inicia um PostgreSQL temporário (Windows, macOS ou Linux), sem nada a instalar.
Para usar um banco seu, defina `TEST_DATABASE_URL` (o nome do banco precisa conter `test`, porque o esquema é
recriado a cada execução).

A cobertura exigida é de **100%** em linhas, ramos, funções e instruções. Ficam fora da conta só os pontos de
entrada `src/server.js` e `src/scripts/*`, que apenas chamam `createApp`, `migrate` e `criarAdmin` (estes, testados).

## Estrutura

```
migrations/          SQL das migrações, aplicadas em ordem
src/
  app.js             monta o Express (createApp)
  server.js          sobe o servidor
  config.js          variáveis de ambiente
  db.js              pool do PostgreSQL e transações
  migrate.js         executor de migrações
  errors.js          erros HTTP e tradução de erros do banco
  validate.js        validação com zod (mensagens em pt-BR)
  middleware/auth.js JWT do backoffice e token dos aparelhos
  lib/               código da ficha e QR, auditoria, CSV, rate limit, perfis, e-mails (mailer)
  routes/            rotas (auth, usuarios, eventos, catalogo, operadores, aparelhos, relatorios, app)
  services/          sync dos aparelhos, criação do admin, contas (códigos por e-mail e sessão)
  scripts/           migrate e criar-admin (linha de comando)
test/                testes (vitest + supertest)
```

## Autenticação

- **Painel do cliente:** cadastro público com e-mail verificado (`POST /auth/cadastro` → código de 6 dígitos por e-mail →
  `POST /auth/verificar-conta`). `POST /auth/login` devolve um JWT; envie `Authorization: Bearer <token>`.
  Trocar a senha (`/auth/redefinir-senha`) invalida os tokens emitidos antes.
- **Perfis:** `administrador` (tudo), `conferencia` (consulta tudo, registra conciliações e resolve alertas) e
  `leitura` (só consulta, sem auditoria). Usuários e convites: só administrador. Regras em `src/lib/perfis.js`.
- **Organização bloqueada** (`organizacoes.bloqueada`): login, painel e aparelhos respondem 403.
- **E-mails:** SMTP configurado por `SMTP_*` (Hostinger: `smtp.hostinger.com`, porta 465). Sem `SMTP_HOST`, a mensagem
  é mostrada no console da API (bom para desenvolvimento). Códigos valem 15 minutos e aceitam 5 tentativas; convites, 7 dias.
- **Aparelhos:** o backoffice gera um código de 6 dígitos (`POST /aparelhos/:id/codigo-pareamento`, vale 10 minutos);
  o app troca o código por um token em `POST /app/parear` e passa a usar `Authorization: Bearer <token>` nas rotas `/app/*`.
  Revogar o aparelho invalida o token na hora.

Valores em dinheiro são sempre **centavos** (inteiros). Datas em ISO 8601 com fuso.

## Rotas

### Backoffice (JWT)

| Método | Rota | |
|---|---|---|
| POST | `/auth/cadastro` | Público. `{ organizacao, nome, email, senha }` cria a organização e o administrador e envia o código |
| POST | `/auth/verificar-conta` | Público. `{ email, codigo }` ativa a conta e devolve a sessão |
| POST | `/auth/reenviar-codigo` | Público. `{ email }` → 204 sempre |
| POST | `/auth/login` | Público. 403 com `detalhes.motivo` = `conta_nao_verificada` ou `organizacao_bloqueada` |
| POST | `/auth/esqueci-senha` · `/auth/redefinir-senha` | Público. `{ email }` → 204 sempre · `{ email, codigo, senha }` |
| GET | `/auth/convites/:token` | Público. Dados do convite para a tela de aceite |
| POST | `/auth/convites/:token/aceitar` | Público. `{ senha, nome? }` cria o usuário e devolve a sessão |
| GET | `/auth/me` | Usuário logado (com `perfil` e organização) |
| GET | `/usuarios` | Usuários da organização |
| PUT | `/usuarios/:id` | `{ perfil?, ativo? }` (não vale para si mesmo) |
| GET, POST | `/usuarios/convites` | Pendentes · `{ email, nome, perfil }` envia o convite (reconvidar substitui o pendente) |
| DELETE | `/usuarios/convites/:id` | Cancela o convite |
| GET | `/precos` | Preço em vigor: `valor_caixa_dia_centavos`, `minimo_centavos`, `max_dias` |
| GET, POST | `/eventos/:id/compras` | Compras do evento · `{ caixas }` cria a cobrança por Pix (cobra só os caixas-dia que faltam; substitui a pendente). Cobrança em aberto traz `pix: { chave, tipo, recebedor, instrucoes }` (variáveis `BILLING_PIX_*`) |
| POST | `/compras/:id/ja-paguei` · `/cancelar` | `{ comprovante? }` avisa que pagou (e manda e-mail para `OWNER_EMAIL`) · cancela a compra em aberto |
| GET, POST | `/eventos` | Listar, criar (nasce em `rascunho`) |
| GET, PUT, DELETE | `/eventos/:id` | Excluir só em rascunho |
| POST | `/eventos/:id/ativar` · `/encerrar` | Ciclo `rascunho → ativo → encerrado`. Ativar exige os caixas-dia pagos para todos os dias (409 `sem_compra`/`sem_datas`) |
| POST | `/eventos/:id/nova-chave` | Nova chave do QR (a anterior continua valendo) |
| POST | `/eventos/:id/copiar-catalogo` | `{ origem_id }` copia setores e itens |
| GET, POST | `/eventos/:id/setores` | |
| PUT, DELETE | `/setores/:id` | Prefixo e tipo só mudam em rascunho; `modo_padrao` (`unica` ou `individual`) diz como as fichas do setor saem por padrão |
| GET | `/eventos/:id/itens` | |
| POST | `/setores/:id/itens` | |
| PUT, DELETE | `/itens/:id` | Mudança de preço vai para a auditoria |
| GET, POST | `/operadores` | PIN de 4 a 6 dígitos |
| PUT, DELETE | `/operadores/:id` | |
| GET, POST | `/eventos/:id/aparelhos` | Caixas não passam dos pagos (409 `limite_caixas`); balcões são livres |
| PUT, DELETE | `/aparelhos/:id` | |
| POST | `/aparelhos/:id/codigo-pareamento` · `/revogar` | |
| GET | `/eventos/:id/painel` | Totais ao vivo |
| GET | `/eventos/:id/relatorios/{itens,pagamentos,horas,caixas,fichas,reimpressoes}` | Filtros `de`, `ate`, `aparelho_id`, `setor_id`; `?formato=csv` |
| GET | `/eventos/:id/sessoes-caixa` | Abertura, movimentos, esperado × informado × diferença |
| GET, POST | `/eventos/:id/conciliacoes` | Pix/débito/crédito: registrado × conferido |
| GET | `/eventos/:id/alertas` | `?resolvido=true\|false` |
| PATCH | `/alertas/:id` | `{ resolvido }` |
| GET | `/auditoria` | `?evento_id`, `antes`, `limite` |

### App de operação (token do aparelho)

| Método | Rota | |
|---|---|---|
| POST | `/app/parear` | `{ codigo }` → `{ token, aparelho, evento }` |
| GET | `/app/catalogo` | Evento, chaves do QR, setores, itens ativos, operadores (hash do PIN) e `ultimos` (último sequencial de ficha por setor e último número de venda do aparelho) |
| POST | `/app/sync/push` | Lote de `sessoes`, `movimentos`, `vendas`, `cancelamentos`, `reimpressoes`, `baixas` |
| GET | `/app/sync/pull?desde=<cursor>` | Baixas e cancelamentos feitos por outros aparelhos |

### Como o push funciona

- Cada registro é gravado na sua própria transação. A resposta diz o que foi aceito e o que foi recusado (com o motivo):
  `{ aceitos: { vendas: [ids], ... }, rejeitados: [{ tipo, id, erro }] }`. O app tira da fila só o que foi aceito.
- **Idempotente:** reenviar um registro já aceito não duplica nada e volta como aceito.
- A API confere cada venda: total × itens, pagamentos × total, troco e as fichas. Cada ficha leva um ou mais itens
  da venda (`itens: [{ venda_item_id, quantidade }]`), **todos do mesmo setor**; a soma das fichas tem que fechar a
  quantidade de cada item, o valor da ficha tem que bater, o canhoto só existe (e é obrigatório) nos setores de preparo,
  e o código segue `<setor><caixa>-<sequencial>`. A divisão (ficha única ou uma por unidade) é escolha do app.
- **Baixas** chegam pelo código da ficha (o balcão pode baixar antes de o caixa sincronizar). Se dois balcões baixarem
  a mesma ficha, vale a baixa mais antiga e é criado um alerta `baixa_duplicada`.
- Cancelar uma venda que já teve ficha baixada gera o alerta `cancelamento_apos_baixa`.
- Lotes atrasados são aceitos mesmo depois de o evento ser encerrado; evento em rascunho recusa o push.

`src/lib/ficha.js` tem a implementação de referência do código da ficha e do QR assinado (`buildQr`/`verifyQr`),
para o app usar a mesma regra.
