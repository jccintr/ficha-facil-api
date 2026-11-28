-- Cardápio da organização: modelo de setores e itens, cadastrado uma vez e copiado para cada evento.
-- Os eventos continuam com setores e itens próprios (o app, a sincronização e o QR não mudam).

CREATE TABLE cardapio_setores (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organizacao_id  uuid NOT NULL REFERENCES organizacoes ON DELETE CASCADE,
  nome            text NOT NULL,
  prefixo         text NOT NULL CHECK (prefixo ~ '^[A-Z]$'),
  tipo            text NOT NULL CHECK (tipo IN ('preparo', 'pronta_entrega')),
  modo_padrao     text NOT NULL CHECK (modo_padrao IN ('individual', 'unica')),
  ordem           integer NOT NULL DEFAULT 0,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organizacao_id, prefixo)
);

CREATE TABLE cardapio_itens (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organizacao_id  uuid NOT NULL REFERENCES organizacoes ON DELETE CASCADE,
  setor_id        uuid NOT NULL REFERENCES cardapio_setores ON DELETE CASCADE,
  nome            text NOT NULL,
  nome_impressao  text NOT NULL,
  codigo          text NOT NULL,
  preco_centavos  integer NOT NULL CHECK (preco_centavos >= 0),
  ativo           boolean NOT NULL DEFAULT true,
  ordem           integer NOT NULL DEFAULT 0,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organizacao_id, codigo)
);
CREATE INDEX cardapio_itens_setor_idx ON cardapio_itens (setor_id);
