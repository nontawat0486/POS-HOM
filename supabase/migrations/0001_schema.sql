-- POS ร้านอาหาร/กาแฟ 1 สาขา: schema หลัก (สเต็ป 1)
-- หลักการ: id สร้างที่เครื่อง (uuid), ธุรกรรม append-only, สต็อก = ผลรวม stock_movements

-- ---------- Enums ----------
create type user_role     as enum ('owner', 'cashier', 'server');
create type item_kind     as enum ('made', 'retail');            -- made = ตามสูตร, retail = ตามชิ้น
create type order_channel as enum ('dine_in', 'takeaway', 'preorder');
create type order_status  as enum ('open', 'paid', 'cancelled');
create type line_status   as enum ('new', 'sent', 'preparing', 'ready', 'served', 'voided');
create type pay_method    as enum ('cash', 'promptpay');
create type move_type     as enum ('purchase', 'sale', 'sale_return', 'waste', 'adjust', 'stocktake');

-- ---------- ร้าน / ผู้ใช้ / อุปกรณ์ ----------
create table stores (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  promptpay_id text,                    -- เบอร์มือถือ/เลขบัตร/e-Wallet ID ที่ใช้สร้าง QR
  promptpay_kind text check (promptpay_kind in ('phone', 'national_id', 'ewallet')),
  vat_registered boolean not null default false,
  created_at timestamptz not null default now()
);

create table profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  store_id uuid not null references stores(id),
  display_name text not null,
  role user_role not null,
  pin_hash text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table devices (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id),
  code text not null,                   -- prefix เลขบิล เช่น 'A'
  name text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (store_id, code)
);

-- ---------- เมนู ----------
create table categories (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id),
  name text not null,
  sort_order int not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table stock_items (               -- วัตถุดิบ + สินค้าสำเร็จรูปรวมกัน
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id),
  name text not null,
  unit text not null,                   -- g, ml, ชิ้น ฯลฯ
  barcode text,
  reorder_point numeric(12,3) not null default 0,
  avg_cost numeric(12,4) not null default 0,   -- ต่อ 1 unit
  track_expiry boolean not null default false,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index stock_items_barcode_uq on stock_items (store_id, barcode) where barcode is not null;

create table menu_items (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id),
  category_id uuid references categories(id),
  name text not null,
  kind item_kind not null default 'made',
  retail_stock_item_id uuid references stock_items(id),   -- ใช้เมื่อ kind = 'retail'
  base_price numeric(10,2) not null check (base_price >= 0),
  active boolean not null default true,
  sort_order int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((kind = 'retail') = (retail_stock_item_id is not null))
);

create table item_variants (             -- ขนาด / ร้อน-เย็น-ปั่น
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id),
  menu_item_id uuid not null references menu_items(id) on delete cascade,
  name text not null,
  price_delta numeric(10,2) not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table modifier_groups (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id),
  name text not null,                   -- เช่น 'นม', 'ท็อปปิ้ง', 'ความหวาน'
  min_select int not null default 0,
  max_select int not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table modifiers (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id),
  group_id uuid not null references modifier_groups(id) on delete cascade,
  name text not null,
  price_delta numeric(10,2) not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table item_modifier_groups (
  store_id uuid not null references stores(id),
  menu_item_id uuid not null references menu_items(id) on delete cascade,
  group_id uuid not null references modifier_groups(id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (menu_item_id, group_id)
);

create table promotions (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id),
  name text not null,
  kind text not null check (kind in ('percent', 'amount', 'combo')),
  value numeric(10,2) not null,
  rules jsonb not null default '{}'::jsonb,   -- เช่น {"requires":[menu_item_id,...]} สำหรับเซต
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ---------- สูตร ----------
create table recipes (                   -- menu_item (และ variant ถ้าระบุ) -> วัตถุดิบ
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id),
  menu_item_id uuid not null references menu_items(id) on delete cascade,
  variant_id uuid references item_variants(id) on delete cascade,
  stock_item_id uuid not null references stock_items(id),
  qty numeric(12,3) not null check (qty > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table modifier_effects (          -- modifier -> วัตถุดิบที่เพิ่ม/ลด
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id),
  modifier_id uuid not null references modifiers(id) on delete cascade,
  stock_item_id uuid not null references stock_items(id),
  qty numeric(12,3) not null,            -- ติดลบได้ (เช่น เปลี่ยนนม: -นมวัว +นมโอ๊ต)
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ---------- ซื้อเข้า / สต็อก ----------
create table suppliers (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id),
  name text not null,
  phone text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table purchases (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id),
  supplier_id uuid references suppliers(id),
  purchased_on date not null default current_date,
  note text,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table purchase_lines (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id),
  purchase_id uuid not null references purchases(id) on delete cascade,
  stock_item_id uuid not null references stock_items(id),
  qty numeric(12,3) not null check (qty > 0),
  unit_cost numeric(12,4) not null check (unit_cost >= 0),
  expires_on date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table stocktakes (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id),
  taken_on date not null default current_date,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table stocktake_lines (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id),
  stocktake_id uuid not null references stocktakes(id) on delete cascade,
  stock_item_id uuid not null references stock_items(id),
  system_qty numeric(12,3) not null,     -- ยอดในระบบ ณ ตอนนับ
  counted_qty numeric(12,3) not null,    -- ยอดนับจริง
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table stock_movements (           -- append-only: หัวใจของสต็อก
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id),
  stock_item_id uuid not null references stock_items(id),
  type move_type not null,
  qty numeric(12,3) not null,            -- + เข้า, - ออก
  unit_cost numeric(12,4),
  expires_on date,
  ref_table text,                        -- 'order_lines' | 'purchase_lines' | 'stocktake_lines'
  ref_id uuid,
  reason text,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now()
);
create index stock_movements_item_idx on stock_movements (store_id, stock_item_id);
create index stock_movements_ref_idx on stock_movements (ref_table, ref_id);

-- ---------- ขาย ----------
create table dining_tables (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id),
  name text not null,
  sort_order int not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table cash_shifts (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id),
  opened_by uuid references auth.users(id),
  opened_at timestamptz not null default now(),
  opening_cash numeric(10,2) not null default 0,
  closed_by uuid references auth.users(id),
  closed_at timestamptz,
  counted_cash numeric(10,2),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table orders (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id),
  device_id uuid references devices(id),
  bill_no text not null,                 -- 'A-251113-0042' (prefix ตามเครื่อง)
  channel order_channel not null,
  status order_status not null default 'open',
  table_id uuid references dining_tables(id),
  customer_name text,
  pickup_at timestamptz,                 -- สำหรับสั่งล่วงหน้า
  discount_total numeric(10,2) not null default 0,
  vat_amount numeric(10,2),              -- เว้นไว้สำหรับกรณีจด VAT ภายหลัง
  total numeric(10,2) not null default 0,
  opened_by uuid references auth.users(id),
  shift_id uuid references cash_shifts(id),
  opened_at timestamptz not null default now(),
  closed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (store_id, bill_no)
);

create table order_lines (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id),
  order_id uuid not null references orders(id) on delete cascade,
  menu_item_id uuid not null references menu_items(id),
  variant_id uuid references item_variants(id),
  qty int not null check (qty > 0),
  unit_price numeric(10,2) not null,     -- ราคา ณ ตอนขาย (รวม variant + modifier)
  sweetness text,
  spice text,
  note text,
  status line_status not null default 'new',
  sent_at timestamptz,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table order_line_modifiers (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id),
  order_line_id uuid not null references order_lines(id) on delete cascade,
  modifier_id uuid not null references modifiers(id),
  price_delta numeric(10,2) not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table payments (                  -- append-only
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id),
  order_id uuid not null references orders(id),
  method pay_method not null,
  amount numeric(10,2) not null check (amount > 0),
  tendered numeric(10,2),                -- เงินสดที่รับมา
  promptpay_ref text,                    -- เลขอ้างอิง/หมายเหตุจากสลิป
  confirmed_by uuid references auth.users(id),
  created_at timestamptz not null default now()
);

create table print_jobs (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id),
  kind text not null check (kind in ('receipt', 'kitchen_ticket')),
  order_id uuid references orders(id) on delete cascade,
  payload jsonb not null,
  status text not null default 'pending' check (status in ('pending', 'printed', 'failed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table audit_log (                 -- append-only
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id),
  action text not null,                  -- 'void_line' | 'discount' | 'stock_adjust' | 'cancel_bill' ...
  ref_table text,
  ref_id uuid,
  amount numeric(10,2),
  reason text,
  actor_id uuid references auth.users(id),
  approver_id uuid references auth.users(id),
  created_at timestamptz not null default now()
);

-- ---------- ดัชนี ----------
create index orders_store_opened_idx on orders (store_id, opened_at desc);
create index orders_open_idx on orders (store_id) where status = 'open';
create index order_lines_order_idx on order_lines (order_id);
create index payments_order_idx on payments (order_id);
create index audit_log_store_idx on audit_log (store_id, created_at desc);

-- ---------- ตัวช่วย ----------
create or replace function current_store_id() returns uuid
language sql stable security definer set search_path = public as
$$ select store_id from profiles where user_id = auth.uid() and active $$;

create or replace function current_user_role() returns user_role
language sql stable security definer set search_path = public as
$$ select role from profiles where user_id = auth.uid() and active $$;

create or replace function set_updated_at() returns trigger
language plpgsql as $$ begin new.updated_at = now(); return new; end $$;

-- ผู้ใช้คนแรกสร้างร้านและกลายเป็นเจ้าของ
create or replace function bootstrap_store(p_store_name text, p_display_name text)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_store uuid;
begin
  if auth.uid() is null then raise exception 'not authenticated'; end if;
  if exists (select 1 from profiles where user_id = auth.uid()) then
    raise exception 'profile already exists';
  end if;
  insert into stores (name) values (p_store_name) returning id into v_store;
  insert into profiles (user_id, store_id, display_name, role)
    values (auth.uid(), v_store, p_display_name, 'owner');
  return v_store;
end $$;
revoke all on function bootstrap_store(text, text) from public, anon;
grant execute on function bootstrap_store(text, text) to authenticated;

-- ยอดสต็อกคงเหลือ = ผลรวม movements
create view stock_levels with (security_invoker = true) as
select si.store_id, si.id as stock_item_id, si.name, si.unit, si.reorder_point,
       coalesce(sum(m.qty), 0) as on_hand,
       coalesce(sum(m.qty), 0) <= si.reorder_point as is_low
from stock_items si
left join stock_movements m on m.stock_item_id = si.id
group by si.store_id, si.id;

-- ---------- updated_at trigger ----------
do $$
declare t text;
begin
  for t in
    select c.table_name from information_schema.columns c
    where c.table_schema = 'public' and c.column_name = 'updated_at'
      and c.table_name in (select table_name from information_schema.tables
                           where table_schema = 'public' and table_type = 'BASE TABLE')
  loop
    execute format('create trigger trg_%1$s_updated before update on %1$I
                    for each row execute function set_updated_at()', t);
  end loop;
end $$;
