-- Cobrança por caixa-dia: preço da plataforma (com histórico), compras por evento pagas por Pix e o que cada evento já tem contratado.

CREATE TABLE precos_plataforma (
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  valor_caixa_dia_centavos  integer NOT NULL CHECK (valor_caixa_dia_centavos > 0),
  minimo_centavos           integer NOT NULL DEFAULT 0 CHECK (minimo_centavos >= 0),
  max_dias                  integer NOT NULL DEFAULT 15 CHECK (max_dias > 0),
  vigente_desde             timestamptz NOT NULL DEFAULT now()
);
INSERT INTO precos_plataforma (valor_caixa_dia_centavos) VALUES (5000);

-- o que o evento tem pago (a compra confirmada atualiza estes campos)
ALTER TABLE eventos ADD COLUMN dias_contratados integer NOT NULL DEFAULT 0 CHECK (dias_contratados >= 0);
ALTER TABLE eventos ADD COLUMN caixas_contratados integer NOT NULL DEFAULT 0 CHECK (caixas_contratados >= 0);

CREATE TABLE compras (
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organizacao_id            uuid NOT NULL REFERENCES organizacoes ON DELETE CASCADE,
  evento_id                 uuid NOT NULL REFERENCES eventos ON DELETE CASCADE,
  dias                      integer NOT NULL CHECK (dias > 0),
  caixas                    integer NOT NULL CHECK (caixas > 0),
  caixas_dia_cobrados       integer NOT NULL CHECK (caixas_dia_cobrados > 0),
  valor_caixa_dia_centavos  integer NOT NULL,          -- preço vigente quando a compra foi criada
  total_centavos            integer NOT NULL CHECK (total_centavos > 0),
  txid                      text NOT NULL UNIQUE,      -- identificador no Pix
  pix_copia_cola            text NOT NULL,
  status                    text NOT NULL DEFAULT 'pendente'
                            CHECK (status IN ('pendente', 'aguardando_confirmacao', 'paga', 'cancelada')),
  comprovante               text,                      -- observação do cliente ao informar o pagamento
  informada_paga_em         timestamptz,
  confirmada_em             timestamptz,
  confirmada_por            text,
  cancelada_em              timestamptz,
  criada_por                uuid REFERENCES usuarios ON DELETE SET NULL,
  criada_em                 timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX compras_evento_idx ON compras (evento_id, criada_em DESC);
CREATE INDEX compras_status_idx ON compras (status) WHERE status = 'aguardando_confirmacao';
-- no máximo uma compra em aberto por evento
CREATE UNIQUE INDEX compras_aberta_idx ON compras (evento_id) WHERE status IN ('pendente', 'aguardando_confirmacao');
