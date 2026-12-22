-- Align security-invoker behavior with PostgreSQL 17 / Supabase RLS.
-- Public catalog views expose only published products and active variants.
begin;

grant select (id, name, slug, description, category, status)
  on public.products to anon, authenticated;
grant select (id, product_id, size, color, sale_price, is_active, color_hex)
  on public.product_variants to anon, authenticated;
grant select (id, product_id, storage_path, alt_text, position, variant_id, color_hex)
  on public.product_images to anon, authenticated;
grant select (variant_id, quantity_on_hand)
  on public.inventory_stock to anon, authenticated;

drop policy if exists products_public_catalog_select on public.products;
create policy products_public_catalog_select on public.products
  for select to anon, authenticated
  using (status = 'published');

drop policy if exists product_variants_public_catalog_select on public.product_variants;
create policy product_variants_public_catalog_select on public.product_variants
  for select to anon, authenticated
  using (
    is_active
    and exists (
      select 1 from public.products p
      where p.id = product_variants.product_id
        and p.status = 'published'
    )
  );

drop policy if exists product_images_public_catalog_select on public.product_images;
create policy product_images_public_catalog_select on public.product_images
  for select to anon, authenticated
  using (
    exists (
      select 1 from public.products p
      where p.id = product_images.product_id
        and p.status = 'published'
    )
  );

drop policy if exists inventory_stock_public_catalog_select on public.inventory_stock;
create policy inventory_stock_public_catalog_select on public.inventory_stock
  for select to anon, authenticated
  using (
    exists (
      select 1
      from public.product_variants pv
      join public.products p on p.id = pv.product_id
      where pv.id = inventory_stock.variant_id
        and pv.is_active
        and p.status = 'published'
    )
  );

alter view public.admin_cashflow_accounts set (security_invoker = true);
alter view public.admin_cashflow_expenses set (security_invoker = true);
alter view public.admin_cashflow_orders set (security_invoker = true);
alter view public.admin_cashflow_payments set (security_invoker = true);
alter view public.admin_cashflow_summary set (security_invoker = true);
alter view public.admin_financial_entries set (security_invoker = true);
alter view public.admin_financial_inventory set (security_invoker = true);
alter view public.admin_financial_purchases set (security_invoker = true);
alter view public.admin_financial_sales set (security_invoker = true);
alter view public.admin_inventory_register set (security_invoker = true);

alter view public.public_catalog_images set (security_invoker = true);
alter view public.public_catalog_products set (security_invoker = true);
alter view public.public_catalog_variant_colors set (security_invoker = true);
alter view public.public_catalog_variant_images set (security_invoker = true);
alter view public.public_catalog_variant_sku_images set (security_invoker = true);
alter view public.public_catalog_variants set (security_invoker = true);

commit;
