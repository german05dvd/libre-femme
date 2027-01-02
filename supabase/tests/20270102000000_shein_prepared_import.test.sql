begin;
select plan(20);

select has_table('public', 'shein_cart_imports', 'Raw SHEIN import batches table exists');
select has_table('public', 'shein_cart_import_rows', 'Raw SHEIN import rows table exists');
select has_column('public', 'shein_cart_imports', 'file_sha256', 'Raw workbook hash is stored');
select has_column('public', 'shein_cart_imports', 'source_headers', 'Original Excel headers are retained');
select has_column('public', 'shein_cart_import_rows', 'raw_cells', 'Original row cells are retained in order');
select has_column('public', 'shein_cart_import_rows', 'raw_record', 'Original row record is retained');
select has_column('public', 'shein_cart_import_rows', 'external_product_id', 'Original SHEIN product id is indexed separately');

select ok(
  (select relrowsecurity from pg_class where oid = 'public.shein_cart_imports'::regclass),
  'Raw import batches have row-level security enabled'
);
select ok(
  (select relrowsecurity from pg_class where oid = 'public.shein_cart_import_rows'::regclass),
  'Raw import rows have row-level security enabled'
);

select ok(
  not (select prosecdef from pg_proc where oid = 'public.register_purchase_receipt_with_drafts(uuid,date,text,jsonb)'::regprocedure),
  'Staged receipt function runs as invoker, not definer'
);
select ok(
  has_function_privilege('authenticated', 'public.register_purchase_receipt_with_drafts(uuid,date,text,jsonb)', 'EXECUTE'),
  'Authenticated role can call the admin-guarded staged receipt function'
);
select ok(
  not has_function_privilege('anon', 'public.register_purchase_receipt_with_drafts(uuid,date,text,jsonb)', 'EXECUTE'),
  'Anonymous users cannot call the staged receipt function'
);

select ok(
  not has_table_privilege('authenticated', 'public.shein_cart_imports', 'UPDATE')
  and not has_table_privilege('authenticated', 'public.shein_cart_imports', 'DELETE'),
  'Authenticated users cannot mutate or delete raw history batches'
);
select ok(
  not has_table_privilege('authenticated', 'public.shein_cart_import_rows', 'UPDATE')
  and not has_table_privilege('authenticated', 'public.shein_cart_import_rows', 'DELETE'),
  'Authenticated users cannot mutate or delete raw history rows'
);
select ok(
  not has_table_privilege('service_role', 'public.shein_cart_imports', 'UPDATE')
  and not has_table_privilege('service_role', 'public.shein_cart_imports', 'DELETE'),
  'Service role cannot mutate or delete raw history batches'
);
select ok(
  not has_table_privilege('service_role', 'public.shein_cart_import_rows', 'UPDATE')
  and not has_table_privilege('service_role', 'public.shein_cart_import_rows', 'DELETE'),
  'Service role cannot mutate or delete raw history rows'
);

select ok(
  not has_function_privilege('authenticated', 'public.link_shein_source_product(text,text,text,uuid,text,text,jsonb)', 'EXECUTE'),
  'Legacy SHEIN product mapping RPC is disabled'
);
select ok(
  not has_function_privilege('authenticated', 'public.link_shein_source_variant(text,text,uuid,text,text,text,text)', 'EXECUTE'),
  'Legacy SHEIN variant mapping RPC is disabled'
);

select ok(
  position('draft_existing_product_id' in pg_get_functiondef('public.register_purchase_receipt_with_drafts(uuid,date,text,jsonb)'::regprocedure)) > 0,
  'Staged receipt supports adding new variants to an existing LIBRE product'
);
select ok(
  position('positive landed unit cost' in pg_get_functiondef('public.register_purchase_receipt_with_drafts(uuid,date,text,jsonb)'::regprocedure)) > 0,
  'New products require a positive landed acquisition cost'
);

select * from finish();
rollback;
