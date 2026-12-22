begin;

insert into auth.users (
  id, aud, role, email, encrypted_password, email_confirmed_at,
  created_at, updated_at, raw_app_meta_data, raw_user_meta_data
) values (
  'b5000000-0000-4000-8000-000000000001',
  'authenticated', 'authenticated', 'finance-pgtap@example.test', '',
  now(), now(), now(), '{}'::jsonb, '{}'::jsonb
);
insert into public.profiles(id, display_name, role)
values ('b5000000-0000-4000-8000-000000000001', 'Finance pgTAP', 'admin');
select set_config('request.jwt.claim.sub', 'b5000000-0000-4000-8000-000000000001', true);
select set_config('request.jwt.claims',
  '{"sub":"b5000000-0000-4000-8000-000000000001","role":"authenticated"}', true);

create temporary table finance_test_context(variant_id uuid, order_id uuid, order_item_id uuid);

with p as (
  insert into public.products(name, slug, status)
  values ('Finance pgTAP fixture', 'finance-pgtap-fixture', 'draft')
  returning id
), v as (
  insert into public.product_variants(product_id, sku, size, color, sale_price)
  select id, '', 'M', 'Navy', 25 from p
  returning id
)
insert into finance_test_context(variant_id) select id from v;

insert into public.inventory_movements(variant_id,movement_type,quantity_delta,unit_cost_usd,created_by,note)
select variant_id,'adjustment_in',5,10,'b5000000-0000-4000-8000-000000000001','Finance test opening stock'
from finance_test_context;

with o as (
  insert into public.orders(source, customer_name, created_by)
  values ('manual','Finance test customer','b5000000-0000-4000-8000-000000000001')
  returning id
), oi as (
  insert into public.order_items(order_id,variant_id,sku_snapshot,product_name_snapshot,
    quantity,unit_sale_price_usd)
  select o.id,c.variant_id,v.sku,'Finance pgTAP fixture',2,25
  from o cross join finance_test_context c
  join public.product_variants v on v.id=c.variant_id
  returning id,order_id
)
update finance_test_context c set order_id=oi.order_id,order_item_id=oi.id from oi;

update public.orders set status='pending' where id=(select order_id from finance_test_context);
select public.confirm_order(order_id) from finance_test_context;
select public.create_inventory_return(
  'b5000000-0000-4000-8000-000000000002',
  (select order_id from finance_test_context),
  jsonb_build_array(jsonb_build_object('order_item_id',(select order_item_id from finance_test_context),'quantity',1)),
  'Finance reporting return'
);

insert into public.purchases(reference,purchase_date,status,created_by)
values ('FINANCE-PG-001',current_date,'draft','b5000000-0000-4000-8000-000000000001');
insert into public.purchase_items(purchase_id,variant_id,quantity,unit_cost,unit_sale_price_usd)
select p.id,c.variant_id,3,8,25
from public.purchases p cross join finance_test_context c
where p.reference='FINANCE-PG-001';
insert into public.purchase_expenses(purchase_id,category,description,amount_usd,allocation_method)
select id,'other','Finance test freight',6,'quantity'
from public.purchases where reference='FINANCE-PG-001';
update public.purchases set status='ordered' where reference='FINANCE-PG-001';
update public.purchases set status='received' where reference='FINANCE-PG-001';

select plan(8);
select is((select gross_sales_usd from public.admin_financial_sales where order_id=(select order_id from finance_test_context)),50::numeric,'gross sales use confirmed order snapshots');
select is((select returned_sales_usd from public.admin_financial_sales where order_id=(select order_id from finance_test_context)),25::numeric,'returns reduce revenue using original sale price');
select is((select net_sales_usd from public.admin_financial_sales where order_id=(select order_id from finance_test_context)),25::numeric,'net sales subtract returns');
select is((select original_fifo_cost_usd from public.admin_financial_sales where order_id=(select order_id from finance_test_context)),20::numeric,'COGS uses actual FIFO allocations');
select is((select returned_fifo_cost_usd from public.admin_financial_sales where order_id=(select order_id from finance_test_context)),10::numeric,'returned cost reverses historical FIFO cost');
select is((select gross_profit_usd from public.admin_financial_sales where order_id=(select order_id from finance_test_context)),15::numeric,'gross profit is net sales less net FIFO COGS');
select is((select landed_cost_usd from public.admin_financial_purchases where reference='FINANCE-PG-001'),30::numeric,'purchase reporting includes allocated landed costs once');
select is((select net_sales_usd from public.admin_financial_summary(current_date,current_date)),25::numeric,'bounded summary RPC returns exact net sales for the selected period');
select * from finish();
rollback;
