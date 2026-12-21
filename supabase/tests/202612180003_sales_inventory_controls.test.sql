begin;
select plan(22);

select has_table('public','inventory_returns','return headers are persisted');
select has_table('public','inventory_return_items','return lines are persisted');
select has_table('public','inventory_adjustments','inventory corrections are persisted');
select has_column('public','inventory_return_items','movement_id','each return line links to its compensating movement');
select has_column('public','inventory_adjustments','request_id','adjustments carry an idempotency key');

select ok(exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='create_inventory_return'),'return RPC exists');
select ok(exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='record_inventory_adjustment'),'adjustment RPC exists');

select ok((select relrowsecurity from pg_class where oid='public.inventory_returns'::regclass),'RLS enabled on returns');
select ok((select relrowsecurity from pg_class where oid='public.inventory_return_items'::regclass),'RLS enabled on return lines');
select ok((select relrowsecurity from pg_class where oid='public.inventory_adjustments'::regclass),'RLS enabled on adjustments');

select ok(not has_table_privilege('anon','public.inventory_returns','SELECT'),'anon cannot read returns');
select ok(not has_table_privilege('anon','public.inventory_return_items','SELECT'),'anon cannot read return lines');
select ok(not has_table_privilege('anon','public.inventory_adjustments','SELECT'),'anon cannot read adjustments');

select ok(has_table_privilege('authenticated','public.inventory_returns','SELECT'),'admins can query returns through RLS');
select ok(has_table_privilege('authenticated','public.inventory_return_items','SELECT'),'admins can query return lines through RLS');
select ok(has_table_privilege('authenticated','public.inventory_adjustments','SELECT'),'admins can query adjustments through RLS');

select ok((select prosecdef from pg_proc where oid='public.create_inventory_return(uuid,uuid,jsonb,text)'::regprocedure),'return RPC is SECURITY DEFINER');
select ok((select prosecdef from pg_proc where oid='public.record_inventory_adjustment(uuid,uuid,text,integer,numeric,text)'::regprocedure),'adjustment RPC is SECURITY DEFINER');
select ok((select proconfig @> array['search_path=""'] from pg_proc where oid='public.create_inventory_return(uuid,uuid,jsonb,text)'::regprocedure),'return RPC has an empty search_path');
select ok((select proconfig @> array['search_path=""'] from pg_proc where oid='public.record_inventory_adjustment(uuid,uuid,text,integer,numeric,text)'::regprocedure),'adjustment RPC has an empty search_path');

select ok(not has_function_privilege('anon','public.create_inventory_return(uuid,uuid,jsonb,text)','EXECUTE'),'anon cannot execute return RPC');
select ok(not has_function_privilege('anon','public.record_inventory_adjustment(uuid,uuid,text,integer,numeric,text)','EXECUTE'),'anon cannot execute adjustment RPC');

select * from finish();
rollback;
