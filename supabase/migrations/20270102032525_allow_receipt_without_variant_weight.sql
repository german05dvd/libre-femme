do $$
declare
  v_def text;
begin
  select pg_get_functiondef('public.register_purchase_receipt(uuid,date,text,jsonb)'::regprocedure) into v_def;
  v_def := replace(v_def,
    '    if coalesce(item_record->>''weight_lb'', '''') !~ ''^[0-9]+([.][0-9]{1,4})?$''
       or (item_record->>''weight_lb'')::numeric <= 0 then
      raise exception ''Every incoming variant requires a positive unit weight in pounds'';
    end if;
',
    '');
  v_def := replace(v_def,
    '    set weight_lb = (item_record->>''weight_lb'')::numeric,
        sale_price = (item_record->>''unit_sale_price'')::numeric,',
    '    set weight_lb = coalesce(nullif(item_record->>''weight_lb'', '''')::numeric, weight_lb),
        sale_price = (item_record->>''unit_sale_price'')::numeric,');
  v_def := replace(v_def,
    'set weight_lb_snapshot = (x.value->>''weight_lb'')::numeric',
    'set weight_lb_snapshot = nullif(x.value->>''weight_lb'', '''')::numeric');
  execute v_def;

  select pg_get_functiondef('public.register_purchase_receipt_with_drafts(uuid,date,text,jsonb)'::regprocedure) into v_def;
  v_def := replace(v_def,
    '       or coalesce(item_record->>''weight_lb'', '''') !~ ''^[0-9]+([.][0-9]{1,4})?$''
       or (item_record->>''unit_sale_price'')::numeric <= 0
       or (item_record->>''weight_lb'')::numeric <= 0 then',
    '       or (item_record->>''unit_sale_price'')::numeric <= 0 then');
  v_def := replace(v_def,
    'raise exception ''Every line requires a positive quantity, sale price and weight, plus a valid purchase cost'';',
    'raise exception ''Every line requires a positive quantity and sale price, plus a valid purchase cost'';');
  v_def := replace(v_def,
    '(item_record->>''weight_lb'')::numeric(10,4),',
    'nullif(item_record->>''weight_lb'', '''')::numeric(10,4),');
  v_def := replace(v_def,
    'set sale_price = (item_record->>''unit_sale_price'')::numeric(14,2),
          weight_lb = (item_record->>''weight_lb'')::numeric(10,4),',
    'set sale_price = (item_record->>''unit_sale_price'')::numeric(14,2),
          weight_lb = coalesce(nullif(item_record->>''weight_lb'', '''')::numeric(10,4), weight_lb),');
  v_def := replace(v_def,
    '''weight_lb'', (item_record->>''weight_lb'')::numeric(10,4)',
    '''weight_lb'', nullif(item_record->>''weight_lb'', '''')::numeric(10,4)');
  v_def := replace(v_def,
    'set weight_lb_snapshot = (x.value->>''weight_lb'')::numeric',
    'set weight_lb_snapshot = nullif(x.value->>''weight_lb'', '''')::numeric');
  execute v_def;
end $$;