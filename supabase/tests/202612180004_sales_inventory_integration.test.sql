begin;

insert into auth.users (
  id, aud, role, email, encrypted_password, email_confirmed_at,
  created_at, updated_at, raw_app_meta_data, raw_user_meta_data
) values (
  'b1000000-0000-4000-8000-000000000001',
  'authenticated', 'authenticated', 'sales-pgtap@example.test', '',
  now(), now(), now(), '{}'::jsonb, '{}'::jsonb
);
insert into public.profiles (id, display_name, role)
values ('b1000000-0000-4000-8000-000000000001', 'Sales pgTAP', 'admin');
select set_config('request.jwt.claim.sub', 'b1000000-0000-4000-8000-000000000001', true);
select set_config('request.jwt.claims',
  '{"sub":"b1000000-0000-4000-8000-000000000001","role":"authenticated"}', true);

create temporary table sales_test_context (
  variant_id uuid,
  order_id uuid,
  order_item_id uuid,
  insufficient_order_id uuid,
  adjustment_id uuid
);

with product as (
  insert into public.products(name, slug, status)
  values ('Sales pgTAP fixture', 'sales-pgtap-fixture', 'draft')
  returning id
), variant as (
  insert into public.product_variants(product_id, sku, size, color, sale_price)
  select id, '', 'M', 'Black', 25 from product
  returning id
)
insert into sales_test_context(variant_id)
select id from variant;

insert into public.inventory_movements(
  variant_id, movement_type, quantity_delta, unit_cost_usd, created_by, note
)
select variant_id, 'adjustment_in', 5, 10, 'b1000000-0000-4000-8000-000000000001', 'Initial test stock'
from sales_test_context;

with new_order as (
  insert into public.orders(source, customer_name, created_by)
  values ('manual', 'Sales test customer', 'b1000000-0000-4000-8000-000000000001')
  returning id
), new_item as (
  insert into public.order_items(
    order_id, variant_id, sku_snapshot, product_name_snapshot,
    size_snapshot, color_snapshot, quantity, unit_sale_price_usd
  )
  select o.id, c.variant_id, v.sku, 'Sales pgTAP fixture', v.size, v.color, 2, 25
  from new_order o cross join sales_test_context c
  join public.product_variants v on v.id = c.variant_id
  returning id, order_id
)
update sales_test_context c
set order_id = i.order_id, order_item_id = i.id
from new_item i;

update public.orders set status='pending'
where id=(select order_id from sales_test_context);
select public.confirm_order(order_id) from sales_test_context;

select plan(18);

select is((select quantity_on_hand from public.inventory_stock where variant_id=(select variant_id from sales_test_context)), 3, 'confirmation deducts the exact sold quantity');
select is((select status from public.orders where id=(select order_id from sales_test_context)), 'confirmed', 'order reaches confirmed state only after movements are recorded');

do $$
declare rejected boolean := false;
begin
  begin
    perform public.confirm_order((select order_id from sales_test_context));
  exception when others then
    rejected := sqlerrm like 'Only pending orders can be confirmed%';
  end;
  perform set_config('sales_test.duplicate_confirm_rejected', rejected::text, true);
end;
$$;
select is(current_setting('sales_test.duplicate_confirm_rejected'), 'true', 'repeated confirmation is rejected without a second sale movement');
select is((select count(*) from public.inventory_movements where source_order_item_id=(select order_item_id from sales_test_context)), 1::bigint, 'one source sale movement exists per order line');

select public.create_inventory_return(
  'b3000000-0000-4000-8000-000000000001',
  (select order_id from sales_test_context),
  jsonb_build_array(jsonb_build_object('order_item_id',(select order_item_id from sales_test_context),'quantity',1)),
  'Partial return test'
);
select public.create_inventory_return(
  'b3000000-0000-4000-8000-000000000001',
  (select order_id from sales_test_context),
  jsonb_build_array(jsonb_build_object('order_item_id',(select order_item_id from sales_test_context),'quantity',1)),
  'Partial return test'
);
select is((select count(*) from public.inventory_returns where request_id='b3000000-0000-4000-8000-000000000001'),1::bigint,'repeated return request is stored once');
select is((select quantity_on_hand from public.inventory_stock where variant_id=(select variant_id from sales_test_context)),4,'repeated return request does not restore stock twice');
do $$
declare rejected boolean := false;
begin
  begin
    perform public.create_inventory_return(
      'b3000000-0000-4000-8000-000000000001',
      (select order_id from sales_test_context),
      jsonb_build_array(jsonb_build_object('order_item_id',(select order_item_id from sales_test_context),'quantity',2)),
      'Partial return test'
    );
  exception when others then
    rejected := sqlerrm = 'This return request id was already used with different data';
  end;
  perform set_config('sales_test.return_payload_mismatch_rejected', rejected::text, true);
end;
$$;
select is(current_setting('sales_test.return_payload_mismatch_rejected'),'true','return request key rejects a changed payload');
select is((select quantity_on_hand from public.inventory_stock where variant_id=(select variant_id from sales_test_context)), 4, 'partial return restores only the returned unit');
select is((select sum(quantity) from public.inventory_return_items where order_item_id=(select order_item_id from sales_test_context)), 1::bigint, 'return quantity is linked to the original sold line');
select is((select unit_cost_usd from public.inventory_return_items where order_item_id=(select order_item_id from sales_test_context)), 10::numeric, 'returned stock keeps the original FIFO cost');

do $$
declare rejected boolean := false;
begin
  begin
    perform public.create_inventory_return(
      'b3000000-0000-4000-8000-000000000002',
      (select order_id from sales_test_context),
      jsonb_build_array(jsonb_build_object('order_item_id',(select order_item_id from sales_test_context),'quantity',2)),
      'Excess return test'
    );
  exception when others then
    rejected := sqlerrm like 'Return quantity exceeds%';
  end;
  perform set_config('sales_test.excess_return_rejected', rejected::text, true);
end;
$$;
select is(current_setting('sales_test.excess_return_rejected'), 'true', 'return RPC rejects quantities above the unreturned balance');
select is((select quantity_on_hand from public.inventory_stock where variant_id=(select variant_id from sales_test_context)), 4, 'rejected return leaves stock unchanged');

select record_inventory_adjustment(
  'b2000000-0000-4000-8000-000000000001',
  (select variant_id from sales_test_context),
  'in', 1, 12, 'Count correction'
);
select is(
  record_inventory_adjustment(
    'b2000000-0000-4000-8000-000000000001',
    (select variant_id from sales_test_context),
    'in', 1, 12, 'Count correction'
  ),
  (select id from public.inventory_adjustments where request_id='b2000000-0000-4000-8000-000000000001'),
  'same adjustment request returns the original adjustment id'
);
select is((select count(*) from public.inventory_adjustments where request_id='b2000000-0000-4000-8000-000000000001'), 1::bigint, 'idempotent adjustment is stored once');
select is((select quantity_on_hand from public.inventory_stock where variant_id=(select variant_id from sales_test_context)), 5, 'adjustment increases stock exactly once');

with new_order as (
  insert into public.orders(source, customer_name, created_by)
  values ('manual', 'Insufficient stock test', 'b1000000-0000-4000-8000-000000000001')
  returning id
), new_item as (
  insert into public.order_items(order_id, variant_id, sku_snapshot, product_name_snapshot, quantity, unit_sale_price_usd)
  select o.id, c.variant_id, v.sku, 'Sales pgTAP fixture', 6, 25
  from new_order o cross join sales_test_context c join public.product_variants v on v.id=c.variant_id
  returning order_id
)
update sales_test_context c set insufficient_order_id=i.order_id from new_item i;
update public.orders set status='pending' where id=(select insufficient_order_id from sales_test_context);

do $$
declare rejected boolean := false;
begin
  begin
    perform public.confirm_order((select insufficient_order_id from sales_test_context));
  exception when others then
    rejected := sqlerrm like 'Insufficient stock for variant%';
  end;
  perform set_config('sales_test.insufficient_stock_rejected', rejected::text, true);
end;
$$;
select is(current_setting('sales_test.insufficient_stock_rejected'), 'true', 'confirmation rejects sales above available stock');
select is((select status from public.orders where id=(select insufficient_order_id from sales_test_context)), 'pending', 'failed confirmation leaves order pending');
select is((select quantity_on_hand from public.inventory_stock where variant_id=(select variant_id from sales_test_context)), 5, 'failed confirmation does not change stock');

select * from finish();
rollback;
