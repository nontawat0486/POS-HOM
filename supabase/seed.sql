-- ข้อมูลตัวอย่างสำหรับทดสอบ (รันหลังเรียก bootstrap_store แล้วเท่านั้น ใช้ร้านแรกที่พบ)
do $$
declare
  s uuid := (select id from stores order by created_at limit 1);
  c_coffee uuid; c_food uuid; c_bakery uuid;
  i_bean uuid; i_milk uuid; i_oat uuid; i_rice uuid; i_pork uuid; i_cake uuid;
  m_latte uuid; m_pad uuid; m_cake uuid; v_hot uuid; v_iced uuid;
  g_milk uuid; mod_oat uuid;
begin
  if s is null then raise exception 'ยังไม่มีร้าน: เรียก bootstrap_store ก่อน'; end if;

  insert into categories (store_id, name, sort_order) values (s,'กาแฟ',1) returning id into c_coffee;
  insert into categories (store_id, name, sort_order) values (s,'อาหารจานเดียว',2) returning id into c_food;
  insert into categories (store_id, name, sort_order) values (s,'เบเกอรี่',3) returning id into c_bakery;

  insert into stock_items (store_id, name, unit, reorder_point, avg_cost) values (s,'เมล็ดกาแฟ','g',500,0.80) returning id into i_bean;
  insert into stock_items (store_id, name, unit, reorder_point, avg_cost) values (s,'นมวัว','ml',2000,0.05) returning id into i_milk;
  insert into stock_items (store_id, name, unit, reorder_point, avg_cost) values (s,'นมโอ๊ต','ml',1000,0.10) returning id into i_oat;
  insert into stock_items (store_id, name, unit, reorder_point, avg_cost) values (s,'ข้าวสวย','g',3000,0.03) returning id into i_rice;
  insert into stock_items (store_id, name, unit, reorder_point, avg_cost) values (s,'หมูสับ','g',1000,0.18) returning id into i_pork;
  insert into stock_items (store_id, name, unit, reorder_point, avg_cost, track_expiry) values (s,'ชีสเค้ก (ชิ้น)','ชิ้น',4,35,true) returning id into i_cake;

  insert into menu_items (store_id, category_id, name, kind, base_price) values (s,c_coffee,'ลาเต้','made',55) returning id into m_latte;
  insert into menu_items (store_id, category_id, name, kind, base_price) values (s,c_food,'กะเพราหมูสับ','made',60) returning id into m_pad;
  insert into menu_items (store_id, category_id, name, kind, retail_stock_item_id, base_price) values (s,c_bakery,'ชีสเค้ก','retail',i_cake,85) returning id into m_cake;

  insert into item_variants (store_id, menu_item_id, name, price_delta) values (s,m_latte,'ร้อน',0) returning id into v_hot;
  insert into item_variants (store_id, menu_item_id, name, price_delta) values (s,m_latte,'เย็น',5) returning id into v_iced;

  -- สูตร: ลาเต้ 1 แก้ว = เมล็ด 18g + นม 150ml, กะเพรา 1 จาน = ข้าว 200g + หมู 80g
  insert into recipes (store_id, menu_item_id, stock_item_id, qty) values
    (s,m_latte,i_bean,18), (s,m_latte,i_milk,150),
    (s,m_pad,i_rice,200), (s,m_pad,i_pork,80);

  -- ตัวเลือก: เปลี่ยนเป็นนมโอ๊ต (+10 บาท, ลดนมวัว 150 เพิ่มนมโอ๊ต 150)
  insert into modifier_groups (store_id, name, max_select) values (s,'ชนิดนม',1) returning id into g_milk;
  insert into modifiers (store_id, group_id, name, price_delta) values (s,g_milk,'นมโอ๊ต',10) returning id into mod_oat;
  insert into modifier_effects (store_id, modifier_id, stock_item_id, qty) values
    (s,mod_oat,i_milk,-150), (s,mod_oat,i_oat,150);
  insert into item_modifier_groups (store_id, menu_item_id, group_id) values (s,m_latte,g_milk);

  insert into dining_tables (store_id, name, sort_order) values (s,'T1',1),(s,'T2',2),(s,'T3',3);
  insert into devices (store_id, code, name) values (s,'A','แท็บเล็ตแคชเชียร์');
end $$;
