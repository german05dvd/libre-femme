begin;
select plan(15);

select has_table('public', 'supplier_product_sources', 'SHEIN product identity table exists');
select has_table('public', 'supplier_variant_sources', 'SHEIN variant identity table exists');
select has_column('public', 'supplier_product_sources', 'original_title', 'Original supplier title is retained');
select has_column('public', 'supplier_product_sources', 'source_url', 'Original supplier URL is retained');
select has_column('public', 'supplier_product_sources', 'product_id', 'Supplier product links to LIBRE product');
select has_column('public', 'supplier_variant_sources', 'attribute_fingerprint', 'Variant identity fingerprint is retained');
select has_column('public', 'supplier_variant_sources', 'raw_sku_data', 'Raw supplier SKU data is retained');
select has_column('public', 'supplier_variant_sources', 'normalized_size', 'Normalized size is retained');
select has_index('public', 'supplier_product_sources', 'supplier_product_sources_product_idx', 'Product lookup index exists');
select has_index('public', 'supplier_variant_sources', 'supplier_variant_sources_variant_idx', 'Variant lookup index exists');
select has_index('public', 'supplier_product_sources', 'supplier_product_sources_created_by_idx', 'Product source creator FK index exists');
select has_index('public', 'supplier_variant_sources', 'supplier_variant_sources_created_by_idx', 'Variant source creator FK index exists');
select ok(
  not has_function_privilege('anon', 'public.link_shein_source_product(text,text,text,uuid,text,text,jsonb)', 'EXECUTE'),
  'Anonymous users cannot link supplier products'
);
select ok(
  not has_function_privilege('authenticated', 'public.link_shein_source_product(text,text,text,uuid,text,text,jsonb)', 'EXECUTE'),
  'Legacy product-link RPC is disabled; SHEIN history is raw-only'
);

select ok(
  position('sale_price = (item_record->>''unit_sale_price'')::numeric' in pg_get_functiondef('public.register_purchase_receipt(uuid,date,text,jsonb)'::regprocedure)) > 0,
  'Receipt registration persists the reviewed sale price on the current variant'
);

select * from finish();
rollback;
