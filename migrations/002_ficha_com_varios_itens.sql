-- Uma ficha pode levar vários itens do mesmo setor (ex.: 1 X-Burger + 1 X-Salada numa ficha só).
-- O modo padrão (ficha única ou uma ficha por unidade) passa a ser do setor, não do item.

-- fichas: deixam de apontar para um único item da venda e passam a apontar para a venda
ALTER TABLE fichas ADD COLUMN venda_id uuid REFERENCES vendas ON DELETE CASCADE;
UPDATE fichas f SET venda_id = vi.venda_id FROM venda_itens vi WHERE vi.id = f.venda_item_id;
ALTER TABLE fichas ALTER COLUMN venda_id SET NOT NULL;
CREATE INDEX fichas_venda_idx ON fichas (venda_id);

-- itens de cada ficha
CREATE TABLE ficha_itens (
  ficha_id       uuid NOT NULL REFERENCES fichas ON DELETE CASCADE,
  venda_item_id  uuid NOT NULL REFERENCES venda_itens ON DELETE CASCADE,
  quantidade     integer NOT NULL CHECK (quantidade > 0),
  PRIMARY KEY (ficha_id, venda_item_id)
);
INSERT INTO ficha_itens (ficha_id, venda_item_id, quantidade) SELECT id, venda_item_id, quantidade FROM fichas;

ALTER TABLE fichas DROP COLUMN venda_item_id;
ALTER TABLE venda_itens DROP COLUMN modo_ficha;

-- modo padrão por setor: lanches (preparo) em ficha única; os demais, uma ficha por unidade
ALTER TABLE setores ADD COLUMN modo_padrao text NOT NULL DEFAULT 'individual' CHECK (modo_padrao IN ('individual', 'unica'));
UPDATE setores SET modo_padrao = 'unica' WHERE tipo = 'preparo';
ALTER TABLE itens DROP COLUMN modo_padrao;
