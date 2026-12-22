-- LIBRE femme — read-only financial reporting (Phase 5)
-- Additive views only. Never apply to remote Supabase without explicit approval.
begin;

create or replace view public.admin_financial_sales as
with sales as (
  select
    o.id as order_id,
    o.confirmed_at,
    o.source,
    o.customer_name,
    count(oi.id)::integer as line_count,
    coalesce(sum(oi.quantity), 0)::integer as units_sold,
    coalesce(sum(oi.line_total_usd), 0)::numeric(14,2) as gross_sales_usd
  from public.orders o
  join public.order_items oi on oi.order_id = o.id
  where o.status = 'confirmed'
  group by o.id, o.confirmed_at, o.source, o.customer_name
),
sale_costs as (
  select
    im.source_order_item_id as order_item_id,
    round(sum(a.quantity * a.unit_cost_usd), 2)::numeric(14,2) as fifo_cost_usd
  from public.inventory_movements im
  join public.inventory_cost_allocations a on a.sale_movement_id = im.id
  where im.movement_type = 'sale'
  group by im.source_order_item_id
),
cost_by_order as (
  select oi.order_id,
    coalesce(sum(sc.fifo_cost_usd), 0)::numeric(14,2) as original_cost_usd
  from public.order_items oi
  left join sale_costs sc on sc.order_item_id = oi.id
  group by oi.order_id
),
returns_by_order as (
  select
    ir.order_id,
    coalesce(sum(iri.quantity), 0)::integer as units_returned,
    coalesce(sum(iri.quantity * oi.unit_sale_price_usd), 0)::numeric(14,2) as returned_sales_usd,
    coalesce(sum(iri.quantity * iri.unit_cost_usd), 0)::numeric(14,2) as returned_cost_usd
  from public.inventory_returns ir
  join public.inventory_return_items iri on iri.return_id = ir.id
  join public.order_items oi on oi.id = iri.order_item_id
  group by ir.order_id
)
select
  s.order_id,
  s.confirmed_at,
  s.source,
  s.customer_name,
  s.line_count,
  s.units_sold,
  coalesce(r.units_returned, 0)::integer as units_returned,
  s.gross_sales_usd,
  coalesce(r.returned_sales_usd, 0)::numeric(14,2) as returned_sales_usd,
  (s.gross_sales_usd - coalesce(r.returned_sales_usd, 0))::numeric(14,2) as net_sales_usd,
  coalesce(c.original_cost_usd, 0)::numeric(14,2) as original_fifo_cost_usd,
  coalesce(r.returned_cost_usd, 0)::numeric(14,2) as returned_fifo_cost_usd,
  (coalesce(c.original_cost_usd, 0) - coalesce(r.returned_cost_usd, 0))::numeric(14,2) as net_cost_of_sales_usd,
  (s.gross_sales_usd - coalesce(r.returned_sales_usd, 0)
    - coalesce(c.original_cost_usd, 0) + coalesce(r.returned_cost_usd, 0))::numeric(14,2) as gross_profit_usd
from sales s
left join cost_by_order c on c.order_id = s.order_id
left join returns_by_order r on r.order_id = s.order_id
where public.is_admin();

create or replace view public.admin_financial_purchases as
select
  p.id as purchase_id,
  p.purchase_date,
  p.reference,
  p.supplier_id,
  s.name as supplier_name,
  count(pi.id)::integer as line_count,
  coalesce(sum(pi.quantity), 0)::integer as units_received,
  coalesce(sum(pi.quantity * pi.unit_cost * p.exchange_rate_to_usd), 0)::numeric(14,2) as merchandise_cost_usd,
  coalesce(sum(pi.allocated_cost_usd), 0)::numeric(14,2) as allocated_expenses_usd,
  coalesce(sum(pi.quantity * pi.unit_cost * p.exchange_rate_to_usd + pi.allocated_cost_usd), 0)::numeric(14,2) as landed_cost_usd
from public.purchases p
left join public.suppliers s on s.id = p.supplier_id
left join public.purchase_items pi on pi.purchase_id = p.id
where p.status = 'received'
  and public.is_admin()
group by p.id, p.purchase_date, p.reference, p.supplier_id, s.name;

create or replace view public.admin_financial_inventory as
select
  v.id as variant_id,
  v.sku,
  p.id as product_id,
  p.name as product_name,
  v.color,
  v.size,
  coalesce(st.quantity_on_hand, 0)::integer as quantity_on_hand,
  coalesce(st.average_cost_usd, 0)::numeric(14,4) as average_cost_usd,
  round(coalesce(st.quantity_on_hand, 0) * coalesce(st.average_cost_usd, 0), 2)::numeric(14,2) as inventory_value_usd
from public.product_variants v
join public.products p on p.id = v.product_id
left join public.inventory_stock st on st.variant_id = v.id
where public.is_admin();

revoke all on public.admin_financial_sales, public.admin_financial_purchases,
  public.admin_financial_inventory from public, anon, authenticated;
grant select on public.admin_financial_sales, public.admin_financial_purchases,
  public.admin_financial_inventory to authenticated;

commit;
