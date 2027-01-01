begin;

insert into auth.users (
  id, aud, role, email, encrypted_password, email_confirmed_at,
  created_at, updated_at, raw_app_meta_data, raw_user_meta_data
) values (
  'c1000000-0000-4000-8000-000000000001',
  'authenticated', 'authenticated', 'erp-workflows@example.test', '',
  now(), now(), now(), '{}'::jsonb, '{}'::jsonb
);
insert into public.profiles (id, display_name, role)
values ('c1000000-0000-4000-8000-000000000001', 'ERP workflows', 'admin');
select set_config('request.jwt.claim.sub', 'c1000000-0000-4000-8000-000000000001', true);
select set_config('request.jwt.claims', '{"sub":"c1000000-0000-4000-8000-000000000001","role":"authenticated"}', true);

create temporary table erp_test_context (
  product_id uuid,
  variant_a uuid,
  variant_b uuid,
  purchase_id uuid,
  sale_id uuid,
  replacement_variant_id uuid,
  request_id uuid
);

with product as (
  insert into public.products(name, slug, status)
  values ('ERP workflow fixture', 'erp-workflow-fixture', 'published')
  returning id
), variants as (
  insert into public.product_variants(product_id, sku, size, color, sale_price, weight_lb)
  select product.id, '', size_value, 'Black', sale_price, weight_lb
  from product
  cross join (values ('S', 30::numeric, 1::numeric), ('M', 40::numeric, 3::numeric))
    as item(size_value, sale_price, weight_lb)
  returning id, size
)
insert into erp_test_context(product_id, variant_a, variant_b, request_id)
select product.id,
  (select id from variants where size='S'),
  (select id from variants where size='M'),
  'c2000000-0000-4000-8000-000000000001'
from product;

select plan(29);

select has_column('public','orders','sale_request_id','sales have an idempotency key');
select has_table('public','purchase_duty_batches','post-receipt duty batches are stored separately');
select has_table('public','purchase_duty_batch_allocations','duty batches preserve their allocation audit');
select ok(exists (select 1 from pg_indexes where schemaname='public' and tablename='purchase_duty_batches' and indexname='purchase_duty_batches_created_by_idx'),'duty batch creator foreign key has a supporting index');
select has_column('public','purchase_items','weight_lb_snapshot','each receipt line preserves the unit weight used in future landed-cost allocations');
select has_function('public','register_purchase_receipt',array['uuid','date','text','jsonb'],'receiving is an atomic admin operation');
select has_function('public','record_purchase_duty_batch',array['uuid','uuid','date','numeric','numeric'],'late import duty can be posted to a received purchase');
select has_function('public','register_sale',array['uuid','timestamp with time zone','text','jsonb'],'sales are created and confirmed atomically');
select has_function('public','add_inventory_variant',array['uuid','text','text','text','numeric','numeric'],'receiving can add a fresh SKU to an existing product');
select has_function('public','revise_inventory_variant',array['uuid','text','text','text','numeric','numeric'],'variant attribute edits preserve historical SKU values');

update erp_test_context
set purchase_id = public.register_purchase_receipt(
  request_id, current_date, 'First commercial receipt',
  jsonb_build_array(
    jsonb_build_object('variant_id',variant_a,'quantity',2,'unit_cost',10,'unit_sale_price',30,'weight_lb',1),
    jsonb_build_object('variant_id',variant_b,'quantity',1,'unit_cost',20,'unit_sale_price',40,'weight_lb',3)
  )
);

select is((select p.status from public.purchases p join erp_test_context c on c.purchase_id=p.id),'received','registering an entry receives it in the same operation');
select is((select count(*) from public.purchase_items pi join erp_test_context c on c.purchase_id=pi.purchase_id),2::bigint,'the receipt stores all variant rows');
select is((select sum(quantity_on_hand) from public.inventory_stock where variant_id in (select variant_a from erp_test_context union select variant_b from erp_test_context)),3::bigint,'the receipt updates stock exactly once');
select is((select public.register_purchase_receipt(request_id,current_date,'First commercial receipt',
  jsonb_build_array(
    jsonb_build_object('variant_id',variant_a,'quantity',2,'unit_cost',10,'unit_sale_price',30,'weight_lb',1),
    jsonb_build_object('variant_id',variant_b,'quantity',1,'unit_cost',20,'unit_sale_price',40,'weight_lb',3)
  )) from erp_test_context), (select purchase_id from erp_test_context),'repeating the same receipt request returns the original purchase');

select record_purchase_duty_batch('c3000000-0000-4000-8000-000000000001',
  (select purchase_id from erp_test_context), current_date, 10, 4);
select is((select sum(allocated_amount_usd) from public.purchase_duty_batch_allocations a
  join public.purchase_duty_batches b on b.id=a.batch_id
  join erp_test_context c on c.purchase_id=b.purchase_id),10::numeric,'first import duty is fully allocated');
select is((select sum(allocated_cost_usd) from public.purchase_items pi
  join erp_test_context c on c.purchase_id=pi.purchase_id),10::numeric,'duty increases landed purchase cost');
select is((select l.unit_cost_usd from public.inventory_cost_layers l
  join public.inventory_movements im on im.id=l.source_movement_id
  join public.purchase_items pi on pi.id=im.source_purchase_item_id
  join erp_test_context c on c.purchase_id=pi.purchase_id
  where pi.variant_id=c.variant_a),12::numeric,'duty is allocated by received unit weight for the first variant');
select is((select l.unit_cost_usd from public.inventory_cost_layers l
  join public.inventory_movements im on im.id=l.source_movement_id
  join public.purchase_items pi on pi.id=im.source_purchase_item_id
  join erp_test_context c on c.purchase_id=pi.purchase_id
  where pi.variant_id=c.variant_b),26::numeric,'duty is allocated by received unit weight for the second variant');

select record_purchase_duty_batch('c3000000-0000-4000-8000-000000000002',
  (select purchase_id from erp_test_context), current_date + 1, 5, 2);
select is((select count(*) from public.purchase_duty_batches b join erp_test_context c on c.purchase_id=b.purchase_id),2::bigint,'multiple duty arrivals can be recorded for one purchase');
select is((select sum(allocated_cost_usd) from public.purchase_items pi join erp_test_context c on c.purchase_id=pi.purchase_id),15::numeric,'multiple duty batches compound the landed cost');
select is((select round(average_cost_usd,4) from public.inventory_stock where variant_id=(select variant_a from erp_test_context)),13::numeric,'inventory average cost is recalculated after a later duty batch');

update erp_test_context
set sale_id = public.register_sale(
  'c4000000-0000-4000-8000-000000000001',
  now() - interval '2 hours',
  'Internal sale fixture',
  jsonb_build_array(
    jsonb_build_object('variant_id',variant_a,'quantity',2),
    jsonb_build_object('variant_id',variant_b,'quantity',1)
  )
);
select is((select status from public.orders o join erp_test_context c on c.sale_id=o.id),'confirmed','sale is confirmed by the single register action');
select is((select created_at from public.orders o join erp_test_context c on c.sale_id=o.id),now() - interval '2 hours','sale history keeps the operator selected timestamp');
select is((select customer_name is null and customer_phone is null from public.orders o join erp_test_context c on c.sale_id=o.id),true,'sale does not require customer name or phone');
select is((select sum(quantity_on_hand) from public.inventory_stock where variant_id in (select variant_a from erp_test_context union select variant_b from erp_test_context)),0::bigint,'confirmed sale deducts the cart exactly once');
select is((select public.register_sale('c4000000-0000-4000-8000-000000000001',now() - interval '2 hours','Internal sale fixture',
  jsonb_build_array(
    jsonb_build_object('variant_id',variant_a,'quantity',2),
    jsonb_build_object('variant_id',variant_b,'quantity',1)
  )) from erp_test_context), (select sale_id from erp_test_context),'sale retry returns the original confirmed sale');

update erp_test_context
set replacement_variant_id = public.revise_inventory_variant(
  variant_a, 'Charcoal', '#333333', 'S', 31, 1
);
select isnt((select pv.sku from public.product_variants pv join erp_test_context c on c.variant_a=pv.id),
  (select pv.sku from public.product_variants pv join erp_test_context c on c.replacement_variant_id=pv.id),
  'changing a variant attribute generates a new SKU');
select is((select is_active from public.product_variants where id=(select variant_a from erp_test_context)),false,'old SKU is retired when no stock remains');
select is((select is_active from public.product_variants where id=(select replacement_variant_id from erp_test_context)),true,'replacement SKU is active');

select * from finish();
rollback;
