# ความคืบหน้า

| สเต็ป | งาน | สถานะ |
|---|---|---|
| 1 | Supabase schema + RLS + seed | เสร็จ (`0001`, `0002`) |
| 1.1 | เสริมซิงก์และ trigger กันสิทธิ์ (`0003_sync_guards.sql`) | เสร็จ ทดสอบในเครื่องผ่าน 40 ข้อ |
| 1.5 | apply ขึ้นโปรเจกต์ Supabase จริง | เสร็จ (migration `0001`–`0010` apply แล้ว, Edge Function `create-staff` v2 deploy แล้ว, สร้างผู้ใช้คนแรก/ร้าน/PIN/เครื่องแล้ว, รัน `supabase/seed.sql` แล้ว) |
| 2 | โครง PWA + Dexie + ซิงก์ + Auth/PIN | เสร็จ (Vitest 124, PGlite 338, `EndUsersTest` ผ่านบน `pos-preview`; เหลือเทสต์ flow จริงหลัง login กับ Supabase) |
| 3 | เมนู ตัวเลือก สูตร | เสร็จ (2 ธ.ค. 2026: `features/menu/`, Vitest 135/135, PGlite 338/338, `vite build`, Claude `Reviewer` Pass, `EndUsersTest` 8/8 Pass บน `pos-preview`) |
| 4 | ออเดอร์ โต๊ะ ชำระเงิน ปิดกะ | เสร็จ (2 ธ.ค. 2026: `0008_order_commands.sql` apply ขึ้น Supabase แล้ว + Vitest 159/159 + PGlite 387/387 + `vite build` + Claude `Reviewer` Pass + `EndUsersTest` 8/8 Pass + เก็บ 3 จุดเล็กแล้ว) |
| 5 | KDS + print bridge | ยังไม่เริ่ม |
| 6 | สต็อก | ยังไม่เริ่ม |
| 7 | รายงาน + ทดสอบก่อนใช้จริง | ยังไม่เริ่ม |

## โปรเจกต์ Supabase
- `POS_System` ref `zpmxedfwaouwbdmrjtit` (ap-southeast-1, Postgres 17.6) restore จากสถานะพักเมื่อ 13 พ.ย. 2026
- ตารางเดิมจากระบบ Prisma เก่า 7 ตาราง (ข้อมูล 31 แถว) ถูกลบตามคำสั่งเจ้าของก่อน apply
- สถานะหลัง apply: 27 ตาราง เปิด RLS ครบ, 58 policy, `anon` ไม่มีสิทธิ์ตารางหรือฟังก์ชัน, `authenticated` ลบแถวไม่ได้, Realtime มี `orders`, `order_lines`, `order_line_modifiers`, `print_jobs`
- security advisors เหลือ WARN ประเภทเดียว 8 ข้อ (ตั้งใจ): ฟังก์ชัน `SECURITY DEFINER` ที่ `authenticated` เรียกได้ คือ `current_store_id`, `current_user_role` (จำเป็นต่อ RLS), `bootstrap_store`, `has_my_pin`, `set_my_pin`, `verify_my_pin`, `reset_staff_pin`, `add_staff` ทุกตัวตรวจสิทธิ์ข้างในเอง

## ขั้นตอนที่เจ้าของต้องทำเอง
1. ~~สร้างผู้ใช้คนแรกที่ Supabase Dashboard > Authentication > Users~~ เสร็จแล้ว (`owner` + `stores` + `profiles` + PIN + เครื่อง `AA`)
2. ~~รัน `supabase/seed.sql`~~ เสร็จแล้ว 1 ธ.ค. 2026 (หมวดหมู่ 3, วัตถุดิบ 6, เมนู 3, โต๊ะ T1–T3, เครื่อง A)
3. ทดสอบ login จริงที่ `http://localhost:5173` เพื่อยืนยัน push/pull กับ Supabase จริง (ยังค้าง)
4. ~~ตรวจและอนุมัติดีไซน์สเต็ป 3 (`docs/design/step3-menu/spec.md`, `docs/design/step3-menu/mockup.html`, Canva `https://canva.link/gg88rospepgqu6y`) ก่อนส่ง `RestaurantDev` เขียนโค้ด~~ อนุมัติและส่งพัฒนาแล้ว 2 ธ.ค. 2026

## สเต็ป 2: สิ่งที่มีแล้ว
- `app/` Vite 8 + React 19 + TypeScript 7 + `vite-plugin-pwa` (service worker cache ตัวแอป)
- Dexie: 27 ตารางตรงกับ migration + `outbox`, `sync_state`, `meta`, `local_users`
- ซิงก์: push ตามลำดับ + backoff + สถานะ `failed`, pull ด้วย `synced_at` ย้อน 30 วินาที (รายละเอียดใน `docs/ARCHITECTURE.md`)
- Auth: login ครั้งแรกด้วยรหัสผ่าน, สร้างร้าน, ตั้ง PIN, หน้าล็อกเลือกชื่อ + PIN (ใช้ออฟไลน์ได้), session แยกรายคน
- ลงทะเบียนเครื่อง (เลือกจากรายการ หรือเจ้าของเพิ่มใหม่)
- shell: แถบสถานะออนไลน์/ออฟไลน์, จำนวนรอส่ง, จำนวนส่งไม่ผ่าน, ชื่อผู้ใช้, ปุ่มสลับผู้ใช้
- หน้า "พนักงาน" (owner): สร้างบัญชีพนักงานจากในแอปโดยตรง (ชื่อจริง นามสกุล ชื่อที่แสดง ชื่อผู้ใช้ รหัสผ่านเริ่มต้น บทบาท `server`/`cashier` ผ่าน Edge Function `create-staff`), รีเซ็ต PIN
- หน้า "สถานะการส่งข้อมูล": รายการที่เซิร์ฟเวอร์ไม่รับ + ลองส่งใหม่
- `lib/`: `uuid.ts` (UUIDv7), `money.ts` (สตางค์), `pinHash.ts`, `username.ts` (แปลงชื่อผู้ใช้ ↔ `<username>@homprippri.local` และตรวจรูปแบบชื่อผู้ใช้/รหัสผ่าน)

## การทดสอบ
- `npm run typecheck`: ผ่าน (`tsc --noEmit`)
- `npm run test` (Vitest 179 ข้อ, 16 ไฟล์): `username` (ตรวจรูปแบบชื่อผู้ใช้/รหัสผ่านและแปลงเป็นอีเมล), `authService` (`signIn` ด้วยชื่อผู้ใช้/อีเมล และ `createStaff` ผ่าน Edge Function + `FunctionsHttpError`), `StaffPage` (แสดงชื่อผู้ใช้ไม่มี `@` และคัดลอกไปล็อกอินได้ตรง ๆ), `createStaffHandler` (7 เคสสำหรับ `handleCreateStaff` รวมตรวจความพร้อม `0010` ก่อน `createUser` และไม่ตอบ `201` เมื่ออ่านโปรไฟล์ไม่ได้), `billNo` (เลขบิลแยกต่อเครื่อง/รีเซ็ตรายวัน), `promptpay` (EMVCo payload + CRC-16/CCITT-FALSE + QR SVG ในเครื่อง), `stock` (ตัดสต็อก `made`/`retail` + `sale_return`), `orderCommands` (`pay_bill` รวมกัน `unsent_lines`, `cancel_bill`, `void_line` รวมเคสกันคืนสต็อกซ้ำผ่าน `pushOutbox`+`pullAll`, `set_discount`, `sendLinesToKitchen`, สรุปกะและส่วนต่างเป็นสตางค์, role guard ใน `core.ts`, chained undo/blocker, ไม่แสดง/ไม่ซ้ำ `ความหวาน` เมื่อมีกลุ่มตัวเลือกและแยกข้อความ Void PromptPay/เงินสด), `outbox`, `pull`, `syncEngine`, `review`, `menu`, `voidBill`, `supabaseRemote`, UUIDv7, เงิน, PIN hash
- `npm run test:db` (PGlite 448 ข้อ): migration `0001`–`0010` + seed + สิทธิ์ server/cashier/owner/anon/service_role + `BILL_LIFECYCLE` + Step 4 commands (`pay_bill` รวม `unsent_lines`, `cancel_bill`, `void_line` ใช้ `return_id` จากเครื่อง, `set_discount`) + `0009` username constraints/uniqueness/column grants + `0010` trigger สร้างโปรไฟล์ในธุรกรรมเดียว (ยืนยันไม่มีบัญชีค้างเมื่อสร้างโปรไฟล์ไม่สำเร็จ) + สิทธิ์ `staff_profile_trigger_ready()` + rollback `0010`→`0009`→`0008`→`0007`→`0006`→`0005`
- `npm run build`: ผ่าน (`vite build` + PWA precache 16 รายการ; มีคำเตือน JS > 500 kB)
- Deno (`create-staff`): โหลด `supabase/functions/create-staff/index.ts` + `handler.ts` และตอบ `OPTIONS 200 ok` ผ่านบนเครื่อง
- ตรวจในเบราว์เซอร์ (`EndUsersTest` 1 ธ.ค. 2026):
  - หน้า login จริง: ผ่าน (`1024×768` และ `768×1024`), login ผิดได้ข้อความไทยจาก Supabase จริง
  - โหมด Local DB (`?db=pos-preview&reset=1`, 1–2 ธ.ค. 2026): ผ่าน (PIN lock, สลับบทบาท owner/server, หน้า `ตรวจข้อมูล`, `สถานะการส่งข้อมูล`, `พนักงาน`, และ **สเต็ป 3 `จัดการเมนู` ครบ 8/8 ข้อ**: กรองหมวด, เปิด/หยุดขาย, แก้เมนู+เพิ่มขนาด `ปั่น`+บันทึก, เรียงหมวด `ขึ้น`/`ลง`, กล่องยืนยันลบหมวด, แท็บตัวเลือกเสริม/สูตร/ต้นทุน, แนวตั้ง `768×1024` ไม่ล้น, สิทธิ์ `server` ซ่อนปุ่ม `จัดการเมนู`, 0 console/page errors)

## สเต็ป 3: สิ่งที่มีแล้ว (2 ธ.ค. 2026)
- UI Spec & Mockup: `docs/design/step3-menu/spec.md`, `docs/design/step3-menu/mockup.html`, Canva (`DAHcgBt0SoY`)
- หน้า `จัดการเมนู` (`owner` เท่านั้นใน `App.tsx`, กันสิทธิ์ non-owner ไม่ให้ค้างอยู่หน้าเมนู):
  - `app/src/features/menu/menu.ts`: logic คำนวณราคา/ต้นทุน/กำไรขั้นต้นเป็นสตางค์ (รองรับ `avg_cost` 4 ตำแหน่งและ `modifier_effects` แบบมีเครื่องหมาย +/-), validation ภาษาไทย, CRUD ผ่าน `write()`/`writeBatch()`/`softDelete()` ใน `core.ts`, ใช้ `uuidv7()` และ `store_id` ทุกแถว (รวม composite key `(menu_item_id, group_id)` ของ `item_modifier_groups`)
  - `app/src/features/menu/MenuPage.tsx`, `ModifiersTab.tsx`, `MenuItemEditor.tsx`, `ConfirmDialog.tsx`: 4 แท็บ (`รายการเมนู`, `หมวดหมู่`, `ตัวเลือกเสริม`, `สูตรและต้นทุน`) + หน้าแก้ไขเมนูเต็มหน้า (ข้อมูลพื้นฐาน `made`/`retail`, ขนาด/แบบ `item_variants`, ผูกกลุ่มตัวเลือก, สูตรหลัก+เฉพาะขนาด พร้อมประมาณการต้นทุน/กำไรเรียลไทม์), ใช้ไอคอน Lucide (`Icon.tsx`) และ token เดิมจาก `styles.css`
  - `app/src/dev/preview.ts`: เพิ่มข้อมูลตัวอย่าง `categories`, `stock_items`, `menu_items`, `item_variants`, `modifier_groups`, `modifiers`, `modifier_effects`, `item_modifier_groups`, `recipes` ใน `pos-preview` โดยคง fixture เดิม (`preview-o1..o4`, `sync_conflicts`, `outbox`) ครบถ้วน
  - `app/src/features/menu/menu.test.ts`: Vitest 11 ข้อ ผ่านครบ + เก็บงานตรวจจาก `Claude-Reviewer` (ปรับ `.badge` เป็น `18px`, จำกัดช่วงราคา/ปริมาณกัน overflow, กันชื่อขนาดซ้ำและวัตถุดิบซ้ำใน `modifier_effects`) + ผ่าน `EndUsersTest` 8/8 ข้อบน `?db=pos-preview&reset=1` แล้ว

## สเต็ป 4: สิ่งที่มีแล้ว (2 ธ.ค. 2026)
- Migration `supabase/migrations/0008_order_commands.sql` + Rollback `docs/rollback/0008_order_commands.down.sql` (apply ขึ้น Supabase จริงแล้ว, ทดสอบบน PGlite ผ่าน):
  - ขยาย `run_command()` รองรับ `pay_bill` (ล็อกบิล `for update`, คำนวณ `total` ใหม่, เทียบ `expected_total`, แยกจ่ายในคำสั่งเดียว Q9), `cancel_bill` (Q1, คืนสต็อกเฉพาะ `sent` / ลงของเสีย `audit_log` หลังทำ), `void_line` (Q4/Q5/Q6, เซิร์ฟเวอร์ตรวจสถานะจริง), `set_discount` (Q6/Q12, อัปเดต `discount_total` + `total` + `audit_log`)
- Core libraries (`app/src/lib/`): `billNo.ts` (`{deviceCode}-{YYMMDD}-{4-digit}` แยกต่อเครื่อง), `promptpay.ts` (EMVCo + CRC-16/CCITT-FALSE + QR SVG ในเครื่อง), `stock.ts` (`sale` / `sale_return`), `paymentProvider.ts` (interface `PaymentProvider` + Type A manual confirm), `orderCommands.ts` + `core.ts` / `repo.ts` / `outbox.ts` / `review.ts` (chained command undo/blocker + `sendToKitchen` atomic batch + ข้อความไทย Q8)
- หน้าจอขายหน้าร้าน (`app/src/features/orders/` + `App.tsx` + `styles.css` + `dev/preview.ts`):
  - `TablesScreen`: ผังโต๊ะ `T1`–`T6` (`ว่าง` / `มีลูกค้า` + ยอดรวม + เวลานั่ง + สรุปสถานะอาหาร), `+ สั่งกลับบ้าน`, `+ สั่งล่วงหน้า`, แท็บ `บิลวันนี้`, ปุ่ม `เปิดกะ`/`ปิดกะ` (C/O)
  - `OrderScreen`: สั่งอาหาร 2 คอลัมน์, `ModifierModal` (ใส่/แก้ตัวเลือกได้เฉพาะ `new` ตาม Q3), `ส่งเข้าครัว` ตัดสต็อกพร้อมกัน, `เสิร์ฟแล้ว`, `ย้ายโต๊ะ`, `ส่วนลด` / `ยกเลิกบิล` / `VoidLineDialog` (C/O)
  - `PaymentScreen` + `ReceiptPreview` + `VoidBillDialog`: เงินสด + ปุ่มธนบัตรด่วน + คิดเงินทอน, PromptPay QR (Type A) + แยกจ่าย (Q9), ใบเสร็จ 80mm + `พิมพ์ใบเสร็จ` (`print_jobs`), Void บิลพร้อมเลือกคืน PromptPay/เงินสด + คำเตือนคืนเงินสดตอนออฟไลน์ + ป้าย `Void แล้ว (รอส่ง)` + ตราประทับ `VOID`
  - `ShiftCloseScreen`: เปิดกะ + สรุปยอดกะ (หักเงินคืนสดจาก Void ก3) + นับเงินสดจริงเทียบส่วนต่าง + กล่องยืนยันปิดกะ

## ชุดแก้สร้างบัญชีพนักงาน (3 ธ.ค. 2026 — เสร็จสิ้น: apply `0010` + deploy `create-staff` v2 + push แล้ว)
- ผ่านการตรวจจาก Reviewer รอบ 3 (`C:\Users\offza\OpenBot\Shared\reports\Reviewer-2026-12-03-pos-staff-fix-r3.md`), Vitest 179/179, PGlite 448/448, `vite build`, และ Deno `OPTIONS 200 ok` แล้ว
- Migration `supabase/migrations/0010_staff_profile_trigger.sql` + Rollback `docs/rollback/0010_staff_profile_trigger.down.sql` (**apply ขึ้น Supabase จริงแล้ว**): ผูกการสร้าง `profiles` กับ `auth.users` ในธุรกรรมเดียวผ่าน `raw_app_meta_data` พร้อม RPC `staff_profile_trigger_ready()` เฉพาะ `service_role`; ตอนย้อนกลับต้องหยุด/ย้อนฟังก์ชันพร้อมรอคำขอค้างจบก่อนถอน trigger
- Edge Function `supabase/functions/create-staff/handler.ts` + `index.ts` (**deploy v2 `ACTIVE` แล้ว**): ตรวจ `staff_profile_trigger_ready()` ก่อนเรียก `createUser` (ไม่พร้อมตอบ `503`), ไม่ตอบ `201` เมื่ออ่าน `profiles` ไม่ได้ และตรวจ `{ error }` ของ `deleteUser`
- หน้าพนักงาน `app/src/features/staff/StaffPage.tsx`: เอา `@` หน้าชื่อผู้ใช้ออก แสดง `noi` ตรงกับที่ล็อกอินได้จริงทั้งในรายชื่อและข้อความยืนยันหลังเพิ่มพนักงาน

## สิ่งที่ยังไม่ได้ทดสอบ
- **flow จริงหลัง login ทั้งหมด**: สร้างร้าน, ตั้ง PIN, ล็อก/ปลดล็อก, ลงทะเบียนเครื่อง, เพิ่มพนักงาน, push/pull กับ Supabase จริง ยังไม่ได้ลองเพราะยังไม่มีผู้ใช้
- `supabaseRemote.ts` ส่วนที่คุยกับ Supabase จริง (unit test ใช้ remote จำลอง ทดสอบเฉพาะ `classifyError`)
- การทำงานของ service worker ตอนออฟไลน์จริง และบน iPad/Android
- ยังไม่มี component test ของหน้าจอ
- ทดสอบสิทธิ์ตามบทบาทบน Supabase จริง (ตรวจแล้วเฉพาะโครงสร้าง สิทธิ์ และ advisors)
- Realtime ส่ง event จริง
- ร้านอื่นมองไม่เห็นข้อมูลกัน: ทดสอบบน Postgres 16 ในสเต็ป 1 ยังไม่อยู่ในชุดทดสอบ PGlite
- policy ของ owner แบบครบทุกตาราง, flow ของ orders/payments ทั้งเส้น
- **Staff Username + First/Last Name onboarding**: apply `0009`–`0010` และ deploy Edge Function `create-staff` v2 ขึ้น Supabase จริงแล้ว, ผ่าน `typecheck`, Vitest 179/179, PGlite 448/448, `vite build`, Deno `OPTIONS 200 ok` และ Reviewer รอบ 3 แล้ว — เหลือทดสอบสร้างพนักงานจริง 1 คนและล็อกอินด้วย `<username>@homprippri.local` บน Supabase จริงและแท็บเล็ตจริง

## งานค้างของสเต็ป 2
- ไอคอน PWA มีแค่ `icon.svg` iOS ต้องการ PNG 180x180 สำหรับ apple-touch-icon
- ยังไม่ได้ต่อ Realtime เป็นตัวกระตุ้น pull (ทำพร้อม KDS ในสเต็ป 5)
- ยังไม่มีหน้าเปลี่ยน PIN ของตัวเอง, ปิดการใช้งานพนักงาน, นำผู้ใช้ออกจากเครื่อง (มีฟังก์ชัน `removeUserFromDevice` แล้ว ยังไม่มีปุ่ม)
- ยังไม่ล็อกอัตโนมัติเมื่อไม่ได้ใช้งาน
- outbox ไม่รวมการแก้ซ้ำแถวเดียวกัน (ส่งทุกครั้งตามลำดับ)

## งานค้างใน schema (ทำเป็น migration ใหม่เมื่อถึงสเต็ปนั้น)
- last-write-wins ของ `orders`/`order_lines`: เขียนแล้วใน `0005_client_lww.sql` (ทาง A + log การชนกัน) พร้อมหน้า "ตรวจข้อมูล" ทดสอบบน PGlite แล้ว apply ขึ้น Supabase จริงแล้ว 29 พ.ย. 2026 ข้อมูลหลักยังใช้เวลาเซิร์ฟเวอร์เหมือนเดิม (owner แก้คนเดียว)
- ล็อกบิลที่ปิดแล้ว + Void: `0006_closed_bill_lock_void.sql` (บิลที่ไม่ใช่ open แก้ไม่ได้ทุกช่อง รวม lines/modifiers/payments ไม่มีข้อยกเว้นครัว, Q1-Q3 ของ `docs/BILL_LIFECYCLE.md`) + `0007_commands.sql` (ตาราง `commands`, RPC `run_command`, คำสั่ง `void_bill` ทำ Void ครบใน transaction เดียว) ทดสอบบน PGlite แล้ว apply 0005, 0006, 0007 ขึ้น Supabase จริงแล้ว 29 พ.ย. 2026 (ตอนนั้นยังไม่มีผู้ใช้และไม่มีข้อมูล) แอปต้องเป็นรุ่นที่ส่ง command (แอปรุ่นเก่าส่ง Void เป็นแถว จะถูกปฏิเสธ) SQL ย้อนอยู่ใน `docs/rollback/` (ย้อน 0007 ก่อน แล้ว 0006 แล้ว 0005)

## งานสเต็ป 4 ตาม `docs/BILL_LIFECYCLE.md` (ตกลงแล้ว 29 พ.ย. 2026)
- command `pay_bill` (5.5, ก8, Q8, Q9): คำนวณ `total` ใหม่จากรายการ เทียบ `expected_total` ทำแทนการเขียน payments + orders(paid) ทางแถว ตอนนี้ยังรับเงินและปิดบิลทางแถวได้ (C/O, บิลต้อง open)
- command `cancel_bill` (Q1): C/O + เหตุผล + `audit_log` void ทุกรายการในขั้นเดียว ระหว่างนี้ยกเลิกทางแถวได้เฉพาะ C/O และบิลที่ยังไม่รับเงิน (DB บังคับ `cancel_has_payment`)
- command `void_line` (Q4, Q6, Q12): เซิร์ฟเวอร์ตัดสินคืนสต็อกจากสถานะจริง (`sent` คืน `sale_return`, หลังจากนั้นไม่คืน ลง `audit_log` ของเสีย) ระหว่างนี้แอปต้องเขียน `audit_log` เอง
- command `set_discount` (Q6, Q12): ส่วนลด + `audit_log` ในขั้นเดียว
- ปุ่ม Void บิล (C/O, ช่องเหตุผล, เลือกคืน PromptPay หรือเงินสด ค่าเริ่มต้น PromptPay) เรียก `voidBill()` ใน `core.ts` + สถานะ "Void แล้ว (รอส่ง)" + คำเตือนคืนเงินสดตอนออฟไลน์แล้วถูกปฏิเสธ (5.4) + ตรา VOID บนใบเสร็จ ให้ UXDesigner ออกแบบก่อน
- จอครัว (Q10): ซ่อนรายการของบิลที่ไม่ใช่ open และไม่ส่งการเปลี่ยนสถานะของบิลนั้น
- หน้าสั่งอาหาร (Q3): ใส่ตัวเลือกให้รายการตอนยังเป็น `new` แล้วค่อยส่งครัว (DB ปฏิเสธตัวเลือกของรายการที่ส่งแล้ว) แก้รายการที่ส่งแล้ว = void แล้วเพิ่มใหม่

## งานค้างจากรอบ 0005/0006 (29 พ.ย. 2026)
- `total` บนบิล open ที่แก้พร้อมกัน: เจ้าของตัดสินแล้ว (ก8) ให้ `pay_bill` คำนวณใหม่จากรายการตอนชำระ (สเต็ป 4) ระหว่างนี้ค่าที่ถูกทับลง log
- ~~cursor ค้าง (Reviewer r2 ข้อ B)~~ แก้แล้ว 1 ธ.ค. 2026: `pull.ts` ตรึง cursor เฉพาะรายการ `pending` (ยังข้ามไม่เขียนทับแถว `failed`) และ `discardFailedGroup` ("ยกเลิกรายการนี้") ถอย `sync_state` cursor ของตารางไปที่ `synced_at` ของแถว (หรือ `null` ถ้าไม่มี `synced_at`) พร้อม unit test
- ~~Reviewer ข้อ 9 เดิม~~ แก้แล้ว 1 ธ.ค. 2026: `loadLookup`/`useLookup` อ่านเฉพาะคีย์ที่ใช้จาก `sync_conflicts` และ `failed` outbox แทนการอ่านทั้งตาราง, `StatusBar` `useTwoRows` ใส่ dependency array ตามค่าที่มีผลต่อความกว้าง, และ `SyncEngine`/`SyncIssuesPage`/`StatusBar` แสดงชื่อผู้ใช้เมื่อ pull ล้มเหลวด้วย `auth` (`pullUserId` + fallback ปลอดภัย) (insert op ไม่ stampLww แก้แล้ว 1 ธ.ค. 2026: `saveRows` stamp ทุก op บนตาราง lww)
- สถานีครัว/บาร์ต่อหมวดหมู่ (สเต็ป 5)
- view/RPC รายงาน (สเต็ป 7)
