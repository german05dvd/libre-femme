begin;

create temporary table entry_test_context (
  product_id uuid,
  variant_a uuid,
  variant_b uuid,
  supplier_id uuid,
  request_id uuid,
  purchase_id uuid,
  legacy_purchase_id uuid,
  retry_rejected boolean default false
);

insert into auth.users (
  id, aud, role, email, encrypted_password, email_confirmed_at,
  created_at, updated_at, raw_app_meta_data, raw_user_meta_data
) values (
  'a1000000-0000-4000-8000-000000000001',
  'authenticated', 'authenticated', 'entries-pgtap@example.test', '',
  now(), now(), now(), '{}'::jsonb, '{}'::jsonb
);

insert into public.profiles (id, display_name, role)
values ('a1000000-0000-4000-8000-000000000001', 'Entries pgTAP', 'admin');

select set_config('request.jwt.claim.sub', 'a1000000-0000-4000-8000-000000000001', true);
select set_config('request.jwt.claims',
  '{"sub":"a1000000-0000-4000-8000-000000000001","role":"authenticated"}', true);

with product as (
  insert into public.products (name, slug, status)
  values ('Entries pgTAP fixture', 'entries-pgtap-fixture', 'draft')
  returning id
), variants as (
  insert into public.product_variants (product_id, sku, size, color, sale_price, weight_lb)
  select product.id, '', sizes.size, 'Black', sizes.sale_price, sizes.weight_lb
  from product
  cross join (values ('S', 30::numeric, 1::numeric), ('M', 40::numeric, 2::numeric))
    as sizes(size, sale_price, weight_lb)
  returning id, size
), supplier as (
  insert into public.suppliers (name)
  values ('Entries pgTAP supplier')
  returning id
)
insert into entry_test_context (product_id, variant_a, variant_b, supplier_id, request_id)
select product.id,
  (select id from variants where size='S'),
  (select id from variants where size='M'),
  supplier.id,
  'a2000000-0000-4000-8000-000000000001'
from product cross join supplier;

create temporary table entry_test_payload as
select
  jsonb_build_array(
    jsonb_build_object('variant_id', variant_a, 'quantity', 2, 'unit_cost', 10, 'unit_sale_price', 30),
    jsonb_build_object('variant_id', variant_b, 'quantity', 1, 'unit_cost', 20, 'unit_sale_price', 40)
  ) as items,
  jsonb_build_array(
    jsonb_build_object('category','agency','description','Agency fee','amount_usd',5,'allocation_method','purchase_value'),
    jsonb_build_object('category','freight','description','Freight fee','amount_usd',3,'allocation_method','weight')
  ) as expenses
from entry_test_context;

update entry_test_context
set purchase_id = public.save_purchase_entry(
  null,
  request_id,
  supplier_id,
  'TEST-ENTRY-001',
  current_date,
  'Atomic receipt fixture',
  (select items from entry_test_payload),
  (select expenses from entry_test_payload)
);

select plan(15);

select ok((select status='draft' from public.purchases p join entry_test_context c on c.purchase_id=p.id),
  'save RPC creates a draft purchase');
select ok((select count(*)=2 from public.purchase_items pi join entry_test_context c on c.purchase_id=pi.purchase_id),
  'save RPC persists all variant lines in one purchase');
select ok((select count(*)=2 from public.purchase_expenses pe join entry_test_context c on c.purchase_id=pe.purchase_id),
  'save RPC persists all expenses in the same transaction');

select ok(
  public.save_purchase_entry(
    null,
    c.request_id,
    c.supplier_id,
    'TEST-ENTRY-001',
    current_date,
    'Atomic receipt fixture',
    (select items from entry_test_payload),
    (select expenses from entry_test_payload)
  ) = c.purchase_id,
  'retry with identical idempotency key returns the same purchase'
)
from entry_test_context c;

do $$
declare
  c entry_test_context%rowtype;
  rejected boolean := false;
begin
  select * into c from entry_test_context;
  begin
    perform public.save_purchase_entry(
      null, c.request_id, c.supplier_id, 'DIFFERENT-REFERENCE',
      current_date, 'Changed payload',
      (select items from entry_test_payload),
      (select expenses from entry_test_payload)
    );
  exception when others then
    if sqlerrm like 'This request id was already used%' then
      rejected := true;
    else
      raise;
    end if;
  end;
  update entry_test_context set retry_rejected = rejected;
end;
$$;

select ok((select retry_rejected from entry_test_context),
  'reusing an idempotency key with a different payload is rejected');

select public.confirm_purchase_receipt(purchase_id) from entry_test_context;
select public.confirm_purchase_receipt(purchase_id) from entry_test_context;

select ok((select status='received' from public.purchases p join entry_test_context c on c.purchase_id=p.id),
  'receipt RPC transitions the purchase to received');
select ok((select count(*)=2 from public.inventory_movements im join public.purchase_items pi on pi.id=im.source_purchase_item_id join entry_test_context c on c.purchase_id=pi.purchase_id),
  'receipt creates exactly one immutable stock movement per purchase line');
select ok((select count(*)=2 and sum(l.unit_cost_usd)=36 from public.inventory_cost_layers l join public.inventory_movements im on im.id=l.source_movement_id join public.purchase_items pi on pi.id=im.source_purchase_item_id join entry_test_context c on c.purchase_id=pi.purchase_id),
  'FIFO layers include the exact landed unit costs after expense allocation');
select ok((select sum(allocated_cost_usd)=8 from public.purchase_items pi join entry_test_context c on c.purchase_id=pi.purchase_id),
  'allocated additional costs reconcile exactly to the expense total');
select ok((select v.sale_price=30 from public.product_variants v join entry_test_context c on c.variant_a=v.id),
  'receipt applies the sale price snapshot to the first variant');
select ok((select s.quantity_on_hand=2 from public.inventory_stock s join entry_test_context c on c.variant_a=s.variant_id),
  'receipt updates the stock balance for the first variant');
select ok((select v.sale_price=40 from public.product_variants v join entry_test_context c on c.variant_b=v.id),
  'receipt applies the sale price snapshot to the second variant');
select ok((select count(*)=2 from public.inventory_movements im join public.purchase_items pi on pi.id=im.source_purchase_item_id join entry_test_context c on c.purchase_id=pi.purchase_id),
  'repeating receipt confirmation does not duplicate stock movements');

-- Regression: the previous AdminPurchases screen creates lines without a
-- sale-price snapshot. The receipt trigger must snapshot the current catalog
-- price and preserve the old workflow during the transition.
update entry_test_context
set legacy_purchase_id = (
  select p.id
  from public.purchases p
  where p.reference = 'LEGACY-ENTRY-001'
);

insert into public.purchases (supplier_id, reference, created_by)
select supplier_id, 'LEGACY-ENTRY-002', 'a1000000-0000-4000-8000-000000000001'
from entry_test_context;

insert into public.purchase_items (purchase_id, variant_id, quantity, unit_cost)
select c.legacy_purchase_id, c.variant_a, 1, 7
from entry_test_context c;

update public.purchases
set status='ordered'
where reference='LEGACY-ENTRY-002';
update public.purchases
set status='received'
where reference='LEGACY-ENTRY-002';

select ok((select pi.unit_sale_price_usd=30
  from public.purchase_items pi join entry_test_context c on c.legacy_purchase_id=pi.purchase_id),
  'legacy purchase lines snapshot the current catalog sale price on receipt');
select ok((select s.quantity_on_hand=3
  from public.inventory_stock s join entry_test_context c on c.variant_a=s.variant_id),
  'legacy purchase receipt remains integrated with the shared inventory ledger');

select * from finish();
rollback;
