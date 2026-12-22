-- LIBRE femme — cash collection, operating expenses and cash ledger (Phase 6)
-- Additive migration. Never apply to remote Supabase without explicit approval.
begin;

create table public.financial_accounts (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 2 and 100),
  account_type text not null check (account_type in ('cash','bank','processor','other')),
  currency text not null default 'USD' check (currency = 'USD'),
  opening_balance_usd numeric(14,2) not null default 0 check (opening_balance_usd >= 0),
  is_active boolean not null default true,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.customer_payments (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null unique,
  account_id uuid not null references public.financial_accounts(id) on delete restrict,
  order_id uuid not null references public.orders(id) on delete restrict,
  amount_usd numeric(14,2) not null check (amount_usd > 0),
  payment_date date not null default current_date,
  method text not null check (method in ('cash','bank_transfer','card','processor','other')),
  reference text,
  notes text,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);

create table public.customer_refunds (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null unique,
  payment_id uuid not null references public.customer_payments(id) on delete restrict,
  amount_usd numeric(14,2) not null check (amount_usd > 0),
  refund_date date not null default current_date,
  reason text not null check (length(trim(reason)) >= 3),
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);

create table public.operating_expenses (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null unique,
  category text not null check (category in ('marketing','shipping','software','fees','services','rent','utilities','other')),
  description text not null check (length(trim(description)) >= 3),
  amount_usd numeric(14,2) not null check (amount_usd > 0),
  expense_date date not null default current_date,
  due_date date,
  supplier_name text,
  reference text,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  check (due_date is null or due_date >= expense_date)
);

create table public.expense_payments (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null unique,
  expense_id uuid not null references public.operating_expenses(id) on delete restrict,
  account_id uuid not null references public.financial_accounts(id) on delete restrict,
  amount_usd numeric(14,2) not null check (amount_usd > 0),
  payment_date date not null default current_date,
  method text not null check (method in ('cash','bank_transfer','card','processor','other')),
  reference text,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);

create table public.cash_reconciliations (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null unique,
  account_id uuid not null references public.financial_accounts(id) on delete restrict,
  period_start date not null, period_end date not null,
  statement_balance_usd numeric(14,2) not null,
  ledger_balance_usd numeric(14,2) not null,
  difference_usd numeric(14,2) not null,
  notes text, created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(), check (period_end >= period_start)
);
create table public.cash_movements (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.financial_accounts(id) on delete restrict,
  direction text not null check (direction in ('in','out')),
  amount_usd numeric(14,2) not null check (amount_usd > 0),
  source_type text not null check (source_type in ('customer_payment','customer_refund','expense_payment','transfer')),
  source_id uuid not null,
  transfer_group_id uuid,
  movement_date date not null,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (source_type, source_id, direction)
);
create index customer_payments_order_date_idx on public.customer_payments(order_id,payment_date desc);
create index customer_refunds_payment_idx on public.customer_refunds(payment_id);
create index operating_expenses_date_idx on public.operating_expenses(expense_date desc);
create index expense_payments_expense_idx on public.expense_payments(expense_id);
create index cash_movements_account_date_idx on public.cash_movements(account_id,movement_date desc,created_at desc);

alter table public.financial_accounts enable row level security;
alter table public.customer_payments enable row level security;
alter table public.customer_refunds enable row level security;
alter table public.operating_expenses enable row level security;
alter table public.expense_payments enable row level security;
alter table public.cash_movements enable row level security;
alter table public.cash_reconciliations enable row level security;

create policy financial_accounts_admin_read on public.financial_accounts for select to authenticated using (public.is_admin());
create policy customer_payments_admin_read on public.customer_payments for select to authenticated using (public.is_admin());
create policy customer_refunds_admin_read on public.customer_refunds for select to authenticated using (public.is_admin());
create policy operating_expenses_admin_read on public.operating_expenses for select to authenticated using (public.is_admin());
create policy expense_payments_admin_read on public.expense_payments for select to authenticated using (public.is_admin());
create policy cash_movements_admin_read on public.cash_movements for select to authenticated using (public.is_admin());
create policy cash_reconciliations_admin_read on public.cash_reconciliations for select to authenticated using (public.is_admin());

revoke all on public.financial_accounts, public.customer_payments, public.customer_refunds,
  public.operating_expenses, public.expense_payments, public.cash_movements, public.cash_reconciliations from public, anon, authenticated;
grant select on public.financial_accounts, public.customer_payments, public.customer_refunds,
  public.operating_expenses, public.expense_payments, public.cash_movements, public.cash_reconciliations to authenticated;

create or replace function public.create_financial_account(
  p_name text, p_account_type text, p_opening_balance_usd numeric default 0
) returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  if not public.is_admin() then raise exception 'Administrator access required' using errcode='42501'; end if;
  if p_name is null or length(trim(p_name)) not between 2 and 100
    or p_account_type not in ('cash','bank','processor','other')
    or p_opening_balance_usd is null or p_opening_balance_usd < 0 then
    raise exception 'Invalid account details';
  end if;
  insert into public.financial_accounts(name,account_type,opening_balance_usd,created_by)
  values(trim(p_name),p_account_type,round(p_opening_balance_usd,2),(select auth.uid())) returning id into v_id;
  return v_id;
end $$;

create or replace function public.record_customer_payment(
  p_request_id uuid, p_order_id uuid, p_account_id uuid, p_amount_usd numeric,
  p_payment_date date, p_method text, p_reference text default null, p_notes text default null
) returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_status text; v_due numeric(14,2); v_paid numeric(14,2); v_refunded numeric(14,2);
begin
  if not public.is_admin() then raise exception 'Administrator access required' using errcode='42501'; end if;
  if p_request_id is null or p_amount_usd is null or p_amount_usd <= 0 or p_payment_date is null
    or p_method not in ('cash','bank_transfer','card','processor','other') then raise exception 'Invalid payment details'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  select id into v_id from public.customer_payments where request_id=p_request_id;
  if v_id is not null then
    if not exists(select 1 from public.customer_payments where id=v_id and order_id=p_order_id
      and account_id=p_account_id and amount_usd=round(p_amount_usd,2) and payment_date=p_payment_date and method=p_method
      and reference is not distinct from nullif(trim(coalesce(p_reference,'')),'')
      and notes is not distinct from nullif(trim(coalesce(p_notes,'')),'')) then
      raise exception 'Idempotency key was already used with different payment data';
    end if;
    return v_id;
  end if;
  select status into v_status from public.orders where id=p_order_id for update;
  if v_status is distinct from 'confirmed' then raise exception 'Only confirmed orders can receive payments'; end if;
  if not exists(select 1 from public.financial_accounts where id=p_account_id and is_active) then raise exception 'Active financial account required'; end if;
  select greatest(coalesce(sum(oi.line_total_usd),0) - coalesce((
    select sum(iri.quantity * oi2.unit_sale_price_usd)
    from public.inventory_returns ir join public.inventory_return_items iri on iri.return_id=ir.id
    join public.order_items oi2 on oi2.id=iri.order_item_id where ir.order_id=p_order_id
  ),0),0)::numeric(14,2) into v_due from public.order_items oi where oi.order_id=p_order_id;
  select coalesce((select sum(cp.amount_usd) from public.customer_payments cp where cp.order_id=p_order_id),0)
    - coalesce((select sum(r.amount_usd) from public.customer_refunds r join public.customer_payments cp on cp.id=r.payment_id where cp.order_id=p_order_id),0)
    into v_paid;
  if coalesce(v_paid,0)+round(p_amount_usd,2)>v_due then raise exception 'Payment exceeds the outstanding order balance'; end if;
  insert into public.customer_payments(request_id,account_id,order_id,amount_usd,payment_date,method,reference,notes,created_by)
  values(p_request_id,p_account_id,p_order_id,round(p_amount_usd,2),p_payment_date,p_method,nullif(trim(coalesce(p_reference,'')),''),nullif(trim(coalesce(p_notes,'')),''),(select auth.uid()))
  returning id into v_id;
  insert into public.cash_movements(account_id,direction,amount_usd,source_type,source_id,movement_date,created_by)
  values(p_account_id,'in',round(p_amount_usd,2),'customer_payment',v_id,p_payment_date,(select auth.uid()));
  return v_id;
end $$;

create or replace function public.record_customer_refund(
  p_request_id uuid, p_payment_id uuid, p_amount_usd numeric, p_refund_date date, p_reason text
) returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_account uuid; v_available numeric(14,2); v_balance numeric(14,2);
begin
  if not public.is_admin() then raise exception 'Administrator access required' using errcode='42501'; end if;
  if p_request_id is null or p_amount_usd is null or p_amount_usd<=0 or p_refund_date is null or length(trim(coalesce(p_reason,'')))<3 then raise exception 'Invalid refund details'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  select id into v_id from public.customer_refunds where request_id=p_request_id;
  if v_id is not null then
    if not exists(select 1 from public.customer_refunds where id=v_id and payment_id=p_payment_id
      and amount_usd=round(p_amount_usd,2) and refund_date=p_refund_date and reason=trim(p_reason)) then
      raise exception 'Idempotency key was already used with different refund data';
    end if;
    return v_id;
  end if;
  select account_id, amount_usd into v_account,v_available from public.customer_payments where id=p_payment_id for update;
  if not found then raise exception 'Payment not found'; end if;
  v_available := v_available - (select coalesce(sum(amount_usd),0) from public.customer_refunds where payment_id=p_payment_id);
  if round(p_amount_usd,2)>v_available then raise exception 'Refund exceeds the unrefunded payment amount'; end if;
  perform 1 from public.financial_accounts where id=v_account and is_active for update;
  select a.opening_balance_usd+coalesce(sum(case when m.direction='in' then m.amount_usd else -m.amount_usd end),0)
    into v_balance from public.financial_accounts a left join public.cash_movements m on m.account_id=a.id
    where a.id=v_account group by a.id;
  if round(p_amount_usd,2)>v_balance then raise exception 'Refund exceeds available account balance'; end if;
  insert into public.customer_refunds(request_id,payment_id,amount_usd,refund_date,reason,created_by)
  values(p_request_id,p_payment_id,round(p_amount_usd,2),p_refund_date,trim(p_reason),(select auth.uid())) returning id into v_id;
  insert into public.cash_movements(account_id,direction,amount_usd,source_type,source_id,movement_date,created_by)
  values(v_account,'out',round(p_amount_usd,2),'customer_refund',v_id,p_refund_date,(select auth.uid()));
  return v_id;
end $$;

create or replace function public.record_operating_expense(
  p_request_id uuid, p_category text, p_description text, p_amount_usd numeric,
  p_expense_date date, p_due_date date default null, p_supplier_name text default null, p_reference text default null
) returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  if not public.is_admin() then raise exception 'Administrator access required' using errcode='42501'; end if;
  if p_request_id is null or p_category not in ('marketing','shipping','software','fees','services','rent','utilities','other')
    or length(trim(coalesce(p_description,'')))<3 or p_amount_usd is null or p_amount_usd<=0
    or p_expense_date is null or (p_due_date is not null and p_due_date<p_expense_date) then raise exception 'Invalid operating expense details'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  select id into v_id from public.operating_expenses where request_id=p_request_id;
  if v_id is not null then
    if not exists(select 1 from public.operating_expenses where id=v_id and category=p_category
      and description=trim(p_description) and amount_usd=round(p_amount_usd,2)
      and expense_date=p_expense_date and due_date is not distinct from p_due_date
      and supplier_name is not distinct from nullif(trim(coalesce(p_supplier_name,'')),'')
      and reference is not distinct from nullif(trim(coalesce(p_reference,'')),'')) then
      raise exception 'Idempotency key was already used with different expense data';
    end if;
    return v_id;
  end if;
  insert into public.operating_expenses(request_id,category,description,amount_usd,expense_date,due_date,supplier_name,reference,created_by)
  values(p_request_id,p_category,trim(p_description),round(p_amount_usd,2),p_expense_date,p_due_date,nullif(trim(coalesce(p_supplier_name,'')),''),nullif(trim(coalesce(p_reference,'')),''),(select auth.uid()))
  returning id into v_id;
  return v_id;
end $$;

create or replace function public.pay_operating_expense(
  p_request_id uuid, p_expense_id uuid, p_account_id uuid, p_amount_usd numeric,
  p_payment_date date, p_method text, p_reference text default null
) returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_due numeric(14,2); v_paid numeric(14,2); v_balance numeric(14,2);
begin
  if not public.is_admin() then raise exception 'Administrator access required' using errcode='42501'; end if;
  if p_request_id is null or p_amount_usd is null or p_amount_usd<=0 or p_payment_date is null or p_method not in ('cash','bank_transfer','card','processor','other') then raise exception 'Invalid expense payment details'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  select id into v_id from public.expense_payments where request_id=p_request_id;
  if v_id is not null then
    if not exists(select 1 from public.expense_payments where id=v_id and expense_id=p_expense_id
      and account_id=p_account_id and amount_usd=round(p_amount_usd,2)
      and payment_date=p_payment_date and method=p_method
      and reference is not distinct from nullif(trim(coalesce(p_reference,'')),'')) then
      raise exception 'Idempotency key was already used with different expense payment data';
    end if;
    return v_id;
  end if;
  select amount_usd into v_due from public.operating_expenses where id=p_expense_id for update;
  if not found then raise exception 'Operating expense not found'; end if;
  perform 1 from public.financial_accounts where id=p_account_id and is_active for update;
  if not found then raise exception 'Active financial account required'; end if;
  select a.opening_balance_usd+coalesce(sum(case when m.direction='in' then m.amount_usd else -m.amount_usd end),0)
    into v_balance from public.financial_accounts a left join public.cash_movements m on m.account_id=a.id
    where a.id=p_account_id group by a.id;
  if round(p_amount_usd,2)>v_balance then raise exception 'Payment exceeds available account balance'; end if;
  select coalesce(sum(amount_usd),0) into v_paid from public.expense_payments where expense_id=p_expense_id;
  if v_paid+round(p_amount_usd,2)>v_due then raise exception 'Payment exceeds outstanding expense'; end if;
  insert into public.expense_payments(request_id,expense_id,account_id,amount_usd,payment_date,method,reference,created_by)
  values(p_request_id,p_expense_id,p_account_id,round(p_amount_usd,2),p_payment_date,p_method,nullif(trim(coalesce(p_reference,'')),''),(select auth.uid())) returning id into v_id;
  insert into public.cash_movements(account_id,direction,amount_usd,source_type,source_id,movement_date,created_by)
  values(p_account_id,'out',round(p_amount_usd,2),'expense_payment',v_id,p_payment_date,(select auth.uid()));
  return v_id;
end $$;

create or replace function public.transfer_financial_funds(
  p_request_id uuid, p_from_account_id uuid, p_to_account_id uuid, p_amount_usd numeric, p_transfer_date date
) returns uuid language plpgsql security definer set search_path = '' as $$
declare v_group uuid; v_existing uuid; v_balance numeric(14,2);
begin
  if not public.is_admin() then raise exception 'Administrator access required' using errcode='42501'; end if;
  if p_request_id is null or p_from_account_id=p_to_account_id or p_amount_usd is null or p_amount_usd<=0 or p_transfer_date is null then raise exception 'Invalid transfer details'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  select transfer_group_id into v_existing from public.cash_movements where source_type='transfer' and source_id=p_request_id limit 1;
  if v_existing is not null then
    if (select count(*) from public.cash_movements where transfer_group_id=v_existing and source_type='transfer' and source_id=p_request_id) <> 2
      or not exists(select 1 from public.cash_movements where transfer_group_id=v_existing and account_id=p_from_account_id
        and direction='out' and amount_usd=round(p_amount_usd,2) and movement_date=p_transfer_date)
      or not exists(select 1 from public.cash_movements where transfer_group_id=v_existing and account_id=p_to_account_id
        and direction='in' and amount_usd=round(p_amount_usd,2) and movement_date=p_transfer_date) then
      raise exception 'Idempotency key was already used with different transfer data';
    end if;
    return v_existing;
  end if;
  perform 1 from public.financial_accounts where id in (p_from_account_id,p_to_account_id) and is_active order by id for update;
  if (select count(*) from public.financial_accounts where id in (p_from_account_id,p_to_account_id) and is_active)<>2 then raise exception 'Two active accounts are required'; end if;
  select a.opening_balance_usd+coalesce(sum(case when m.direction='in' then m.amount_usd else -m.amount_usd end),0)
    into v_balance from public.financial_accounts a left join public.cash_movements m on m.account_id=a.id
    where a.id=p_from_account_id group by a.id;
  if round(p_amount_usd,2)>v_balance then raise exception 'Transfer exceeds available account balance'; end if;
  v_group := gen_random_uuid();
  insert into public.cash_movements(account_id,direction,amount_usd,source_type,source_id,transfer_group_id,movement_date,created_by)
  values (p_from_account_id,'out',round(p_amount_usd,2),'transfer',p_request_id,v_group,p_transfer_date,(select auth.uid())),
         (p_to_account_id,'in',round(p_amount_usd,2),'transfer',p_request_id,v_group,p_transfer_date,(select auth.uid()));
  return v_group;
end $$;

create or replace function public.prevent_financial_history_mutation()
returns trigger language plpgsql set search_path = '' as $$
begin
  raise exception 'Financial history is append-only; record a compensating transaction instead';
end $$;

create trigger customer_payments_append_only before update or delete on public.customer_payments
for each row execute function public.prevent_financial_history_mutation();
create trigger customer_refunds_append_only before update or delete on public.customer_refunds
for each row execute function public.prevent_financial_history_mutation();
create trigger operating_expenses_append_only before update or delete on public.operating_expenses
for each row execute function public.prevent_financial_history_mutation();
create trigger expense_payments_append_only before update or delete on public.expense_payments
for each row execute function public.prevent_financial_history_mutation();
create trigger cash_movements_append_only before update or delete on public.cash_movements
for each row execute function public.prevent_financial_history_mutation();
create trigger cash_reconciliations_append_only before update or delete on public.cash_reconciliations
for each row execute function public.prevent_financial_history_mutation();

create or replace view public.admin_cashflow_accounts as
select a.id,a.name,a.account_type,a.opening_balance_usd,a.is_active,
  a.opening_balance_usd + coalesce(sum(case when m.direction='in' then m.amount_usd else -m.amount_usd end),0) as balance_usd
from public.financial_accounts a left join public.cash_movements m on m.account_id=a.id
where public.is_admin() group by a.id;

create or replace view public.admin_cashflow_payments as
select cp.id,cp.order_id,cp.amount_usd,cp.payment_date,cp.method,cp.reference,
  (cp.amount_usd-coalesce(sum(r.amount_usd),0))::numeric(14,2) as refundable_usd
from public.customer_payments cp left join public.customer_refunds r on r.payment_id=cp.id
where public.is_admin() group by cp.id;

create or replace view public.admin_cashflow_orders as
select o.id as order_id,o.confirmed_at,o.customer_name,
  greatest(coalesce(sum(oi.line_total_usd),0)-coalesce((select sum(iri.quantity*oi2.unit_sale_price_usd)
    from public.inventory_returns ir join public.inventory_return_items iri on iri.return_id=ir.id
    join public.order_items oi2 on oi2.id=iri.order_item_id where ir.order_id=o.id),0),0)::numeric(14,2) as amount_due_usd,
  coalesce((select sum(cp.amount_usd) from public.customer_payments cp where cp.order_id=o.id),0)::numeric(14,2) as collected_usd,
  coalesce((select sum(r.amount_usd) from public.customer_refunds r join public.customer_payments cp on cp.id=r.payment_id where cp.order_id=o.id),0)::numeric(14,2) as refunded_usd
from public.orders o join public.order_items oi on oi.order_id=o.id
where o.status='confirmed' and public.is_admin()
group by o.id;

create or replace view public.admin_cashflow_expenses as
select e.id,e.category,e.description,e.amount_usd,e.expense_date,e.due_date,e.supplier_name,e.reference,
  coalesce(sum(p.amount_usd),0)::numeric(14,2) as paid_usd,
  (e.amount_usd-coalesce(sum(p.amount_usd),0))::numeric(14,2) as outstanding_usd
from public.operating_expenses e left join public.expense_payments p on p.expense_id=e.id
where public.is_admin()
group by e.id;

create or replace view public.admin_cashflow_summary as
select
  coalesce((select sum(amount_usd) from public.customer_payments where payment_date between current_date-30 and current_date),0)::numeric(14,2) as collections_30d_usd,
  coalesce((select sum(amount_usd) from public.customer_refunds where refund_date between current_date-30 and current_date),0)::numeric(14,2) as refunds_30d_usd,
  coalesce((select sum(amount_usd) from public.operating_expenses where expense_date between current_date-30 and current_date),0)::numeric(14,2) as expenses_accrued_30d_usd,
  coalesce((select sum(amount_usd) from public.expense_payments where payment_date between current_date-30 and current_date),0)::numeric(14,2) as expenses_paid_30d_usd,
  coalesce((select sum(amount_usd) from public.cash_movements where direction='in' and movement_date between current_date-30 and current_date),0)::numeric(14,2) as cash_in_30d_usd,
  coalesce((select sum(amount_usd) from public.cash_movements where direction='out' and movement_date between current_date-30 and current_date),0)::numeric(14,2) as cash_out_30d_usd
where public.is_admin();

revoke all on public.admin_cashflow_accounts,public.admin_cashflow_orders,public.admin_cashflow_expenses,public.admin_cashflow_summary,public.admin_cashflow_payments from public,anon,authenticated;
grant select on public.admin_cashflow_accounts,public.admin_cashflow_orders,public.admin_cashflow_expenses,public.admin_cashflow_summary,public.admin_cashflow_payments to authenticated;

revoke all on function public.create_financial_account(text,text,numeric),
 public.record_customer_payment(uuid,uuid,uuid,numeric,date,text,text,text),
 public.record_customer_refund(uuid,uuid,numeric,date,text),
 public.record_operating_expense(uuid,text,text,numeric,date,date,text,text),
 public.pay_operating_expense(uuid,uuid,uuid,numeric,date,text,text),
 public.transfer_financial_funds(uuid,uuid,uuid,numeric,date) from public,anon;
grant execute on function public.create_financial_account(text,text,numeric),
 public.record_customer_payment(uuid,uuid,uuid,numeric,date,text,text,text),
 public.record_customer_refund(uuid,uuid,numeric,date,text),
 public.record_operating_expense(uuid,text,text,numeric,date,date,text,text),
 public.pay_operating_expense(uuid,uuid,uuid,numeric,date,text,text),
 public.transfer_financial_funds(uuid,uuid,uuid,numeric,date) to authenticated;

create or replace function public.record_cash_reconciliation(
  p_request_id uuid,p_account_id uuid,p_period_start date,p_period_end date,
  p_statement_balance_usd numeric,p_notes text default null
) returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_ledger numeric(14,2);
begin
  if not public.is_admin() then raise exception 'Administrator access required' using errcode='42501'; end if;
  if p_request_id is null or p_period_start is null or p_period_end is null or p_period_end<p_period_start or p_statement_balance_usd is null then
    raise exception 'Invalid reconciliation details';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  select id into v_id from public.cash_reconciliations where request_id=p_request_id;
  if v_id is not null then
    if not exists(select 1 from public.cash_reconciliations where id=v_id and account_id=p_account_id
      and period_start=p_period_start and period_end=p_period_end
      and statement_balance_usd=round(p_statement_balance_usd,2)
      and notes is not distinct from nullif(trim(coalesce(p_notes,'')),'')) then
      raise exception 'Idempotency key was already used with different reconciliation data';
    end if;
    return v_id;
  end if;
  select a.opening_balance_usd+coalesce(sum(case when m.direction='in' then m.amount_usd else -m.amount_usd end),0)
    into v_ledger
  from public.financial_accounts a left join public.cash_movements m
    on m.account_id=a.id and m.movement_date<=p_period_end
  where a.id=p_account_id and a.is_active group by a.id;
  if v_ledger is null then raise exception 'Active financial account required'; end if;
  insert into public.cash_reconciliations(request_id,account_id,period_start,period_end,statement_balance_usd,ledger_balance_usd,difference_usd,notes,created_by)
  values(p_request_id,p_account_id,p_period_start,p_period_end,round(p_statement_balance_usd,2),v_ledger,
    round(p_statement_balance_usd,2)-v_ledger,nullif(trim(coalesce(p_notes,'')),''),(select auth.uid()))
  returning id into v_id;
  return v_id;
end $$;
revoke all on function public.record_cash_reconciliation(uuid,uuid,date,date,numeric,text) from public,anon;
grant execute on function public.record_cash_reconciliation(uuid,uuid,date,date,numeric,text) to authenticated;

commit;
