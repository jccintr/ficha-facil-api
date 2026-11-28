-- Modo treino: uma vez por organização, sem compra, com 1 caixa, 1 balcão e 15 fichas marcadas TREINO.
-- Ao encerrar o treino, as vendas de teste são apagadas e o evento volta a ficar em preparação.
ALTER TABLE organizacoes ADD COLUMN treino_usado_em timestamptz;
ALTER TABLE eventos ADD COLUMN treino boolean NOT NULL DEFAULT false;
