begin;
select plan(18);

select is(
  (select count(*)::integer from pg_indexes
   where schemaname='public'
     and indexname in ('cash_movements_created_by_idx','cash_reconciliations_account_idx','cash_reconciliations_created_by_idx','customer_payments_account_idx','customer_payments_created_by_idx','customer_refunds_created_by_idx','expense_payments_account_idx','expense_payments_created_by_idx','financial_accounts_created_by_idx','inventory_adjustments_created_by_idx','inventory_adjustments_variant_idx','inventory_cost_allocations_cost_layer_idx','inventory_cost_layers_variant_fk_idx','inventory_movements_created_by_idx','inventory_return_items_return_idx','inventory_return_items_variant_idx','inventory_returns_created_by_idx','manual_register_entries_confirmed_by_idx','manual_register_entries_created_by_idx','manual_register_lines_variant_idx','operating_expenses_created_by_idx','orders_confirmed_by_idx','orders_created_by_idx','product_images_variant_product_idx','purchases_created_by_idx')),
  25,
  'all 24 missing foreign-key indexes were added'
);

select is(
  (select count(*)::integer from pg_indexes
   where schemaname='public'
     and indexname in ('cash_movements_created_by_idx','cash_reconciliations_account_idx','cash_reconciliations_created_by_idx','customer_payments_account_idx','customer_payments_created_by_idx','customer_refunds_created_by_idx','expense_payments_account_idx','expense_payments_created_by_idx','financial_accounts_created_by_idx','inventory_adjustments_created_by_idx','inventory_adjustments_variant_idx','inventory_cost_allocations_cost_layer_idx','inventory_cost_layers_variant_fk_idx','inventory_movements_created_by_idx','inventory_return_items_return_idx','inventory_return_items_variant_idx','inventory_returns_created_by_idx','manual_register_entries_confirmed_by_idx','manual_register_entries_created_by_idx','manual_register_lines_variant_idx','operating_expenses_created_by_idx','orders_confirmed_by_idx','orders_created_by_idx','product_images_variant_product_idx','purchases_created_by_idx')),
  25,
  'all 25 foreign-key supporting indexes exist'
);

select ok(
  not exists (
    select 1 from pg_index i
    join pg_class x on x.oid=i.indexrelid
    join pg_namespace n on n.oid=x.relnamespace
    where n.nspname='public'
      and x.relname in ('cash_movements_created_by_idx','cash_reconciliations_account_idx','cash_reconciliations_created_by_idx','customer_payments_account_idx','customer_payments_created_by_idx','customer_refunds_created_by_idx','expense_payments_account_idx','expense_payments_created_by_idx','financial_accounts_created_by_idx','inventory_adjustments_created_by_idx','inventory_adjustments_variant_idx','inventory_cost_allocations_cost_layer_idx','inventory_cost_layers_variant_fk_idx','inventory_movements_created_by_idx','inventory_return_items_return_idx','inventory_return_items_variant_idx','inventory_returns_created_by_idx','manual_register_entries_confirmed_by_idx','manual_register_entries_created_by_idx','manual_register_lines_variant_idx','operating_expenses_created_by_idx','orders_confirmed_by_idx','orders_created_by_idx','product_images_variant_product_idx','purchases_created_by_idx')
      and (not i.indisvalid or i.indpred is not null)
  ),
  'all foreign-key support indexes are valid and non-partial'
);

select ok(
  not exists (
    select 1 from pg_class
    where oid = to_regclass('public.product_images_color_position_idx')
  ) and exists (
    select 1 from pg_class
    where oid = to_regclass('public.product_images_product_color_position_idx')
  ),
  'duplicate product image color/position index removed, equivalent index retained'
);

select is(
  (select count(*)::integer
   from (
     select tablename, cmd, roles
     from pg_policies
     where schemaname = 'public'
     group by tablename, cmd, roles
     having count(*) > 1
   ) duplicate_policies),
  0,
  'no public table has duplicate permissive policies for the same role and command'
);

select is(
  (select count(*)::integer from pg_policies
   where schemaname = 'public' and tablename = 'products'
     and roles @> array['authenticated']::name[] and cmd = 'SELECT'),
  1,
  'products has one authenticated SELECT policy'
);
select is(
  (select count(*)::integer from pg_policies
   where schemaname = 'public' and tablename = 'product_variants'
     and roles @> array['authenticated']::name[] and cmd = 'SELECT'),
  1,
  'variants has one authenticated SELECT policy'
);
select is(
  (select count(*)::integer from pg_policies
   where schemaname = 'public' and tablename = 'product_images'
     and roles @> array['authenticated']::name[] and cmd = 'SELECT'),
  1,
  'images has one authenticated SELECT policy'
);
select is(
  (select count(*)::integer from pg_policies
   where schemaname = 'public' and tablename = 'inventory_stock'
     and roles @> array['authenticated']::name[] and cmd = 'SELECT'),
  1,
  'stock has one authenticated SELECT policy'
);

select is(
  (select count(*)::integer from pg_policies
   where schemaname = 'public'
     and tablename in ('products','product_variants','product_images')
     and roles @> array['authenticated']::name[]
     and cmd in ('INSERT','UPDATE','DELETE')
     and (coalesce(qual,'') like '%is_admin%' or coalesce(with_check,'') like '%is_admin%')),
  9,
  'catalog mutations retain nine admin-only insert/update/delete policies'
);

select ok(
  exists (select 1 from pg_policies where schemaname='public' and tablename='products'
          and policyname='products_public_catalog_select' and roles = array['anon']::name[]),
  'only anonymous users use the public products policy'
);
select ok(
  exists (select 1 from pg_policies where schemaname='public' and tablename='product_variants'
          and policyname='product_variants_public_catalog_select' and roles = array['anon']::name[]),
  'only anonymous users use the public variants policy'
);
select ok(
  exists (select 1 from pg_policies where schemaname='public' and tablename='product_images'
          and policyname='product_images_public_catalog_select' and roles = array['anon']::name[]),
  'only anonymous users use the public image policy'
);
select ok(
  exists (select 1 from pg_policies where schemaname='public' and tablename='inventory_stock'
          and policyname='inventory_stock_public_catalog_select' and roles = array['anon']::name[]),
  'only anonymous users use the public stock policy'
);

select ok(
  not exists (
    select 1
    from (values
      ('public_catalog_products'), ('public_catalog_variants'), ('public_catalog_images'),
      ('public_catalog_variant_colors'), ('public_catalog_variant_images'),
      ('public_catalog_variant_sku_images')
    ) v(view_name)
    where not has_table_privilege('anon', 'public.' || view_name, 'SELECT')
       or has_table_privilege('anon', 'public.' || view_name, 'INSERT')
       or has_table_privilege('anon', 'public.' || view_name, 'UPDATE')
       or has_table_privilege('anon', 'public.' || view_name, 'DELETE')
       or has_table_privilege('anon', 'public.' || view_name, 'TRUNCATE')
  ),
  'anonymous access to public catalog views is SELECT-only'
);

select ok(
  not exists (
    select 1
    from (values
      ('public_catalog_products'), ('public_catalog_variants'), ('public_catalog_images'),
      ('public_catalog_variant_colors'), ('public_catalog_variant_images'),
      ('public_catalog_variant_sku_images')
    ) v(view_name)
    where not has_table_privilege('authenticated', 'public.' || view_name, 'SELECT')
       or has_table_privilege('authenticated', 'public.' || view_name, 'INSERT')
       or has_table_privilege('authenticated', 'public.' || view_name, 'UPDATE')
       or has_table_privilege('authenticated', 'public.' || view_name, 'DELETE')
       or has_table_privilege('authenticated', 'public.' || view_name, 'TRUNCATE')
  ),
  'authenticated access to public catalog views is SELECT-only'
);

select ok(
  has_table_privilege('authenticated','public.products','INSERT')
  and has_table_privilege('authenticated','public.products','UPDATE')
  and has_table_privilege('authenticated','public.products','DELETE')
  and has_table_privilege('authenticated','public.product_variants','INSERT')
  and has_table_privilege('authenticated','public.product_variants','UPDATE')
  and has_table_privilege('authenticated','public.product_images','INSERT')
  and has_table_privilege('authenticated','public.product_images','UPDATE')
  and has_table_privilege('authenticated','public.product_images','DELETE'),
  'authenticated retains required catalog mutation privileges'
);

select ok(
  exists (
    select 1 from pg_index i
    join pg_class t on t.oid=i.indrelid
    join pg_class x on x.oid=i.indexrelid
    where t.oid='public.product_images'::regclass
      and x.relname='product_images_variant_product_idx'
      and i.indisvalid and i.indpred is null
  ),
  'variant/product image foreign-key coverage is full and not partial'
);

select ok(
  has_column_privilege('anon','public.inventory_stock','quantity_on_hand','SELECT')
  and not has_column_privilege('anon','public.inventory_stock','average_cost_usd','SELECT'),
  'anonymous users can see quantity but not internal inventory cost'
);

select * from finish();
rollback;
