begin;
select plan(34);

select ok(
  (select reloptions @> array['security_invoker=true'] from pg_class where oid='public.admin_cashflow_accounts'::regclass),
  'cashflow account view runs with invoker permissions'
);
select ok(
  (select reloptions @> array['security_invoker=true'] from pg_class where oid='public.admin_cashflow_expenses'::regclass),
  'cashflow expense view runs with invoker permissions'
);
select ok(
  (select reloptions @> array['security_invoker=true'] from pg_class where oid='public.admin_cashflow_orders'::regclass),
  'cashflow order view runs with invoker permissions'
);
select ok(
  (select reloptions @> array['security_invoker=true'] from pg_class where oid='public.admin_cashflow_payments'::regclass),
  'cashflow payment view runs with invoker permissions'
);
select ok(
  (select reloptions @> array['security_invoker=true'] from pg_class where oid='public.admin_cashflow_summary'::regclass),
  'cashflow summary view runs with invoker permissions'
);
select ok(
  (select reloptions @> array['security_invoker=true'] from pg_class where oid='public.admin_financial_entries'::regclass),
  'manual financial view runs with invoker permissions'
);
select ok(
  (select reloptions @> array['security_invoker=true'] from pg_class where oid='public.admin_financial_inventory'::regclass),
  'financial inventory view runs with invoker permissions'
);
select ok(
  (select reloptions @> array['security_invoker=true'] from pg_class where oid='public.admin_financial_purchases'::regclass),
  'financial purchases view runs with invoker permissions'
);
select ok(
  (select reloptions @> array['security_invoker=true'] from pg_class where oid='public.admin_financial_sales'::regclass),
  'financial sales view runs with invoker permissions'
);
select ok(
  (select reloptions @> array['security_invoker=true'] from pg_class where oid='public.admin_inventory_register'::regclass),
  'inventory register view runs with invoker permissions'
);
select ok(
  (select reloptions @> array['security_invoker=true'] from pg_class where oid='public.public_catalog_products'::regclass),
  'public products view runs with invoker permissions'
);
select ok(
  (select reloptions @> array['security_invoker=true'] from pg_class where oid='public.public_catalog_variants'::regclass),
  'public variants view runs with invoker permissions'
);
select ok(
  (select reloptions @> array['security_invoker=true'] from pg_class where oid='public.public_catalog_images'::regclass),
  'public images view runs with invoker permissions'
);
select ok(
  (select reloptions @> array['security_invoker=true'] from pg_class where oid='public.public_catalog_variant_colors'::regclass),
  'public color view runs with invoker permissions'
);
select ok(
  (select reloptions @> array['security_invoker=true'] from pg_class where oid='public.public_catalog_variant_images'::regclass),
  'public color images view runs with invoker permissions'
);
select ok(
  (select reloptions @> array['security_invoker=true'] from pg_class where oid='public.public_catalog_variant_sku_images'::regclass),
  'public SKU images view runs with invoker permissions'
);
select ok(
  exists (select 1 from pg_policies where schemaname='public' and tablename='products' and policyname='products_public_catalog_select'),
  'published products have a public RLS policy'
);
select ok(
  exists (select 1 from pg_policies where schemaname='public' and tablename='product_variants' and policyname='product_variants_public_catalog_select'),
  'active variants of published products have a public RLS policy'
);
select ok(
  exists (select 1 from pg_policies where schemaname='public' and tablename='product_images' and policyname='product_images_public_catalog_select'),
  'published product images have a public RLS policy'
);
select ok(
  exists (select 1 from pg_policies where schemaname='public' and tablename='inventory_stock' and policyname='inventory_stock_public_catalog_select'),
  'stock quantities are limited to published active variants'
);
select ok(
  has_column_privilege('anon','public.inventory_stock','quantity_on_hand','SELECT'),
  'anon may read only the stock quantity required by the public catalog'
);
select ok(
  not has_column_privilege('anon','public.inventory_stock','average_cost_usd','SELECT'),
  'anon cannot read internal inventory cost'
);

select ok(not has_function_privilege('anon','public.apply_fifo_cost_layers()','EXECUTE'),'anon cannot call FIFO trigger function as RPC');
select ok(not has_function_privilege('authenticated','public.apply_fifo_cost_layers()','EXECUTE'),'authenticated cannot call FIFO trigger function as RPC');
select ok(not has_function_privilege('anon','public.apply_inventory_movement()','EXECUTE'),'anon cannot call stock trigger function as RPC');
select ok(not has_function_privilege('authenticated','public.apply_inventory_movement()','EXECUTE'),'authenticated cannot call stock trigger function as RPC');
select ok(not has_function_privilege('anon','public.ensure_variant_stock_row()','EXECUTE'),'anon cannot call variant stock trigger function as RPC');
select ok(not has_function_privilege('authenticated','public.ensure_variant_stock_row()','EXECUTE'),'authenticated cannot call variant stock trigger function as RPC');
select ok(not has_function_privilege('anon','public.prepare_purchase_costs_before_receipt()','EXECUTE'),'anon cannot call purchase preparation trigger as RPC');
select ok(not has_function_privilege('authenticated','public.prepare_purchase_costs_before_receipt()','EXECUTE'),'authenticated cannot call purchase preparation trigger as RPC');
select ok(not has_function_privilege('anon','public.receive_purchase_into_inventory()','EXECUTE'),'anon cannot call receiving trigger as RPC');
select ok(not has_function_privilege('authenticated','public.receive_purchase_into_inventory()','EXECUTE'),'authenticated cannot call receiving trigger as RPC');
select ok(not has_function_privilege('anon','public.is_admin()','EXECUTE'),'anon cannot call admin-check function');
select ok(has_function_privilege('authenticated','public.is_admin()','EXECUTE'),'authenticated can evaluate admin-check RLS policies');

select * from finish();
rollback;
