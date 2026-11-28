-- Autoatendimento: cadastro público com e-mail verificado, recuperação de senha, convites, perfis e bloqueio.

-- organizações: bloqueio pela plataforma
ALTER TABLE organizacoes ADD COLUMN bloqueada boolean NOT NULL DEFAULT false;
ALTER TABLE organizacoes ADD COLUMN bloqueio_motivo text;

-- usuários: perfil, verificação do e-mail e invalidação de sessões ao trocar a senha
ALTER TABLE usuarios ADD COLUMN perfil text NOT NULL DEFAULT 'administrador'
  CHECK (perfil IN ('administrador', 'conferencia', 'leitura'));
ALTER TABLE usuarios ADD COLUMN email_verificado_em timestamptz;
ALTER TABLE usuarios ADD COLUMN senha_alterada_em timestamptz;
-- quem já existia foi criado pelo script criar-admin: considera verificado
UPDATE usuarios SET email_verificado_em = created_at;

-- códigos de 6 dígitos enviados por e-mail (guardados como hash)
CREATE TABLE codigos_email (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_id   uuid NOT NULL REFERENCES usuarios ON DELETE CASCADE,
  tipo         text NOT NULL CHECK (tipo IN ('verificacao', 'recuperacao')),
  codigo_hash  text NOT NULL,
  expira_em    timestamptz NOT NULL,
  tentativas   integer NOT NULL DEFAULT 0,
  usado_em     timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX codigos_email_usuario_idx ON codigos_email (usuario_id, tipo, created_at DESC);

-- convites para novos usuários do painel (o link do e-mail leva o token)
CREATE TABLE convites (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organizacao_id  uuid NOT NULL REFERENCES organizacoes ON DELETE CASCADE,
  email           text NOT NULL,
  nome            text NOT NULL,
  perfil          text NOT NULL CHECK (perfil IN ('administrador', 'conferencia', 'leitura')),
  token_hash      text NOT NULL UNIQUE,
  convidado_por   uuid REFERENCES usuarios ON DELETE SET NULL,
  expira_em       timestamptz NOT NULL,
  aceito_em       timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);
-- um convite pendente por e-mail em cada organização
CREATE UNIQUE INDEX convites_pendente_idx ON convites (organizacao_id, email) WHERE aceito_em IS NULL;
