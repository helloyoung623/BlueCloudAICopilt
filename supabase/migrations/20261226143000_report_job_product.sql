-- Keep only lightweight product routing metadata after completed exports.
-- Files themselves live in the existing private report bucket.
alter table bluecloud_jobs.runs add column product_context jsonb;
create index runs_product_conversation on bluecloud_jobs.runs(owner_id, (product_context->>'conversationId'), created_at)
  where product_context is not null;
