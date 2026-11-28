-- Ficha Fácil — esquema inicial
-- Valores monetários em centavos (integer). IDs criados no aparelho são UUID gerados lá (sem DEFAULT).

CREATE TABLE organizacoes (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nome        text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE usuarios (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organizacao_id  uuid NOT NULL REFERENCES organizacoes ON DELETE CASCADE,
  nome            text NOT NULL,
  email           text NOT NULL UNIQUE,
  senha_hash      text NOT NULL,
  ativo           boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE eventos (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organizacao_id       uuid NOT NULL REFERENCES organizacoes ON DELETE CASCADE,
  nome                 text NOT NULL,
  nome_curto           text NOT NULL,
  codigo               text NOT NULL UNIQUE,
  inicio               timestamptz,
  fim                  timestamptz,
  qr_ativo             boolean NOT NULL DEFAULT true,
  chave_hmac           text NOT NULL,
  chave_hmac_anterior  text,
  status               text NOT NULL DEFAULT 'rascunho' CHECK (status IN ('rascunho', 'ativo', 'encerrado')),
  catalogo_versao      integer NOT NULL DEFAULT 1,
  created_at           timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE setores (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  evento_id  uuid NOT NULL REFERENCES eventos ON DELETE CASCADE,
  nome       text NOT NULL,
  prefixo    text NOT NULL CHECK (prefixo ~ '^[A-Z]$'),
  tipo       text NOT NULL CHECK (tipo IN ('preparo', 'pronta_entrega')),
  ordem      integer NOT NULL DEFAULT 0,
  UNIQUE (evento_id, prefixo)
);

CREATE TABLE itens (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  evento_id       uuid NOT NULL REFERENCES eventos ON DELETE CASCADE,
  setor_id        uuid NOT NULL REFERENCES setores ON DELETE CASCADE,
  nome            text NOT NULL,
  nome_impressao  text NOT NULL,
  codigo          text NOT NULL,
  preco_centavos  integer NOT NULL CHECK (preco_centavos >= 0),
  modo_padrao     text NOT NULL DEFAULT 'individual' CHECK (modo_padrao IN ('individual', 'unica')),
  ativo           boolean NOT NULL DEFAULT true,
  ordem           integer NOT NULL DEFAULT 0,
  UNIQUE (evento_id, codigo)
);

CREATE TABLE operadores (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organizacao_id  uuid NOT NULL REFERENCES organizacoes ON DELETE CASCADE,
  nome            text NOT NULL,
  pin_hash        text NOT NULL,
  papel           text NOT NULL CHECK (papel IN ('operador', 'supervisor')),
  ativo           boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE aparelhos (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  evento_id          uuid NOT NULL REFERENCES eventos ON DELETE CASCADE,
  numero             integer NOT NULL CHECK (numero BETWEEN 1 AND 99),
  nome               text NOT NULL,
  modo               text NOT NULL CHECK (modo IN ('caixa', 'balcao')),
  token_hash         text UNIQUE,
  codigo_pareamento  text UNIQUE,
  codigo_expira_em   timestamptz,
  pareado_em         timestamptz,
  ultimo_contato     timestamptz,
  revogado           boolean NOT NULL DEFAULT false,
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (evento_id, numero)
);

CREATE TABLE aparelho_setores (
  aparelho_id  uuid NOT NULL REFERENCES aparelhos ON DELETE CASCADE,
  setor_id     uuid NOT NULL REFERENCES setores ON DELETE CASCADE,
  PRIMARY KEY (aparelho_id, setor_id)
);

CREATE TABLE sessoes_caixa (
  id                  uuid PRIMARY KEY,
  evento_id           uuid NOT NULL REFERENCES eventos,
  aparelho_id         uuid NOT NULL REFERENCES aparelhos,
  operador_id         uuid NOT NULL REFERENCES operadores,
  abertura_centavos   integer NOT NULL CHECK (abertura_centavos >= 0),
  aberta_em           timestamptz NOT NULL,
  fechada_em          timestamptz,
  informado_centavos  integer CHECK (informado_centavos >= 0),
  synced_at           timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE movimentos_caixa (
  id              uuid PRIMARY KEY,
  sessao_id       uuid NOT NULL REFERENCES sessoes_caixa,
  tipo            text NOT NULL CHECK (tipo IN ('sangria', 'suprimento')),
  valor_centavos  integer NOT NULL CHECK (valor_centavos > 0),
  observacao      text,
  operador_id     uuid NOT NULL REFERENCES operadores,
  criado_em       timestamptz NOT NULL,
  synced_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE vendas (
  id                   uuid PRIMARY KEY,
  evento_id            uuid NOT NULL REFERENCES eventos,
  sessao_id            uuid NOT NULL REFERENCES sessoes_caixa,
  aparelho_id          uuid NOT NULL REFERENCES aparelhos,
  operador_id          uuid NOT NULL REFERENCES operadores,
  numero_local         integer NOT NULL,
  nome_cliente         text,
  total_centavos       integer NOT NULL CHECK (total_centavos >= 0),
  troco_centavos       integer NOT NULL DEFAULT 0 CHECK (troco_centavos >= 0),
  status               text NOT NULL DEFAULT 'ativa' CHECK (status IN ('ativa', 'cancelada')),
  cancelada_em         timestamptz,
  cancelada_por        uuid REFERENCES operadores,
  motivo_cancelamento  text,
  criada_em            timestamptz NOT NULL,
  synced_at            timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX vendas_evento_idx ON vendas (evento_id, criada_em);

CREATE TABLE venda_itens (
  id                       uuid PRIMARY KEY,
  venda_id                 uuid NOT NULL REFERENCES vendas ON DELETE CASCADE,
  item_id                  uuid NOT NULL REFERENCES itens,
  quantidade               integer NOT NULL CHECK (quantidade > 0),
  preco_unitario_centavos  integer NOT NULL CHECK (preco_unitario_centavos >= 0),
  modo_ficha               text NOT NULL CHECK (modo_ficha IN ('individual', 'unica'))
);

CREATE TABLE pagamentos (
  id                 uuid PRIMARY KEY,
  venda_id           uuid NOT NULL REFERENCES vendas ON DELETE CASCADE,
  forma              text NOT NULL CHECK (forma IN ('dinheiro', 'pix', 'debito', 'credito')),
  valor_centavos     integer NOT NULL CHECK (valor_centavos > 0),
  recebido_centavos  integer
);

CREATE TABLE fichas (
  id              uuid PRIMARY KEY,
  evento_id       uuid NOT NULL REFERENCES eventos,
  venda_item_id   uuid NOT NULL REFERENCES venda_itens ON DELETE CASCADE,
  setor_id        uuid NOT NULL REFERENCES setores,
  codigo          text NOT NULL,
  quantidade      integer NOT NULL CHECK (quantidade > 0),
  valor_centavos  integer NOT NULL CHECK (valor_centavos >= 0),
  tem_canhoto     boolean NOT NULL DEFAULT false,
  status          text NOT NULL DEFAULT 'emitida' CHECK (status IN ('emitida', 'cancelada')),
  impressoes      integer NOT NULL DEFAULT 1,
  criada_em       timestamptz NOT NULL,
  UNIQUE (evento_id, codigo)
);

CREATE TABLE reimpressoes (
  id           uuid PRIMARY KEY,
  ficha_id     uuid NOT NULL REFERENCES fichas,
  aparelho_id  uuid NOT NULL REFERENCES aparelhos,
  operador_id  uuid NOT NULL REFERENCES operadores,
  criada_em    timestamptz NOT NULL,
  synced_at    timestamptz NOT NULL DEFAULT now()
);

-- A baixa referencia a ficha pelo código: o balcão pode baixar uma ficha antes de o caixa sincronizar a venda.
CREATE TABLE baixas (
  id             uuid PRIMARY KEY,
  evento_id      uuid NOT NULL REFERENCES eventos,
  codigo         text NOT NULL,
  aparelho_id    uuid NOT NULL REFERENCES aparelhos,
  operador_id    uuid NOT NULL REFERENCES operadores,
  baixada_em     timestamptz NOT NULL,
  valida         boolean NOT NULL,
  motivo_recusa  text,
  duplicada      boolean NOT NULL DEFAULT false,
  synced_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX baixas_codigo_idx ON baixas (evento_id, codigo);

CREATE TABLE alertas (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  evento_id      uuid NOT NULL REFERENCES eventos,
  tipo           text NOT NULL CHECK (tipo IN ('baixa_duplicada', 'cancelamento_apos_baixa')),
  codigo         text,
  detalhes       jsonb NOT NULL DEFAULT '{}',
  criado_em      timestamptz NOT NULL DEFAULT now(),
  resolvido      boolean NOT NULL DEFAULT false,
  resolvido_em   timestamptz,
  resolvido_por  uuid REFERENCES usuarios
);

-- Feed incremental lido pelos aparelhos em /app/sync/pull (baixas e cancelamentos feitos por outros aparelhos).
CREATE TABLE feed (
  seq        bigserial PRIMARY KEY,
  evento_id  uuid NOT NULL REFERENCES eventos,
  tipo       text NOT NULL CHECK (tipo IN ('baixa', 'cancelamento')),
  dados      jsonb NOT NULL,
  criado_em  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX feed_evento_idx ON feed (evento_id, seq);

CREATE TABLE conciliacoes (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  evento_id            uuid NOT NULL REFERENCES eventos,
  forma                text NOT NULL CHECK (forma IN ('pix', 'debito', 'credito')),
  registrado_centavos  integer NOT NULL,
  conferido_centavos   integer NOT NULL CHECK (conferido_centavos >= 0),
  observacao           text,
  usuario_id           uuid NOT NULL REFERENCES usuarios,
  criado_em            timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE auditoria (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organizacao_id  uuid NOT NULL REFERENCES organizacoes ON DELETE CASCADE,
  evento_id       uuid REFERENCES eventos ON DELETE SET NULL, -- a trilha sobrevive à exclusão do evento
  ator_tipo       text NOT NULL CHECK (ator_tipo IN ('usuario', 'operador')),
  ator_id         uuid,
  acao            text NOT NULL,
  entidade        text NOT NULL,
  entidade_id     uuid,
  dados           jsonb NOT NULL DEFAULT '{}',
  criado_em       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX auditoria_org_idx ON auditoria (organizacao_id, criado_em DESC);
