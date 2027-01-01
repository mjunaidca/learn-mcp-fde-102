-- 007: an index for finding near neighbours quickly (HNSW).
--
-- Without it Postgres compares the question with every passage of the company. That
-- is exact, and fast while a company has a few dozen rules, so Postgres will usually
-- ignore this index for now. It starts to matter at many thousands of passages, and
-- it is approximate: it can miss a close match. Rerun the question set
-- (npm run eval:retrieval) once EXPLAIN shows it is being used.
--
-- vector_cosine_ops must match the operator the searches order by, which is <=>.
CREATE INDEX policy_passages_embedding_idx ON policy_passages USING hnsw (embedding vector_cosine_ops);
CREATE INDEX products_embedding_idx ON products USING hnsw (description_embedding vector_cosine_ops);
