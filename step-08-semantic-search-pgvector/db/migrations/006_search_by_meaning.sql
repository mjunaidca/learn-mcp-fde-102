-- 006: search by meaning. Policies split into one passage per rule, and a
-- description for each product, each with its embedding (1,024 numbers).

-- pgvector is switched on per database, so the migration does it.
CREATE EXTENSION IF NOT EXISTS vector;

-- One row per document. document_id is a short name such as "discounts"; it is what
-- a citation shows, and adding a document with the same name replaces the old one.
CREATE TABLE policy_documents (
  org_id       text        NOT NULL CHECK (org_id <> ''),
  document_id  text        NOT NULL CHECK (document_id ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  title        text        NOT NULL CHECK (length(trim(title)) > 0),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, document_id)
);

-- One row per rule. The company and the embedding sit on the SAME row on purpose:
-- a search can then filter by company while it looks for the nearest vectors,
-- instead of finding neighbours first and discovering they are someone else's.
CREATE TABLE policy_passages (
  org_id           text         NOT NULL CHECK (org_id <> ''),
  document_id      text         NOT NULL,
  line             integer      NOT NULL CHECK (line > 0),
  content          text         NOT NULL CHECK (length(trim(content)) > 0),
  embedding        vector(1024) NOT NULL,
  -- Numbers from two models can't be compared, so each row says which model made it
  -- and a search reads only the rows made by the model it is using.
  embedding_model  text         NOT NULL,
  PRIMARY KEY (org_id, document_id, line),
  FOREIGN KEY (org_id, document_id) REFERENCES policy_documents (org_id, document_id) ON DELETE CASCADE
);

COMMENT ON TABLE policy_documents IS 'The company''s sales policies, such as discounts, returns and credit terms.';
COMMENT ON TABLE policy_passages  IS 'One row per rule in a policy, with its line number and its embedding.';

-- The same guards as migration 005.
GRANT SELECT, INSERT, UPDATE, DELETE ON policy_documents, policy_passages TO stockroom_app;
REVOKE TRUNCATE ON policy_documents, policy_passages FROM PUBLIC, stockroom_app, CURRENT_USER;

ALTER TABLE policy_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE policy_documents FORCE ROW LEVEL SECURITY;
CREATE POLICY one_company ON policy_documents FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE policy_passages ENABLE ROW LEVEL SECURITY;
ALTER TABLE policy_passages FORCE ROW LEVEL SECURITY;
CREATE POLICY one_company ON policy_passages FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Products already have row-level security, so new columns are covered by it.
ALTER TABLE products
  ADD COLUMN description           text CHECK (length(trim(description)) > 0),
  ADD COLUMN description_embedding vector(1024),
  ADD COLUMN embedding_model       text,
  -- Both or neither: an embedding is useless without knowing which model made it.
  ADD CONSTRAINT products_embedding_has_model CHECK ((description_embedding IS NULL) = (embedding_model IS NULL));

-- The sample products can belong to several companies here (demo, and any company it
-- was copied into), and FORCE lets even the owner see only one at a time. So the
-- owner is let through for this one statement. Nobody else is ever let in: the
-- connector still has its policies, and ALTER TABLE locks the table until COMMIT.
ALTER TABLE products NO FORCE ROW LEVEL SECURITY;
UPDATE products AS p SET description = d.description
FROM (VALUES
  ('Basmati Rice 5kg',       'Long-grain white rice for everyday family meals, biryani and pulao.'),
  ('Bath Soap x4',           'A pack of four soap bars for washing hands and body.'),
  ('Black Tea 950g',         'Strong loose black tea leaves for making hot chai with milk.'),
  ('Chocolate Biscuits x12', 'Twelve small packs of sweet chocolate cookies for lunch boxes and guests.'),
  ('Cooking Oil 5L',         'A large can of vegetable oil for frying and everyday cooking.'),
  ('Dishwash Liquid 1L',     'Liquid soap that cuts grease on plates, pots and pans.'),
  ('Green Tea 25 bags',      'Light, unsweetened green tea in bags, a low-calorie hot drink.'),
  ('Laundry Powder 2kg',     'Detergent powder for washing clothes by hand or in a machine.'),
  ('Mango Juice 1L',         'A sweet, chilled fruit drink made from mango pulp.'),
  ('Mineral Water 1.5L x6',  'Six large bottles of clean drinking water for home, office or travel.'),
  ('Potato Crisps 150g',     'Crunchy salted potato chips, a savoury snack for parties.'),
  ('Red Lentils 1kg',        'Dried masoor daal, a cheap source of protein for soups and curries.'),
  ('Shampoo 400ml',          'Hair wash for daily use that leaves hair soft and clean.'),
  ('Sugar 1kg',              'White granulated sugar for sweetening tea, desserts and baking.'),
  ('Toilet Rolls x12',       'Twelve soft tissue rolls for the bathroom.'),
  ('Wheat Flour 10kg',       'Fine atta for making roti, chapati and bread at home.')
) AS d(name, description)
WHERE p.name = d.name;
ALTER TABLE products FORCE ROW LEVEL SECURITY;
