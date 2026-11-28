-- Administradores da plataforma (o dono do Ficha Fácil), que usam o backoffice: confirmam Pix, mudam o preço,
-- bloqueiam organizações. Separados dos usuários das organizações.
CREATE TABLE plataforma_admins (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nome               text NOT NULL,
  email              text NOT NULL UNIQUE,
  senha_hash         text NOT NULL,
  ativo              boolean NOT NULL DEFAULT true,
  senha_alterada_em  timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now()
);

-- quando a organização foi bloqueada (o motivo já existe em bloqueio_motivo)
ALTER TABLE organizacoes ADD COLUMN bloqueada_em timestamptz;

-- ações da plataforma também entram na auditoria da organização
ALTER TABLE auditoria DROP CONSTRAINT auditoria_ator_tipo_check;
ALTER TABLE auditoria ADD CONSTRAINT auditoria_ator_tipo_check CHECK (ator_tipo IN ('usuario', 'operador', 'plataforma'));
