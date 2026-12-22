begin;
select plan(18);

select ok(
  not exists (
    select 1
    from pg_constraint c
    where c.contype = 'f'
      and c.connamespace = 'public'::regnamespace
      and not exists (
        select 1
        from pg_index i
        where i.indrelid = c.conrelid
          and i.indisvalid
          and i.indpred is null
          and (
            select array_agg(k.attnum::smallint order by k.ord)
            from unnest(i.indkey::smallint[]) with ordinality k(attnum, ord)
            where k.ord <= cardinality(c.conkey)
          ) = c.conkey
      )
  ),
  'every public foreign key has a full index with matching leading columns'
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
     and qual like '%is_admin%' or with_check like '%is_admin%'),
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
  has_column_privilege('anon','public.inventory_stock','quantity_on_hand','SELECT')
  and not has_column_privilege('anon','public.inventory_stock','average_cost_usd','SELECT'),
  'anonymous users can see quantity but not internal inventory cost'
);

select * from finish();
rollback;
