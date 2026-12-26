-- Durable notification outbox on the existing private job row.
-- No external queue operation occurs inside a database transaction.
alter table bluecloud_jobs.runs
  add column dispatch_id uuid not null default gen_random_uuid(),
  add column dispatch_sent_at timestamptz;
