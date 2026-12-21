begin;
select plan(35);

select has_table('public','financial_accounts','financial accounts table exists');
select has_table('public','customer_payments','customer payments table exists');
select has_table('public','customer_refunds','customer refunds table exists');
select has_table('public','operating_expenses','operating expenses table exists');
select has_table('public','expense_payments','expense payments table exists');
select has_table('public','cash_movements','cash movement ledger exists');
select has_table('public','cash_reconciliations','cash reconciliation history exists');
select has_function('public','record_customer_payment',array['uuid','uuid','uuid','numeric','date','text','text','text'],'customer payment RPC exists');
select has_function('public','record_customer_refund',array['uuid','uuid','numeric','date','text'],'customer refund RPC exists');
select has_function('public','record_operating_expense',array['uuid','text','text','numeric','date','date','text','text'],'expense accrual RPC exists');
select has_function('public','pay_operating_expense',array['uuid','uuid','uuid','numeric','date','text','text'],'expense payment RPC exists');
select has_function('public','transfer_financial_funds',array['uuid','uuid','uuid','numeric','date'],'cash transfer RPC exists');
select has_function('public','record_cash_reconciliation',array['uuid','uuid','date','date','numeric','text'],'cash reconciliation RPC exists');
select ok(not has_table_privilege('anon','public.customer_payments','select'),'anonymous cannot read customer payments');
select ok(not has_table_privilege('authenticated','public.customer_payments','insert'),'authenticated clients cannot insert payment rows directly');
select ok(not has_function_privilege('anon','public.record_customer_payment(uuid,uuid,uuid,numeric,date,text,text,text)','execute'),'anonymous cannot execute payment RPC');

insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,created_at,updated_at,raw_app_meta_data,raw_user_meta_data)
values('b6000000-0000-4000-8000-000000000001','authenticated','authenticated','cashflow-pgtap@example.test','',now(),now(),now(),'{}','{}');
insert into public.profiles(id,display_name,role)
values('b6000000-0000-4000-8000-000000000001','Cashflow pgTAP','admin');
select set_config('request.jwt.claim.sub','b6000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"b6000000-0000-4000-8000-000000000001","role":"authenticated"}',true);

create temporary table cashflow_fixture(account_id uuid,second_account_id uuid,order_id uuid,expense_id uuid,payment_id uuid);
insert into cashflow_fixture(account_id,second_account_id)
select public.create_financial_account('Cash test','cash',100),public.create_financial_account('Bank test','bank',0);

with p as (
  insert into public.products(name,slug,status) values('Cashflow pgTAP fixture','cashflow-pgtap-fixture','draft') returning id
), v as (
  insert into public.product_variants(product_id,sku,size,color,sale_price)
  select id,'','M','Black',25 from p returning id
)
insert into public.inventory_movements(variant_id,movement_type,quantity_delta,unit_cost_usd,created_by,note)
select id,'adjustment_in',4,8,'b6000000-0000-4000-8000-000000000001','Cashflow test stock' from v;

with o as (
  insert into public.orders(source,customer_name,created_by)
  values('manual','Cashflow customer','b6000000-0000-4000-8000-000000000001') returning id
), oi as (
  insert into public.order_items(order_id,variant_id,sku_snapshot,product_name_snapshot,quantity,unit_sale_price_usd)
  select o.id,v.id,v.sku,'Cashflow pgTAP fixture',2,25 from o cross join public.product_variants v
  where v.product_id=(select id from public.products where slug='cashflow-pgtap-fixture')
  returning order_id
)
update cashflow_fixture set order_id=(select order_id from oi);
update public.orders set status='pending' where id=(select order_id from cashflow_fixture);
select public.confirm_order(order_id) from cashflow_fixture;

update cashflow_fixture set payment_id=public.record_customer_payment('b6100000-0000-4000-8000-000000000001',order_id,account_id,30,current_date,'cash','PAY-1',null);
select public.record_customer_payment('b6100000-0000-4000-8000-000000000001',order_id,account_id,30,current_date,'cash','PAY-1',null) from cashflow_fixture;
select is((select count(*) from public.customer_payments where request_id='b6100000-0000-4000-8000-000000000001'),1::bigint,'payment retry returns the original payment');
select throws_ok(
  format('select public.record_customer_payment(%L,%L,%L,29,current_date,''cash'',''PAY-1'',null)',
    'b6100000-0000-4000-8000-000000000001',(select order_id from cashflow_fixture),(select account_id from cashflow_fixture)),
  'P0001','Idempotency key was already used with different payment data','payment request key rejects changed payload'
);
select public.record_customer_payment(gen_random_uuid(),order_id,account_id,20,current_date,'bank_transfer','PAY-2',null)
from cashflow_fixture;
select is((select collected_usd from public.admin_cashflow_orders where order_id=(select order_id from cashflow_fixture)),50::numeric,'two partial payments are aggregated');
select is((select amount_due_usd-collected_usd+refunded_usd from public.admin_cashflow_orders where order_id=(select order_id from cashflow_fixture)),0::numeric,'fully collected order has no outstanding balance');

select public.record_customer_refund('b6100000-0000-4000-8000-000000000002',payment_id,10,current_date,'Partial refund test') from cashflow_fixture;
select public.record_customer_refund('b6100000-0000-4000-8000-000000000002',payment_id,10,current_date,'Partial refund test') from cashflow_fixture;
select is((select count(*) from public.customer_refunds where request_id='b6100000-0000-4000-8000-000000000002'),1::bigint,'refund retry returns the original refund');
select is((select refunded_usd from public.admin_cashflow_orders where order_id=(select order_id from cashflow_fixture)),10::numeric,'refund is recorded separately from inventory returns');
select is((select balance_usd from public.admin_cashflow_accounts where id=(select account_id from cashflow_fixture)),140::numeric,'account balance reflects opening balance, payments and refund');

select public.record_operating_expense('b6100000-0000-4000-8000-000000000003','software','Cashflow test software',40,current_date,null,'Test supplier','EXP-1');
select public.record_operating_expense('b6100000-0000-4000-8000-000000000003','software','Cashflow test software',40,current_date,null,'Test supplier','EXP-1');
select is((select count(*) from public.operating_expenses where request_id='b6100000-0000-4000-8000-000000000003'),1::bigint,'expense retry returns the original expense');
update cashflow_fixture set expense_id=(select id from public.operating_expenses where reference='EXP-1');
select public.pay_operating_expense('b6100000-0000-4000-8000-000000000004',expense_id,account_id,15,current_date,'cash','EXP-PAY-1') from cashflow_fixture;
select public.pay_operating_expense('b6100000-0000-4000-8000-000000000004',expense_id,account_id,15,current_date,'cash','EXP-PAY-1') from cashflow_fixture;
select is((select count(*) from public.expense_payments where request_id='b6100000-0000-4000-8000-000000000004'),1::bigint,'expense payment retry returns the original payment');
select is((select paid_usd from public.admin_cashflow_expenses where id=(select expense_id from cashflow_fixture)),15::numeric,'expense payments can be partial');
select is((select outstanding_usd from public.admin_cashflow_expenses where id=(select expense_id from cashflow_fixture)),25::numeric,'expense outstanding balance is derived');

select public.transfer_financial_funds('b6100000-0000-4000-8000-000000000005',account_id,second_account_id,10,current_date) from cashflow_fixture;
select public.transfer_financial_funds('b6100000-0000-4000-8000-000000000005',account_id,second_account_id,10,current_date) from cashflow_fixture;
select is((select count(*) from public.cash_movements where source_type='transfer' and source_id='b6100000-0000-4000-8000-000000000005'),2::bigint,'transfer retry preserves exactly two paired movements');
select is((select sum(balance_usd) from public.admin_cashflow_accounts),125::numeric,'balanced transfer does not change consolidated cash');
select ok((select count(*)=2 from public.cash_movements where source_type='transfer'),'transfer writes paired ledger movements');
select public.record_cash_reconciliation('b6100000-0000-4000-8000-000000000006',account_id,current_date,current_date,110,'Cashflow reconciliation test') from cashflow_fixture;
select public.record_cash_reconciliation('b6100000-0000-4000-8000-000000000006',account_id,current_date,current_date,110,'Cashflow reconciliation test') from cashflow_fixture;
select is((select count(*) from public.cash_reconciliations where request_id='b6100000-0000-4000-8000-000000000006'),1::bigint,'reconciliation retry returns the original record');
select is((select difference_usd from public.cash_reconciliations where notes='Cashflow reconciliation test'),-5::numeric,'reconciliation records statement minus ledger difference');

select throws_ok(
  format('select public.record_customer_payment(gen_random_uuid(),%L,%L,11,current_date,''cash'',null,null)',(select order_id from cashflow_fixture),(select account_id from cashflow_fixture)),
  'P0001', 'Payment exceeds the outstanding order balance','overpayment is rejected'
);
select throws_ok(
  format('select public.record_customer_refund(gen_random_uuid(),%L,999,current_date,''Too much'')',(select payment_id from cashflow_fixture)),
  'P0001', 'Refund exceeds the unrefunded payment amount','refund above captured amount is rejected'
);
select throws_ok(
  format('select public.pay_operating_expense(gen_random_uuid(),%L,%L,30,current_date,''cash'',null)',(select expense_id from cashflow_fixture),(select account_id from cashflow_fixture)),
  'P0001', 'Payment exceeds outstanding expense','expense overpayment is rejected'
);

select * from finish();
rollback;
