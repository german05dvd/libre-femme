-- LIBRE femme — bounded aggregate for exact finance dashboard totals (Phase 5)
begin;

create index if not exists orders_confirmed_at_finance_idx
  on public.orders(confirmed_at desc) where status = 'confirmed';

create or replace function public.admin_financial_summary(
  p_start_date date,
  p_end_date date
)
returns table (
  gross_sales_usd numeric,
  returned_sales_usd numeric,
  net_sales_usd numeric,
  net_cost_of_sales_usd numeric,
  gross_profit_usd numeric,
  landed_purchases_usd numeric,
  inventory_value_usd numeric,
  confirmed_orders bigint,
  received_purchases bigint,
  units_on_hand bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  if p_start_date is null or p_end_date is null or p_end_date < p_start_date then
    raise exception 'A valid inclusive date range is required';
  end if;
  if p_end_date - p_start_date > 730 then
    raise exception 'Financial summary range cannot exceed 731 days';
  end if;

  return query
  select
    coalesce(sum(s.gross_sales_usd), 0)::numeric,
    coalesce(sum(s.returned_sales_usd), 0)::numeric,
    coalesce(sum(s.net_sales_usd), 0)::numeric,
    coalesce(sum(s.net_cost_of_sales_usd), 0)::numeric,
    coalesce(sum(s.gross_profit_usd), 0)::numeric,
    coalesce((select sum(p.landed_cost_usd) from public.admin_financial_purchases p
      where p.purchase_date between p_start_date and p_end_date), 0)::numeric,
    coalesce((select sum(i.inventory_value_usd) from public.admin_financial_inventory i), 0)::numeric,
    count(s.order_id)::bigint,
    (select count(*) from public.admin_financial_purchases p
      where p.purchase_date between p_start_date and p_end_date)::bigint,
    coalesce((select sum(i.quantity_on_hand) from public.admin_financial_inventory i), 0)::bigint
  from public.admin_financial_sales s
  where s.confirmed_at >= p_start_date::timestamptz
    and s.confirmed_at < (p_end_date + 1)::timestamptz;
end;
$$;

revoke all on function public.admin_financial_summary(date, date) from public, anon;
grant execute on function public.admin_financial_summary(date, date) to authenticated;

commit;
