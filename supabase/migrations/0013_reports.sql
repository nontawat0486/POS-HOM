-- 0013: Step 7 store-scoped report RPCs with strict role guards and RLS.
--   - report_sales_summary(p_from, p_to)     : owner only
--   - report_promptpay_ledger(p_from, p_to)  : owner only
--   - report_shift_summary(p_from, p_to)     : owner & cashier (server denied)
--   - report_menu_profit(p_from, p_to)       : owner only
--   - report_stock_valuation(p_from, p_to)   : owner only
--   - report_staff_audit(p_from, p_to)       : owner only
-- Rollback: docs/rollback/0013_reports.down.sql (run BEFORE 0012_stock_ops.down.sql).

-- ---------- 1. Daily Sales Summary (Asia/Bangkok) ----------
create or replace function report_sales_summary(p_from date, p_to date)
returns table (
  sale_date date,
  bill_count bigint,
  gross_sales numeric(12,2),
  discount_total numeric(12,2),
  net_sales numeric(12,2),
  cash_net numeric(12,2),
  promptpay_net numeric(12,2),
  void_refund_total numeric(12,2)
)
language plpgsql stable set search_path = public, pg_temp as $$
declare
  v_store uuid := current_store_id();
  v_role user_role := current_user_role();
  v_start timestamptz;
  v_end timestamptz;
begin
  if v_store is null or v_role is distinct from 'owner' then
    raise exception 'only owner can view sales summary report' using errcode = '42501';
  end if;
  if p_from is null or p_to is null then
    raise exception 'p_from and p_to are required' using errcode = '22023';
  end if;
  if p_to - p_from > 366 then
    raise exception 'date range cannot exceed 366 days' using errcode = '22023';
  end if;

  v_start := (p_from::timestamp at time zone 'Asia/Bangkok');
  v_end := ((p_to + 1)::timestamp at time zone 'Asia/Bangkok');

  return query
  with scoped_orders as (
    select o.id,
           o.status::text as status,
           o.discount_total,
           coalesce(o.closed_at, o.opened_at) as effective_at
    from orders o
    where o.store_id = v_store
      and o.deleted_at is null
      and o.status::text in ('paid', 'voided')
  ),
  order_daily as (
    select (so.effective_at at time zone 'Asia/Bangkok')::date as sale_date,
           count(*) filter (where so.status = 'paid') as bill_count,
           coalesce(sum(so.discount_total), 0)::numeric(12,2) as discount_total
    from scoped_orders so
    where so.effective_at >= v_start
      and so.effective_at < v_end
    group by (so.effective_at at time zone 'Asia/Bangkok')::date
  ),
  payment_daily as (
    select (p.created_at at time zone 'Asia/Bangkok')::date as sale_date,
           coalesce(sum(p.amount) filter (where p.kind = 'payment'), 0)::numeric(12,2) as payment_total,
           coalesce(sum(-p.amount) filter (where p.kind = 'refund'), 0)::numeric(12,2) as void_refund_total,
           coalesce(sum(p.amount) filter (where p.method = 'cash'), 0)::numeric(12,2) as cash_net,
           coalesce(sum(p.amount) filter (where p.method = 'promptpay'), 0)::numeric(12,2) as promptpay_net
    from payments p
    join scoped_orders so on so.id = p.order_id
    where p.store_id = v_store
      and p.created_at >= v_start
      and p.created_at < v_end
    group by (p.created_at at time zone 'Asia/Bangkok')::date
  ),
  all_dates as (
    select od.sale_date from order_daily od
    union
    select pd.sale_date from payment_daily pd
  )
  select d.sale_date,
         coalesce(od.bill_count, 0)::bigint as bill_count,
         round(coalesce(pd.payment_total, 0) + coalesce(od.discount_total, 0), 2)::numeric(12,2) as gross_sales,
         round(coalesce(od.discount_total, 0), 2)::numeric(12,2) as discount_total,
         round(coalesce(pd.cash_net, 0) + coalesce(pd.promptpay_net, 0), 2)::numeric(12,2) as net_sales,
         round(coalesce(pd.cash_net, 0), 2)::numeric(12,2) as cash_net,
         round(coalesce(pd.promptpay_net, 0), 2)::numeric(12,2) as promptpay_net,
         round(coalesce(pd.void_refund_total, 0), 2)::numeric(12,2) as void_refund_total
  from all_dates d
  left join order_daily od on od.sale_date = d.sale_date
  left join payment_daily pd on pd.sale_date = d.sale_date
  order by d.sale_date desc;
end $$;

-- ---------- 2. PromptPay Ledger (Newest-First Bank Reconciliation) ----------
create or replace function report_promptpay_ledger(p_from date, p_to date)
returns table (
  paid_at timestamptz,
  bill_no text,
  order_status text,
  amount numeric(12,2),
  promptpay_ref text,
  is_refund boolean,
  received_by_name text
)
language plpgsql stable set search_path = public, pg_temp as $$
declare
  v_store uuid := current_store_id();
  v_role user_role := current_user_role();
  v_start timestamptz;
  v_end timestamptz;
begin
  if v_store is null or v_role is distinct from 'owner' then
    raise exception 'only owner can view promptpay ledger report' using errcode = '42501';
  end if;
  if p_from is null or p_to is null then
    raise exception 'p_from and p_to are required' using errcode = '22023';
  end if;
  if p_to - p_from > 366 then
    raise exception 'date range cannot exceed 366 days' using errcode = '22023';
  end if;

  v_start := (p_from::timestamp at time zone 'Asia/Bangkok');
  v_end := ((p_to + 1)::timestamp at time zone 'Asia/Bangkok');

  return query
  select p.created_at as paid_at,
         o.bill_no,
         o.status::text as order_status,
         round(p.amount, 2)::numeric(12,2) as amount,
         p.promptpay_ref,
         (p.kind = 'refund') as is_refund,
         coalesce(pr.display_name, '') as received_by_name
  from payments p
  join orders o on o.id = p.order_id and o.store_id = v_store
  left join profiles pr on pr.user_id = p.confirmed_by and pr.store_id = v_store
  where p.store_id = v_store
    and p.method = 'promptpay'
    and o.deleted_at is null
    and o.status::text in ('paid', 'voided')
    and p.created_at >= v_start
    and p.created_at < v_end
  order by p.created_at desc, p.id desc;
end $$;

-- ---------- 3. Shift Summary (Owner + Cashier) ----------
create or replace function report_shift_summary(p_from date, p_to date)
returns table (
  shift_id uuid,
  opened_at timestamptz,
  closed_at timestamptz,
  opened_by_name text,
  closed_by_name text,
  opening_cash numeric(12,2),
  cash_sales numeric(12,2),
  cash_refunds numeric(12,2),
  promptpay_net numeric(12,2),
  expected_cash numeric(12,2),
  counted_cash numeric(12,2),
  cash_diff numeric(12,2),
  bill_count bigint
)
language plpgsql stable set search_path = public, pg_temp as $$
declare
  v_store uuid := current_store_id();
  v_role user_role := current_user_role();
  v_start timestamptz;
  v_end timestamptz;
begin
  if v_store is null or v_role is null or v_role not in ('owner', 'cashier') then
    raise exception 'only owner or cashier can view shift summary report' using errcode = '42501';
  end if;
  if p_from is null or p_to is null then
    raise exception 'p_from and p_to are required' using errcode = '22023';
  end if;
  if p_to - p_from > 366 then
    raise exception 'date range cannot exceed 366 days' using errcode = '22023';
  end if;

  v_start := (p_from::timestamp at time zone 'Asia/Bangkok');
  v_end := ((p_to + 1)::timestamp at time zone 'Asia/Bangkok');

  return query
  with target_shifts as (
    select sh.*
    from cash_shifts sh
    where sh.store_id = v_store
      and sh.deleted_at is null
      and sh.opened_at >= v_start
      and sh.opened_at < v_end
  ),
  shift_payments as (
    select ts.id as shift_id,
           p.id as payment_id,
           p.order_id,
           p.method::text as method,
           p.kind,
           p.amount
    from target_shifts ts
    join payments p on p.store_id = v_store
    join orders o on o.id = p.order_id and o.store_id = v_store and o.deleted_at is null
    where (
      p.kind = 'refund'
      and p.created_at >= ts.opened_at
      and (ts.closed_at is null or p.created_at <= ts.closed_at)
    ) or (
      p.kind = 'payment'
      and (
        o.shift_id = ts.id
        or (o.shift_id is null and p.created_at >= ts.opened_at and (ts.closed_at is null or p.created_at <= ts.closed_at))
      )
    )
  ),
  shift_payment_agg as (
    select sp.shift_id,
           coalesce(sum(sp.amount) filter (where sp.method = 'cash' and sp.kind = 'payment'), 0)::numeric(12,2) as cash_sales,
           coalesce(sum(-sp.amount) filter (where sp.method = 'cash' and sp.kind = 'refund'), 0)::numeric(12,2) as cash_refunds,
           coalesce(sum(sp.amount) filter (where sp.method = 'promptpay'), 0)::numeric(12,2) as promptpay_net
    from shift_payments sp
    group by sp.shift_id
  ),
  shift_bill_counts as (
    select ts.id as shift_id,
           count(distinct o.id)::bigint as bill_count
    from target_shifts ts
    join orders o on o.store_id = v_store
                  and o.deleted_at is null
                  and o.status::text = 'paid'
    where o.shift_id = ts.id
       or exists (
         select 1 from shift_payments sp
         where sp.shift_id = ts.id
           and sp.order_id = o.id
           and sp.kind = 'payment'
       )
    group by ts.id
  )
  select ts.id as shift_id,
         ts.opened_at,
         ts.closed_at,
         coalesce(po.display_name, '') as opened_by_name,
         case when ts.closed_by is null then null else coalesce(pc.display_name, '') end as closed_by_name,
         round(ts.opening_cash, 2)::numeric(12,2) as opening_cash,
         round(coalesce(spa.cash_sales, 0), 2)::numeric(12,2) as cash_sales,
         round(coalesce(spa.cash_refunds, 0), 2)::numeric(12,2) as cash_refunds,
         round(coalesce(spa.promptpay_net, 0), 2)::numeric(12,2) as promptpay_net,
         round(ts.opening_cash + coalesce(spa.cash_sales, 0) - coalesce(spa.cash_refunds, 0), 2)::numeric(12,2) as expected_cash,
         case when ts.counted_cash is null then null else round(ts.counted_cash, 2)::numeric(12,2) end as counted_cash,
         case when ts.counted_cash is null then null
              else round(ts.counted_cash - (ts.opening_cash + coalesce(spa.cash_sales, 0) - coalesce(spa.cash_refunds, 0)), 2)::numeric(12,2)
         end as cash_diff,
         coalesce(sbc.bill_count, 0)::bigint as bill_count
  from target_shifts ts
  left join profiles po on po.user_id = ts.opened_by and po.store_id = v_store
  left join profiles pc on pc.user_id = ts.closed_by and pc.store_id = v_store
  left join shift_payment_agg spa on spa.shift_id = ts.id
  left join shift_bill_counts sbc on sbc.shift_id = ts.id
  order by ts.opened_at desc, ts.id desc;
end $$;

-- ---------- 4. Menu Sales & Gross Profit ----------
create or replace function report_menu_profit(p_from date, p_to date)
returns table (
  menu_item_id uuid,
  menu_name text,
  category_name text,
  qty_sold bigint,
  revenue numeric(12,2),
  est_cost numeric(12,2),
  gross_profit numeric(12,2),
  margin_pct numeric(10,1)
)
language plpgsql stable set search_path = public, pg_temp as $$
declare
  v_store uuid := current_store_id();
  v_role user_role := current_user_role();
  v_start timestamptz;
  v_end timestamptz;
begin
  if v_store is null or v_role is distinct from 'owner' then
    raise exception 'only owner can view menu profit report' using errcode = '42501';
  end if;
  if p_from is null or p_to is null then
    raise exception 'p_from and p_to are required' using errcode = '22023';
  end if;
  if p_to - p_from > 366 then
    raise exception 'date range cannot exceed 366 days' using errcode = '22023';
  end if;

  v_start := (p_from::timestamp at time zone 'Asia/Bangkok');
  v_end := ((p_to + 1)::timestamp at time zone 'Asia/Bangkok');

  return query
  with paid_lines as (
    select l.id as line_id,
           l.menu_item_id,
           l.variant_id,
           l.qty,
           l.unit_price,
           mi.name as menu_name,
           coalesce(c.name, 'ไม่มีหมวดหมู่') as category_name,
           mi.kind::text as kind,
           mi.retail_stock_item_id
    from order_lines l
    join orders o on o.id = l.order_id and o.store_id = v_store
    join menu_items mi on mi.id = l.menu_item_id and mi.store_id = v_store
    left join categories c on c.id = mi.category_id and c.store_id = v_store
    where o.deleted_at is null
      and o.status::text = 'paid'
      and coalesce(o.closed_at, o.opened_at) >= v_start
      and coalesce(o.closed_at, o.opened_at) < v_end
      and l.store_id = v_store
      and l.deleted_at is null
      and l.status::text <> 'voided'
  ),
  line_ingredients_raw as (
    select pl.line_id, pl.menu_item_id, pl.retail_stock_item_id as stock_item_id, pl.qty::numeric as used_qty
    from paid_lines pl
    where pl.kind = 'retail' and pl.retail_stock_item_id is not null
    union all
    select pl.line_id, pl.menu_item_id, r.stock_item_id, pl.qty * r.qty as used_qty
    from paid_lines pl
    join recipes r on r.store_id = v_store
                  and r.menu_item_id = pl.menu_item_id
                  and r.deleted_at is null
                  and (r.variant_id is null or r.variant_id = pl.variant_id)
    where pl.kind = 'made'
    union all
    select pl.line_id, pl.menu_item_id, me.stock_item_id, pl.qty * me.qty as used_qty
    from paid_lines pl
    join order_line_modifiers olm on olm.store_id = v_store
                                 and olm.order_line_id = pl.line_id
                                 and olm.deleted_at is null
    join modifier_effects me on me.store_id = v_store
                            and me.modifier_id = olm.modifier_id
                            and me.deleted_at is null
    where pl.kind = 'made'
  ),
  line_ingredients_net as (
    select r.line_id, r.menu_item_id, r.stock_item_id, greatest(0, sum(r.used_qty)) as net_qty
    from line_ingredients_raw r
    group by r.line_id, r.menu_item_id, r.stock_item_id
  ),
  menu_costs as (
    select lin.menu_item_id,
           coalesce(sum(lin.net_qty * coalesce(si.avg_cost, 0)), 0) as raw_cost
    from line_ingredients_net lin
    join stock_items si on si.id = lin.stock_item_id and si.store_id = v_store
    group by lin.menu_item_id
  ),
  menu_sales as (
    select pl.menu_item_id,
           min(pl.menu_name) as menu_name,
           min(pl.category_name) as category_name,
           sum(pl.qty)::bigint as qty_sold,
           round(coalesce(sum(pl.qty * pl.unit_price), 0), 2)::numeric(12,2) as revenue
    from paid_lines pl
    group by pl.menu_item_id
  )
  select ms.menu_item_id,
         ms.menu_name,
         ms.category_name,
         ms.qty_sold,
         ms.revenue,
         round(coalesce(mc.raw_cost, 0), 2)::numeric(12,2) as est_cost,
         round(ms.revenue - round(coalesce(mc.raw_cost, 0), 2), 2)::numeric(12,2) as gross_profit,
         case
           when ms.revenue <= 0 then 0.0::numeric(10,1)
           else round(((ms.revenue - round(coalesce(mc.raw_cost, 0), 2)) / ms.revenue) * 100, 1)::numeric(10,1)
         end as margin_pct
  from menu_sales ms
  left join menu_costs mc on mc.menu_item_id = ms.menu_item_id
  order by ms.revenue desc, ms.qty_sold desc, ms.menu_name asc;
end $$;

-- ---------- 5. Stock Valuation, Waste & Stocktake Variance ----------
create or replace function report_stock_valuation(p_from date, p_to date)
returns table (
  stock_item_id uuid,
  stock_name text,
  unit text,
  current_qty numeric(12,3),
  avg_cost numeric(12,4),
  stock_value numeric(12,2),
  waste_qty numeric(12,3),
  waste_value numeric(12,2),
  stocktake_diff_qty numeric(12,3),
  stocktake_diff_value numeric(12,2)
)
language plpgsql stable set search_path = public, pg_temp as $$
declare
  v_store uuid := current_store_id();
  v_role user_role := current_user_role();
  v_start timestamptz;
  v_end timestamptz;
begin
  if v_store is null or v_role is distinct from 'owner' then
    raise exception 'only owner can view stock valuation report' using errcode = '42501';
  end if;
  if p_from is null or p_to is null then
    raise exception 'p_from and p_to are required' using errcode = '22023';
  end if;
  if p_to - p_from > 366 then
    raise exception 'date range cannot exceed 366 days' using errcode = '22023';
  end if;

  v_start := (p_from::timestamp at time zone 'Asia/Bangkok');
  v_end := ((p_to + 1)::timestamp at time zone 'Asia/Bangkok');

  return query
  select si.id as stock_item_id,
         si.name as stock_name,
         si.unit,
         coalesce(sum(m.qty), 0)::numeric(12,3) as current_qty,
         si.avg_cost::numeric(12,4) as avg_cost,
         round(coalesce(sum(m.qty), 0) * si.avg_cost, 2)::numeric(12,2) as stock_value,
         coalesce(sum(-m.qty) filter (
           where m.type = 'waste' and m.created_at >= v_start and m.created_at < v_end
         ), 0)::numeric(12,3) as waste_qty,
         round(coalesce(sum((-m.qty) * coalesce(m.unit_cost, si.avg_cost, 0)) filter (
           where m.type = 'waste' and m.created_at >= v_start and m.created_at < v_end
         ), 0), 2)::numeric(12,2) as waste_value,
         coalesce(sum(m.qty) filter (
           where m.type = 'stocktake' and m.created_at >= v_start and m.created_at < v_end
         ), 0)::numeric(12,3) as stocktake_diff_qty,
         round(coalesce(sum(m.qty * coalesce(m.unit_cost, si.avg_cost, 0)) filter (
           where m.type = 'stocktake' and m.created_at >= v_start and m.created_at < v_end
         ), 0), 2)::numeric(12,2) as stocktake_diff_value
  from stock_items si
  left join stock_movements m on m.stock_item_id = si.id and m.store_id = v_store
  where si.store_id = v_store
    and si.deleted_at is null
  group by si.id, si.name, si.unit, si.avg_cost
  order by si.name asc;
end $$;

-- ---------- 6. Staff Audit (Void / Cancel / Discount) ----------
create or replace function report_staff_audit(p_from date, p_to date)
returns table (
  created_at timestamptz,
  actor_id uuid,
  actor_name text,
  action text,
  target_table text,
  target_id uuid,
  amount numeric(12,2),
  reason text,
  detail jsonb
)
language plpgsql stable set search_path = public, pg_temp as $$
declare
  v_store uuid := current_store_id();
  v_role user_role := current_user_role();
  v_start timestamptz;
  v_end timestamptz;
begin
  if v_store is null or v_role is distinct from 'owner' then
    raise exception 'only owner can view staff audit report' using errcode = '42501';
  end if;
  if p_from is null or p_to is null then
    raise exception 'p_from and p_to are required' using errcode = '22023';
  end if;
  if p_to - p_from > 366 then
    raise exception 'date range cannot exceed 366 days' using errcode = '22023';
  end if;

  v_start := (p_from::timestamp at time zone 'Asia/Bangkok');
  v_end := ((p_to + 1)::timestamp at time zone 'Asia/Bangkok');

  return query
  select a.created_at,
         a.actor_id,
         coalesce(pr.display_name, '') as actor_name,
         a.action,
         a.ref_table as target_table,
         a.ref_id as target_id,
         round(a.amount, 2)::numeric(12,2) as amount,
         a.reason,
         a.detail
  from audit_log a
  left join profiles pr on pr.user_id = a.actor_id and pr.store_id = v_store
  where a.store_id = v_store
    and a.action in ('void_bill', 'void_bill_duplicate', 'void_line', 'cancel_bill', 'discount')
    and a.created_at >= v_start
    and a.created_at < v_end
  order by a.created_at desc, a.id desc;
end $$;

-- ---------- 7. Function Privileges ----------
revoke all on function
  report_sales_summary(date, date),
  report_promptpay_ledger(date, date),
  report_shift_summary(date, date),
  report_menu_profit(date, date),
  report_stock_valuation(date, date),
  report_staff_audit(date, date)
from public, anon;

grant execute on function
  report_sales_summary(date, date),
  report_promptpay_ledger(date, date),
  report_shift_summary(date, date),
  report_menu_profit(date, date),
  report_stock_valuation(date, date),
  report_staff_audit(date, date)
to authenticated;
