-- O catálogo dos aparelhos passou a trazer setores.modo_padrao (migração 002).
-- Sobe a versão para todo aparelho baixar o catálogo de novo na próxima sincronização.
UPDATE eventos SET catalogo_versao = catalogo_versao + 1;
