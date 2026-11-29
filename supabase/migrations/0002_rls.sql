-- RLS: เห็นเฉพาะข้อมูลร้านตัวเอง + แยกสิทธิ์ตามบทบาท
-- owner = เจ้าของ, cashier = แคชเชียร์/หัวหน้ากะ, server = เสิร์ฟ

do $$
declare t text;
begin
  -- เปิด RLS ทุกตาราง
  foreach t in array array[
    'stores','profiles','devices','categories','stock_items','menu_items','item_variants',
    'modifier_groups','modifiers','item_modifier_groups','promotions','recipes','modifier_effects',
    'suppliers','purchases','purchase_lines','stocktakes','stocktake_lines','stock_movements',
    'dining_tables','cash_shifts','orders','order_lines','order_line_modifiers','payments',
    'print_jobs','audit_log'
  ] loop
    execute format('alter table %I enable row level security', t);
  end loop;

  -- อ่านได้ทุกบทบาทในร้านเดียวกัน (ยกเว้น stores/audit_log จัดการแยก)
  foreach t in array array[
    'profiles','devices','categories','stock_items','menu_items','item_variants',
    'modifier_groups','modifiers','item_modifier_groups','promotions','recipes','modifier_effects',
    'suppliers','purchases','purchase_lines','stocktakes','stocktake_lines','stock_movements',
    'dining_tables','cash_shifts','orders','order_lines','order_line_modifiers','payments','print_jobs'
  ] loop
    execute format('create policy %I on %I for select to authenticated using (store_id = current_store_id())',
                   t || '_sel', t);
  end loop;

  -- เจ้าของเท่านั้นที่แก้ไขได้
  foreach t in array array[
    'profiles','devices','categories','stock_items','menu_items','item_variants',
    'modifier_groups','modifiers','item_modifier_groups','promotions','recipes','modifier_effects',
    'suppliers','dining_tables'
  ] loop
    execute format('create policy %I on %I for all to authenticated
                    using (store_id = current_store_id() and current_user_role() = ''owner'')
                    with check (store_id = current_store_id() and current_user_role() = ''owner'')',
                   t || '_owner_all', t);
  end loop;

  -- เจ้าของ + แคชเชียร์ทำได้
  foreach t in array array['purchases','purchase_lines','stocktakes','stocktake_lines','cash_shifts'] loop
    execute format('create policy %I on %I for all to authenticated
                    using (store_id = current_store_id() and current_user_role() in (''owner'',''cashier''))
                    with check (store_id = current_store_id() and current_user_role() in (''owner'',''cashier''))',
                   t || '_staff_all', t);
  end loop;

  -- ทุกบทบาทสร้าง/แก้ได้ (ไม่มี delete: ใช้ void แทน)
  foreach t in array array['orders','order_lines','order_line_modifiers','print_jobs'] loop
    execute format('create policy %I on %I for insert to authenticated
                    with check (store_id = current_store_id())', t || '_ins', t);
    execute format('create policy %I on %I for update to authenticated
                    using (store_id = current_store_id()) with check (store_id = current_store_id())',
                   t || '_upd', t);
  end loop;
end $$;

-- stores: อ่านร้านตัวเอง, เจ้าของแก้ได้ (การสร้างร้านผ่าน bootstrap_store)
create policy stores_sel on stores for select to authenticated using (id = current_store_id());
create policy stores_upd on stores for update to authenticated
  using (id = current_store_id() and current_user_role() = 'owner')
  with check (id = current_store_id() and current_user_role() = 'owner');

-- payments: เพิ่มได้เฉพาะเจ้าของ/แคชเชียร์ ห้ามแก้/ลบ
create policy payments_ins on payments for insert to authenticated
  with check (store_id = current_store_id() and current_user_role() in ('owner','cashier'));

-- stock_movements: append-only
--   ทุกบทบาท: บันทึกเฉพาะ sale/sale_return (ตัดสต็อกตอนส่งเข้าครัว)
--   เจ้าของ/แคชเชียร์: ทุกประเภท (ซื้อเข้า ของเสีย ปรับยอด นับสต็อก)
create policy stock_movements_ins on stock_movements for insert to authenticated
  with check (
    store_id = current_store_id()
    and (current_user_role() in ('owner','cashier') or type in ('sale','sale_return'))
  );

-- audit_log: append-only, อ่านได้เฉพาะเจ้าของ/แคชเชียร์
create policy audit_log_ins on audit_log for insert to authenticated
  with check (store_id = current_store_id() and actor_id = auth.uid());
create policy audit_log_sel on audit_log for select to authenticated
  using (store_id = current_store_id() and current_user_role() in ('owner','cashier'));

-- ซ่อน pin_hash จาก client (ตรวจ PIN ผ่านฟังก์ชัน security definer ในสเต็ป 2)
revoke select on profiles from authenticated;
grant select (user_id, store_id, display_name, role, active, created_at, updated_at)
  on profiles to authenticated;

-- ปิดสิทธิ์ anon ทั้งหมด
revoke all on all tables in schema public from anon;
revoke all on all functions in schema public from anon;

-- Realtime สำหรับ KDS และหลายเครื่อง
alter publication supabase_realtime add table orders, order_lines, order_line_modifiers, print_jobs;
