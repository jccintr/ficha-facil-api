-- Recuperação de senha do dono da plataforma (backoffice): código de 6 dígitos por e-mail,
-- separado dos códigos dos usuários das organizações.
CREATE TABLE codigos_plataforma (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id     uuid NOT NULL REFERENCES plataforma_admins ON DELETE CASCADE,
  tipo         text NOT NULL CHECK (tipo IN ('recuperacao')),
  codigo_hash  text NOT NULL,
  expira_em    timestamptz NOT NULL,
  tentativas   integer NOT NULL DEFAULT 0,
  usado_em     timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX codigos_plataforma_admin_idx ON codigos_plataforma (admin_id, tipo, created_at DESC);
