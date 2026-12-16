-- ai-agentic-store — esquema inicial.
-- O banco é a fonte oficial de estado. Nenhum agente depende de memória conversacional.

CREATE TABLE settings (
  key        text PRIMARY KEY,
  value      jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE products (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sku              text UNIQUE,
  title            text NOT NULL,
  franchise        text,
  character        text,
  model            text,
  description      text,
  price_cents      integer CHECK (price_cents >= 0),
  attributes       jsonb NOT NULL DEFAULT '{}',
  status           text NOT NULL DEFAULT 'rascunho' CHECK (status IN ('rascunho', 'ativo', 'arquivado')),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

-- Anúncio de um produto em uma plataforma.
CREATE TABLE listings (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id   uuid NOT NULL REFERENCES products(id),
  platform     text NOT NULL CHECK (platform IN ('shopee', 'tiktok')),
  external_id  text,
  title        text NOT NULL,
  price_cents  integer CHECK (price_cents >= 0),
  status       text NOT NULL DEFAULT 'rascunho' CHECK (status IN ('rascunho', 'aguardando_aprovacao', 'publicado', 'pausado', 'erro')),
  data         jsonb NOT NULL DEFAULT '{}',
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (platform, external_id)
);

-- Dados mínimos do comprador. Endereço e documento ficam só no que a emissão fiscal exigir.
CREATE TABLE customers (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  platform           text NOT NULL,
  external_buyer_id  text NOT NULL,
  display_name       text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (platform, external_buyer_id)
);

CREATE SEQUENCE order_code_seq;

CREATE TABLE orders (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code               text NOT NULL UNIQUE,                       -- identificador interno (<prefixo>-000001, prefixo configurável)
  platform           text NOT NULL CHECK (platform IN ('shopee', 'tiktok', 'manual')),
  external_id        text NOT NULL,                              -- identificador original da plataforma
  customer_id        uuid REFERENCES customers(id),
  platform_status    text NOT NULL,
  lifecycle          text NOT NULL DEFAULT 'ativo' CHECK (lifecycle IN ('ativo', 'cancelado', 'concluido')),
  production_status  text NOT NULL DEFAULT 'aguardando_producao',
  needs_attention    boolean NOT NULL DEFAULT false,
  attention_reason   text,
  placed_at          timestamptz NOT NULL,
  paid_at            timestamptz,
  ship_by            timestamptz,
  internal_due       timestamptz,
  not_before         timestamptz,
  fiscal_required    boolean NOT NULL DEFAULT true,
  fingerprint        text NOT NULL,
  raw                jsonb,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (platform, external_id)                                 -- impede pedido duplicado
);
CREATE INDEX orders_open_due ON orders (internal_due) WHERE lifecycle = 'ativo';

CREATE TABLE order_items (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id       uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  line_no        integer NOT NULL,
  product_id     uuid REFERENCES products(id),
  sku            text,
  title          text NOT NULL,
  franchise      text,
  character      text,
  variation      text,
  quantity       integer NOT NULL CHECK (quantity > 0),
  customization  text,
  batch_key      text NOT NULL,
  status         text NOT NULL DEFAULT 'aguardando_producao' CHECK (status IN (
                   'aguardando_producao', 'em_producao', 'arte_finalizada', 'aguardando_impressao',
                   'impresso', 'em_acabamento', 'aguardando_conferencia', 'pronto_para_embalagem',
                   'embalado', 'aguardando_despacho', 'despachado')),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (order_id, line_no)
);
CREATE INDEX order_items_status ON order_items (status);

-- Histórico append-only de tudo o que muda: quem, o quê, antes/depois, por quê.
CREATE TABLE events (
  id           bigserial PRIMARY KEY,
  entity_type  text NOT NULL,
  entity_id    uuid NOT NULL,
  type         text NOT NULL,
  actor        text NOT NULL,          -- user | agent:<nome> | system:<origem>
  data         jsonb NOT NULL DEFAULT '{}',
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX events_entity ON events (entity_type, entity_id, id);

-- Aprovações humanas. Ação sensível só executa consumindo uma aprovação 'approved' de uso único.
CREATE TABLE approvals (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind          text NOT NULL CHECK (kind IN (
                  'publicar_anuncio', 'alterar_preco', 'cancelar_pedido', 'emitir_nfe',
                  'confirmar_operacao_fiscal', 'alterar_envio', 'acao_financeira')),
  summary       text NOT NULL,
  payload       jsonb NOT NULL,
  payload_hash  text NOT NULL,
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'consumed', 'expired')),
  requested_by  text NOT NULL,
  decided_by    text,
  decided_at    timestamptz,
  decision_note text,
  expires_at    timestamptz NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX approvals_pending ON approvals (status) WHERE status = 'pending';

-- Toda chamada a sistema externo: idempotente, com tentativas e intervenção manual.
CREATE TABLE external_actions (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key  text NOT NULL UNIQUE,
  kind             text NOT NULL,
  target           text NOT NULL,          -- shopee | tiktok | nff | adb | ...
  status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'succeeded', 'failed', 'needs_manual')),
  attempts         integer NOT NULL DEFAULT 0,
  max_attempts     integer NOT NULL DEFAULT 3,
  next_attempt_at  timestamptz NOT NULL DEFAULT now(),
  approval_id      uuid REFERENCES approvals(id),
  request          jsonb NOT NULL DEFAULT '{}',
  response         jsonb,
  last_error       text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE fiscal_documents (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id     uuid NOT NULL REFERENCES orders(id),
  status       text NOT NULL DEFAULT 'pendente' CHECK (status IN ('pendente', 'ficha_pronta', 'emitida', 'cancelada')),
  model        text,                       -- 55 (NF-e) | 65 (NFC-e)
  number       text,
  series       text,
  access_key   text UNIQUE CHECK (access_key IS NULL OR access_key ~ '^[0-9]{44}$'),
  issued_at    timestamptz,
  xml_path     text,
  pdf_path     text,
  data         jsonb NOT NULL DEFAULT '{}',
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX fiscal_one_active_per_order ON fiscal_documents (order_id) WHERE status <> 'cancelada';

CREATE TABLE shipments (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id      uuid NOT NULL UNIQUE REFERENCES orders(id),
  checklist     jsonb NOT NULL DEFAULT '{}',
  tracking_code text,
  evidence      jsonb,
  confirmed_by  text,
  confirmed_at  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- Saída de notificações (o worker entrega no canal configurado). dedupe_key evita lembrete repetido.
CREATE TABLE notifications (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind        text NOT NULL,
  title       text NOT NULL,
  body        text NOT NULL,
  data        jsonb NOT NULL DEFAULT '{}',
  dedupe_key  text UNIQUE,
  status      text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed', 'dismissed')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  sent_at     timestamptz
);
