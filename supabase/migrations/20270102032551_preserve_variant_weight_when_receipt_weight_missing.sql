do $$
declare v_def text;
begin
  select pg_get_functiondef('public.register_purchase_receipt_with_drafts(uuid,date,text,jsonb)'::regprocedure) into v_def;
  v_def := replace(v_def,
    '          weight_lb = nullif(item_record->>''weight_lb'', '''')::numeric(10,4),',
    '          weight_lb = coalesce(nullif(item_record->>''weight_lb'', '''')::numeric(10,4), weight_lb),');
  v_def := replace(v_def,
    'Every line requires a positive quantity, sale price and weight, plus a valid purchase cost',
    'Every line requires a positive quantity and sale price, plus a valid purchase cost');
  execute v_def;
end $$;