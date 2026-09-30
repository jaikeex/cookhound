-- The (id, user_id) indexes were never usable: id is already the primary key,
-- and every real query filters by user_id and orders by created_at desc (the
-- self user projection loads the latest active consent/terms, plus the
-- verify and hard-delete paths). Without a user_id-leading index those were
-- sequential scans, including on every /api/auth/current cache miss.

-- DropIndex
DROP INDEX "cookie_consents_id_user_id_idx";

-- DropIndex
DROP INDEX "terms_acceptances_id_user_id_idx";

-- CreateIndex
CREATE INDEX "cookie_consents_user_id_created_at_idx" ON "cookie_consents"("user_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "terms_acceptances_user_id_created_at_idx" ON "terms_acceptances"("user_id", "created_at" DESC);
