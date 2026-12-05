-- ============================================================================
-- MiNiCUTS — Invoice line items (more than one service, and a stylist per line)
-- Safe to re-run (idempotent, additive only). Nothing existing is altered.
--
-- WHY
--   invoices has a single `service` column, so a visit with a haircut AND a hair
--   spa had to be either a hand-made combo entry in the price list ("Boys -
--   Haircut + Colour + Hair Wash") or a second token for the same child on the
--   same day. The second one is worse than it looks: mw-sync-minicuts builds one
--   mw_transactions row per DONE queue row, so a second token counts as a second
--   VISIT, which inflates visit counts and distorts the retention and cadence
--   maths that the Zen agent and reports rest on.
--
-- WHAT THIS DOES
--   1. invoice_items : one row per service on an invoice, each with its own
--                      stylist, so "who did what" is finally answerable.
--   2. RLS           : "anon full access", the same pattern every other table in
--                      this app uses (see doc/AUTHENTICATION_AND_SECURITY.md).
--
-- WHAT THIS DELIBERATELY DOES NOT DO
--   It does not touch `invoices` or `queue`. The app keeps writing the rolled-up
--   columns exactly as before - invoices.service holds a summary string
--   ("Haircut + Hair Spa"), invoices.list_price the sum, and queue.service_value
--   the total paid. So every existing reader keeps working untouched: the PDF,
--   the WhatsApp receipt, History, Sales, the tax register, mw-salon, the Zen
--   console, mw-sync-minicuts and the insights. This table is additive detail,
--   never the source of the totals.
--
--   Because of that, the app works whether or not this file has been run: the
--   line-item write is wrapped so a missing table is logged and skipped, never
--   fatal. Deploy order does not matter.
--
-- RUN ORDER: run on the DEV project first (flczmpscouzthbcostlg), test, then
-- production (wtapyfgtwkjyjrjdnhkb). After running:
-- Supabase Dashboard -> Settings -> API -> Reload schema.
-- ============================================================================

create table if not exists public.invoice_items (
  id              uuid primary key default gen_random_uuid(),
  invoice_id      uuid not null references public.invoices (id) on delete cascade,
  line_no         integer not null,                  -- 1-based, the order shown on the invoice
  service         text    not null,                  -- the price-list name, as issued
  stylist         text,                              -- who did THIS service
  list_price      numeric not null default 0,        -- price-list price before any discount
  discount_amount numeric not null default 0,        -- this line's share of the invoice discount
  line_total      numeric not null default 0,        -- list_price - discount_amount (what this line contributes to payable)
  created_at      timestamptz not null default now()
);

-- one row per line per invoice, so a retried write cannot double the items
create unique index if not exists invoice_items_invoice_line_key on public.invoice_items (invoice_id, line_no);
create index if not exists invoice_items_invoice_id_idx on public.invoice_items (invoice_id);
create index if not exists invoice_items_stylist_idx on public.invoice_items (stylist);

alter table public.invoice_items enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='invoice_items' and policyname='anon full access') then
    create policy "anon full access" on public.invoice_items for all using (true) with check (true);
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Check after running:
--
--   select i.invoice_number, it.line_no, it.service, it.stylist, it.list_price,
--          it.discount_amount, it.line_total
--     from public.invoice_items it
--     join public.invoices i on i.id = it.invoice_id
--    order by i.seq desc, it.line_no
--    limit 20;
--
-- The line totals must add up to the invoice. Note this is list_price minus
-- discount_amount, NOT payable_amount: on an exclusive-tax basis payable also
-- carries the tax, whereas a line total is always pre-tax. On MiNiCUTS' own
-- inclusive basis the two happen to be equal.
--
--   select i.invoice_number, i.list_price, i.discount_amount,
--          round(sum(it.line_total), 2) as sum_of_lines
--     from public.invoices i
--     join public.invoice_items it on it.invoice_id = i.id
--    where i.status <> 'void'
--    group by i.invoice_number, i.list_price, i.discount_amount
--   having round(sum(it.line_total), 2) <> round(i.list_price - i.discount_amount, 2);
--
-- That second query returning no rows is the invariant this table must keep.
-- ---------------------------------------------------------------------------
