# ความคืบหน้า

| สเต็ป | งาน | สถานะ |
|---|---|---|
| 1 | Supabase schema + RLS + seed | เสร็จ (`0001`, `0002`) |
| 1.1 | เสริมซิงก์และ trigger กันสิทธิ์ (`0003_sync_guards.sql`) | เสร็จ ทดสอบในเครื่องผ่าน 40 ข้อ |
| 1.5 | apply ขึ้นโปรเจกต์ Supabase จริง | เสร็จ (migration `0001`–`0013` apply แล้ว, Edge Function `create-staff` v2 deploy แล้ว, สร้างผู้ใช้คนแรก/ร้าน/PIN/เครื่องแล้ว, รัน `supabase/seed.sql` แล้ว) |
| 2 | โครง PWA + Dexie + ซิงก์ + Auth/PIN | เสร็จ (Vitest 124, PGlite 338, `EndUsersTest` ผ่านบน `pos-preview`; เหลือเทสต์ flow จริงหลัง login กับ Supabase) |
| 3 | เมนู ตัวเลือก สูตร | เสร็จ (2 ธ.ค. 2026: `features/menu/`, Vitest 135/135, PGlite 338/338, `vite build`, Claude `Reviewer` Pass, `EndUsersTest` 8/8 Pass บน `pos-preview`) |
| 4 | ออเดอร์ โต๊ะ ชำระเงิน ปิดกะ | เสร็จ (2 ธ.ค. 2026: `0008_order_commands.sql` apply ขึ้น Supabase แล้ว + Vitest 159/159 + PGlite 387/387 + `vite build` + Claude `Reviewer` Pass + `EndUsersTest` 8/8 Pass + เก็บ 3 จุดเล็กแล้ว) |
| 5 | KDS + print bridge | เสร็จ (3 ธ.ค. 2026: `0011_kds_stations.sql` apply ขึ้น Supabase แล้ว + Realtime pull + `features/kds/` + `print-bridge/` แบบ A Raster Bitmap + Vitest 190/190 & 12/12 + PGlite 499/499 + Claude `Reviewer` รอบ 3 Pass + `EndUsersTest` 4/4 Pass) |
| 6 | สต็อก | เสร็จ (4 ธ.ค. 2026: `0012_stock_ops.sql` apply ขึ้น Supabase แล้ว + `stockOps.ts`/`barcode.ts` + `features/stock/` + POS barcode scan + Vitest 202/202 + PGlite 548/548 + Claude `Reviewer` รอบ 2 Pass + `EndUsersTest` 7/7 Pass) |
| 7 | รายงาน + ทดสอบก่อนใช้จริง | เสร็จ (4 ธ.ค. 2026: `0013_reports.sql` apply ขึ้น Supabase แล้ว + `lib/reports.ts` + `features/reports/` + `docs/LAUNCH_CHECKLIST.md` + Vitest 210/210 + PGlite 603/603 + Claude `Reviewer` รอบ 2 Pass + `EndUsersTest` 5/5 Pass) |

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
- `app/` Vite 8 + React 19 + TypeScript 7 + `vite-plugin-pwa` (service worker cache ตัวแอป, ไอคอน `apple-touch-icon.png` 180×180 + `icon-192.png` + `icon-512.png`)
- Dexie: 27 ตารางตรงกับ migration + `outbox`, `sync_state`, `meta`, `local_users`
- ซิงก์: push ตามลำดับ + backoff + สถานะ `failed` + รวมรายการแก้ซ้ำแถวเดียวกันแบบปลอดภัย (`enqueueOutboxEntry` ใน `outbox.ts` กันรวมเข้าแถวที่กำลังส่ง/ข้ามแถวลูก/ข้ามแถวแม่ที่เพิ่งเพิ่ม พร้อมตรวจ payload หลังส่งใน `pushOutbox`), pull ด้วย `synced_at` ย้อน 30 วินาที (รายละเอียดใน `docs/ARCHITECTURE.md`)
- Auth: login ครั้งแรกด้วยรหัสผ่าน, สร้างร้าน, ตั้ง PIN, หน้าล็อกเลือกชื่อ + PIN (ใช้ออฟไลน์ได้) + โหมด `จัดการผู้ใช้บนเครื่องนี้` (`นำออกจากเครื่อง`), `ChangePinDialog` เปลี่ยน PIN ของตัวเอง (ออนไลน์), ล็อกอัตโนมัติเมื่อไม่ได้ใช้งาน (`idleLock.ts` ปิดชั่วคราวบน KDS, ตั้งค่าเวลาเฉพาะ `owner`/`cashier`), session แยกรายคน
- ลงทะเบียนเครื่อง (เลือกจากรายการ หรือเจ้าของเพิ่มใหม่)
- shell: แถบสถานะออนไลน์/ออฟไลน์, จำนวนรอส่ง, จำนวนส่งไม่ผ่าน, ชื่อผู้ใช้, ปุ่มสลับผู้ใช้, ปุ่มหน้าหลัก `เปลี่ยน PIN` และตั้งเวลา `ล็อกอัตโนมัติ` (เฉพาะ `owner`/`cashier`)
- หน้า "พนักงาน" (owner): สร้างบัญชีพนักงานจากในแอปโดยตรง (ชื่อจริง นามสกุล ชื่อที่แสดง ชื่อผู้ใช้ รหัสผ่านเริ่มต้น บทบาท `server`/`cashier` ผ่าน Edge Function `create-staff`), รีเซ็ต PIN, ปิด/เปิดการใช้งานพนักงาน (`setStaffActive`, ซ่อนปุ่มสำหรับตัวเอง พร้อมคำเตือนให้ส่งข้อมูลจากทุกเครื่องก่อนปิดการใช้งาน)
- หน้า "สถานะการส่งข้อมูล": รายการที่เซิร์ฟเวอร์ไม่รับ + ลองส่งใหม่
- `lib/`: `uuid.ts` (UUIDv7), `money.ts` (สตางค์), `pinHash.ts`, `username.ts` (แปลงชื่อผู้ใช้ ↔ `<username>@homprippri.local` และตรวจรูปแบบชื่อผู้ใช้/รหัสผ่าน), `idleLock.ts`

## การทดสอบ
- `app/` `npm run typecheck`: ผ่าน (`tsc --noEmit`)
- `app/` `npm run test` (Vitest 229 ข้อ, 21 ไฟล์): เพิ่ม `idleLock` (5 ข้อ), `authService` (`setPin` พร้อม `oldPin`, `setStaffActive`, `removeUserFromDevice`), `StaffPage` (3 ข้อ รวมคำเตือนก่อนปิดการใช้งานพนักงาน), และ `outbox` coalescing (10 ข้อ: รวมการแก้ซ้ำแถวเดียวกัน, คง `base_updated_at` และรวม `changed_cols` บนตาราง LWW, รวม `insert` + `update` เป็น `insert`, แยกคนละ `actor_id`, ไม่รวมเข้า `failed`, ไม่รวมตาราง append-only/`print_jobs`, ไม่รวมข้าม `command`/แถวลูก/แถวแม่ที่เพิ่งเพิ่ม, ไม่รวมเข้าแถวที่กำลังส่งและไม่ลบแถวที่เปลี่ยนระหว่างส่ง), ร่วมกับชุดทดสอบเดิมทั้งหมด (`reports`, `stockOps`, `barcode`, `kds`, `supabaseRemote`, `syncEngine`, `orderCommands`, `username`, `createStaffHandler`, `billNo`, `promptpay`, `stock`, `pull`, `review`, `menu`, `voidBill`, UUIDv7, เงิน, PIN hash)
- `app/` `npm run test:db` (PGlite 603 ข้อ): migration `0001`–`0013` + seed + สิทธิ์ server/cashier/owner/anon/service_role + `BILL_LIFECYCLE` + Step 4 commands + `0009`–`0012` + `0013` (`report_sales_summary`, `report_promptpay_ledger`, `report_shift_summary`, `report_menu_profit`, `report_stock_valuation`, `report_staff_audit`: คำนวณยอดสุทธิ/คืนเงิน Void/เวลา Bangkok/กำไรสูตร+modifier+retail/ของเสีย+นับสต็อก/audit, `cashier` ใช้ได้เฉพาะ `report_shift_summary` และถูกปฏิเสธ `42501` อีก 5 ฟังก์ชัน, `server`/`anon` ถูกปฏิเสธทุกฟังก์ชัน, แยกข้อมูลคนละร้าน, กันช่วงวันเกิน 366 วัน `22023` ครบ 6 ฟังก์ชัน, และตรวจ TS/SQL formula parity กับ `reports.ts`) + rollback `0013`→`0012`→`0011`→`0010`→`0009`→`0008`→`0007`→`0006`→`0005`
- `app/` `npm run build`: ผ่าน (`tsc --noEmit && vite build` + PWA precache 22 รายการ; มีคำเตือน JS > 500 kB)
- `print-bridge/` `npm run typecheck` + `npm run test` (Vitest 12 ข้อ, 1 ไฟล์) + `npm run build`: ผ่าน (`GS v 0` raster encoding, แสดงผลภาษาไทย/SVG/bitmap/ตัดอักขระควบคุม XML, ใบสั่งครัว/บาร์, ใบเสร็จ 80mm พร้อม PromptPay QR และตรา `VOID`, SSRF guard บังคับ IP วงร้าน/โดเมน `.local` และพอร์ต 9100 เท่านั้น, claim คิวแบบ atomic + retry TCP + แยก error การพิมพ์กับ DB, คิวอิสระแยกสถานี, ตัดใบสั่งเก่าเกินกำหนดโดยใช้เวลาเซิร์ฟเวอร์ `synced_at ?? created_at`, กู้คืนงาน `'printing'` ค้างเกิน `STUCK_PRINTING_MINUTES` (ค่าเริ่มต้น 2 นาที) เป็น `'failed'` เพื่อแจ้งเตือนบน KDS, `sendTcp9100` resolve ทันทีหลัง flush + กัน late error + ตั้ง timer ทำลาย socket ค้าง 2 วิ, `DRY_RUN=1`)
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

## สเต็ป 5: สิ่งที่มีแล้ว (3 ธ.ค. 2026 — เสร็จสิ้น: apply `0011` + Claude `Reviewer` รอบ 3 Pass + `EndUsersTest` 4/4 Pass)
- Migration `supabase/migrations/0011_kds_stations.sql` + Rollback `docs/rollback/0011_kds_stations.down.sql` (**apply ขึ้น Supabase จริงแล้ว**, ทดสอบบน PGlite 499/499 ผ่าน):
  - `categories.station` (`kitchen` | `bar` | `none`, ค่าเริ่มต้น `'kitchen'`)
  - `stores.kds_config` (jsonb การตั้งค่าโหมด/เครื่องพิมพ์ของ `kitchen`, `bar`, `receipt`; RLS เดิม: ทุกคนในร้านอ่านได้, `owner` เท่านั้นที่แก้ได้)
  - `print_jobs`: ขยาย `kind` รองรับ `'kitchen_ticket'`, `'bar_ticket'`, `'receipt'`, `'test'` + `status` รองรับ `'printing'` + คอลัมน์ `station`, `error`, `printed_at`, ดัชนีคิวรอพิมพ์ และ trigger `trg_print_jobs_guard` (บังคับ `kind = 'test'` เฉพาะ `owner`/`service_role`, บังคับงานใหม่เริ่มที่ `'pending'`, และให้เฉพาะ `service_role` อัปเดต `status`/`printed_at`/`error`)
- Realtime Pull Trigger (`app/src/db/supabaseRemote.ts`, `syncEngine.ts`, `core.ts`, `App.tsx`): subscribe `postgres_changes` (`orders`, `order_lines`, `order_line_modifiers`, `print_jobs`) เฉพาะร้านที่เปิดใช้, debounce ~300ms กระตุ้น `engine.kick()`, fallback polling เมื่อหลุด/ออฟไลน์, unsubscribe เมื่อล็อก/ออก, และแสดงสถานะ `'live' | 'polling' | 'offline'`
- จอครัว/บาร์ และตั้งค่าสถานี (`app/src/features/kds/` + `orderCommands.ts` + `PaymentScreen.tsx` + `App.tsx` + `dev/preview.ts`):
  - `kds.ts`: จัดคิว FIFO (`sent`, `preparing`) แยก `ครัว`/`บาร์` ตัดหมวด `none`, บังคับกฎ Q10 ทั้งการแสดงผลและกันแก้บิลปิด, ตัวช่วย `เสร็จแล้ววันนี้` (30 นาที), ตัวช่วยตรวจใบสั่งพิมพ์ไม่สำเร็จ (`recentFailedKitchenPrintJobs`), ตัวสร้าง `print_jobs`, ตัวตรวจ IP วง LAN/`.local` + พอร์ต 9100 (`isAllowedPrinterHost`, `validatePrinterHostPort`) และ `enqueueTestPrintInDb` บันทึก `stores.kds_config` ใน batch เดียวกับใบทดสอบพิมพ์ (ส่วน `tables.ts` ตั้ง `print_jobs` เป็น `writeOp: 'insert'` เพื่อใช้ `ON CONFLICT DO NOTHING` เมื่อส่งซ้ำหลังออฟไลน์)
  - `sendLinesToKitchenInDb` ใน `orderCommands.ts`: ส่งเข้าครัวพร้อมสร้าง `print_jobs` แยกสถานีใน batch เดียวกันเมื่อตั้งโหมด `'print'` หรือ `'both'`; `PaymentScreen.tsx` แยก `try/catch` การพิมพ์ใบเสร็จออกจาก `payBill` (แจ้งเตือนไทยเมื่อส่งพิมพ์ไม่สำเร็จโดยไม่หลอกว่าชำระเงินไม่สำเร็จ)
  - `KdsPage.tsx`, `KdsDoneView.tsx`, `StationSettingsView.tsx`: แท็บสถานี, เสียงเตือน Web Audio API, แถบเตือนใบสั่งพิมพ์ไม่สำเร็จบน KDS, ปุ่มลัด `เริ่มทำ`/`เสร็จแล้ว`/`เสร็จทั้งบิล` พร้อมกล่องยืนยัน, สีตามเวลารอ (<10 / ≥10 / ≥15 นาที), หน้า `ตั้งค่าสถานี` เฉพาะ `owner` พร้อมบังคับพอร์ต `9100` + ตรวจ LAN/`.local` + ทดสอบพิมพ์ที่บันทึกที่อยู่เครื่องพิมพ์พร้อมกัน, preview fixture ครบทั้งครัว/บาร์
- `print-bridge/` (Node.js + TypeScript — วิธี A: Raster Bitmap ESC/POS `GS v 0`):
  - `src/escpos.ts`: เข้ารหัส `GS v 0` กว้าง 576px (80mm @ 203dpi), ตัดกระดาษ, เปิดลิ้นชักเงินสด, ส่ง TCP 9100 (resolve ทันทีหลัง `socket.write` flush, แนบ error listener กัน late socket crash, และตั้ง unref timer ทำลาย socket หลัง 2 วิกัน half-open leak)
  - `src/raster.ts` + `src/qr.ts`: เรนเดอร์ใบสั่งครัว/บาร์ ใบเสร็จ 80mm (รองรับตรา `VOID`, ข้อความไทยล้วน `"ยอดสุทธิหลังยกเลิกบิล"`, PromptPay QR, ตัดอักขระควบคุมที่ผิดกฎ XML) และใบทดสอบพิมพ์เป็น SVG → PNG → bitmap 1-bit ด้วย `@resvg/resvg-js` + `pngjs`
  - `src/bridge.ts` + `src/index.ts`: เชื่อม Supabase ด้วย env (`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `STORE_ID`), SSRF guard (ไม่ใช้ `payload.printer_host`/`printer_port`, ยอมรับเฉพาะ IP วงร้าน/`.local` และพอร์ต `9100`), claim คิวแบบ atomic (`pending` → `printing`) + retry TCP 2 ครั้ง + แยก error DB ออกจาก TCP, คิวขนานแยกสถานี, ตัดใบสั่งเกินกำหนดจาก `synced_at ?? created_at` (`MAX_TICKET_AGE_MINUTES`, ค่าเริ่มต้น 15 นาที), กู้คืนงาน `'printing'` ค้างเกิน `STUCK_PRINTING_MINUTES` (ค่าเริ่มต้น 2 นาที) เป็น `'failed'` เพื่อแจ้งเตือนบน KDS, Realtime + polling 5 วินาที, รองรับ `DRY_RUN=1`, และแก้สคริปต์ `dev` เป็น `npm run build && node dist/index.js`

## สเต็ป 6: สิ่งที่มีแล้ว (4 ธ.ค. 2026 — เสร็จสิ้น: apply `0012` + Claude `Reviewer` รอบ 2 Pass + `EndUsersTest` 7/7 Pass)
- Migration `supabase/migrations/0012_stock_ops.sql` + Rollback `docs/rollback/0012_stock_ops.down.sql` (**apply ขึ้น Supabase จริงแล้ว**, ทดสอบบน PGlite 548/548 ผ่าน):
  - `stores.expiry_alert_days` (`int not null default 7`, ช่วง `1..90`; RLS เดิม: ทุกคนอ่านได้, `owner` แก้ได้)
  - `stock_movements`: เพิ่ม check `stock_movements_unit_cost_chk` (`unit_cost is null or unit_cost >= 0`) ร่วมกับ `stock_movements_qty_sign` ใน `0003`
  - Trigger `trg_stock_movements_avg_cost` + ฟังก์ชัน `SECURITY DEFINER` `update_avg_cost_on_purchase()` (`set search_path = public, pg_temp`, เพิกถอน execute จาก `public, anon, authenticated`) ล็อกแถว `stock_items` (`for update`) และคำนวณ `avg_cost` ถัวเฉลี่ยถ่วงน้ำหนักทศนิยม 4 ตำแหน่งฝั่งเซิร์ฟเวอร์ให้ทั้ง `owner` และ `cashier`
- Domain & Offline-First DB Ops (`app/src/db/schema.ts`, `app/src/core.ts`, `app/src/lib/stockOps.ts`, `app/src/lib/barcode.ts`):
  - `stockOps.ts`: `computeWeightedAvgCost` (BigInt scaled exact rounding), `computeStockLevels` (ยอดคงเหลือจากผลรวม `stock_movements` + low-stock + วันหมดอายุจากล็อต FIFO ที่เหลือ), `recordPurchaseInDb` (batch เดียว + อัปเดต `stock_items.avg_cost` ใน Dexie โดยไม่ส่ง `stock_items` เข้า outbox), `recordStocktakeInDb`, `recordWasteOrAdjustInDb`, `saveExpiryAlertDaysInDb`, `saveSupplierInDb` พร้อม role guard และ `audit_log`
  - `barcode.ts`: `createBarcodeScanner` (keyboard-wedge buffer, configurable interval/minLength/Enter, ข้าม editable input โดยค่าเริ่มต้น), `findRetailMenuByBarcode`, `findStockItemByBarcode`
  - Unit tests: `app/src/lib/stockOps.test.ts` (7 ข้อ) และ `app/src/lib/barcode.test.ts` (5 ข้อ)
- Stock UI & POS Barcode Scan (`app/src/features/stock/`, `OrderScreen.tsx`, `App.tsx`, `Icon.tsx`, `styles.css`, `dev/preview.ts`):
  - `StockPage.tsx` (เฉพาะ `owner`/`cashier`, ซ่อนจาก `server` พร้อม role guard): หน้าภาพรวม **สต็อกวัตถุดิบและสินค้า** (การ์ด KPI 3 ใบกดกรองได้, ตั้งวันเตือนหมดอายุ `-`/`+` สำหรับ `owner` และอ่านอย่างเดียวสำหรับ `cashier`, ปุ่มงานด่วน, กรอง/ค้นหา/สแกนบาร์โค้ด, ปุ่มลัด `บันทึกของเสีย` บนของหมดอายุ, แบนเนอร์ออฟไลน์)
  - `PurchaseView.tsx` (**ใบซื้อเข้า / รับของ**): เลือกร้านค้า + modal `+ เพิ่มร้านค้า` เฉพาะ `owner`, สแกนบาร์โค้ด/เลือกรายการพร้อมคืนโฟกัสไป `#po-barcode` อัตโนมัติ, จำนวน/ราคารวม/ราคาต่อหน่วยเชื่อมกัน, ตัวอย่าง `ต้นทุนเฉลี่ยเดิม -> ใหม่` แบบเรียลไทม์, ไฮไลต์วันหมดอายุสำหรับของสด, ยอดรวมเป็นสตางค์
  - `StocktakeView.tsx` (**นับสต็อกปิดร้าน**): แถบสรุปความคืบหน้า, ปุ่มลัด `ตรงกับระบบ`, ป้ายส่วนต่างสด, กล่องยืนยันรายการที่ต่างก่อนเรียก `recordStocktake`
  - `WasteAdjustView.tsx` (**บันทึกของเสีย / ปรับยอด**): สลับโหมด `ของเสีย`/`ปรับยอดสต็อก` (พร้อม `ลดยอด`/`เพิ่มยอด`), ตัวอย่างยอดคงเหลือหลังบันทึก + เตือนสีเหลืองเมื่อยอดจะติดลบโดยไม่บล็อกการบันทึกของเสียตามจริง, ชิปเหตุผลด่วน 4 ข้อ, กล่องยืนยันก่อนเรียก `recordWasteOrAdjust`
  - `OrderScreen.tsx`: ต่อ `createBarcodeScanner` + `findRetailMenuByBarcode` พร้อมคิวสแกน FIFO (`scanQueueRef`) กันสแกนรัวตกหล่น และเปิด `ModifierModal` เมื่อสินค้ามีขนาดหรือตัวเลือกบังคับ โดยไม่รบกวนช่องพิมพ์/modal
  - `dev/preview.ts`: เพิ่ม fixture ร้านค้า, บาร์โค้ด, สินค้าพร้อมขาย (`น้ำดื่มหอมพริบพรี 600 มล.` บาร์โค้ด `8851234000012`), รายการใกล้หมด (`เมล็ดกาแฟคั่วกลาง`, `นมสดพาสเจอร์ไรส์`), และวันหมดอายุในอีก 2–3 วันโดยคง fixture เดิมครบถ้วน

## สเต็ป 7: สิ่งที่มีแล้ว (4 ธ.ค. 2026 — เสร็จสิ้น: apply `0013` + Claude `Reviewer` รอบ 2 Pass + `EndUsersTest` 5/5 Pass)
- Migration `supabase/migrations/0013_reports.sql` + Rollback `docs/rollback/0013_reports.down.sql` (**apply ขึ้น Supabase จริงแล้ว**, ทดสอบ PGlite 603/603 ผ่าน):
  - 6 Report RPCs แบบ `SECURITY INVOKER` + `set search_path = public, pg_temp` + `revoke all from public, anon` + `grant execute to authenticated` + role guard `42501` + กันช่วงวันเกิน 366 วัน (`22023`) ภายใน: `report_sales_summary` (`owner`), `report_promptpay_ledger` (`owner`), `report_shift_summary` (`owner`/`cashier`), `report_menu_profit` (`owner`), `report_stock_valuation` (`owner`), `report_staff_audit` (`owner`)
- Pure Offline Report Engine (`app/src/lib/reports.ts` + `app/src/lib/reports.test.ts`, Vitest 8/8 ผ่าน):
  - `getDateRangePreset`, `toBangkokDateIso`, `computeSalesReport`, `computeShiftReport`, `computeMenuProfitReport`, `computeStockReport`, `computeStaffAuditReport`, `exportRowsToCsv` (คำนวณสตางค์จำนวนเต็มในเครื่องตรงสูตร SQL RPCs และกัน CSV formula-injection)
- หน้าจอรายงาน UI (`app/src/features/reports/`, `App.tsx`, `Icon.tsx`, `styles.css`, `dev/preview.ts`):
  - `ReportsPage.tsx`: แยกสิทธิ์ตามบทบาท (`owner` เห็นครบ 4 แท็บ + ปุ่ม `ส่งออกตาราง` UTF-8 BOM CSV ที่รวมรายการโอน PromptPay บนแท็บยอดขายและส่งออกเฉพาะพนักงานที่กรองอยู่บนแท็บยกเลิก/ส่วนลด, `cashier` เห็นเฉพาะ `สรุปกะ`, ซ่อนจาก `server` พร้อม role guard), แถบเลือกช่วงเวลา (`วันนี้`, `เมื่อวาน`, `7 วันล่าสุด`, `เดือนนี้`, `เลือกวัน`), แบนเนอร์แจ้งเตือนเมื่อออฟไลน์ (`แสดงข้อมูลในเครื่อง — จะอัปเดตครบทุกเครื่องเมื่อเชื่อมต่ออินเทอร์เน็ต`), โหลดเฉพาะตาราง Dexie ที่จำเป็นต่อ role และแท็บที่เปิดผ่าน `useLiveQuery`
  - `SalesReportTab.tsx`: KPI 4 ใบ, การ์ด `สรุปกะและการรับชำระ` (มุมมองแคชเชียร์เห็นเฉพาะส่วนนี้), ตารางยอดขายรายวันเมื่อเลือกหลายวัน, ตาราง `รายการโอน PromptPay (เทียบยอดธนาคาร)` (`รับเงินแล้ว`/`คืนเงินแล้ว`)
  - `MenuProfitTab.tsx`: KPI 3 ใบ, ปุ่มเรียง `ขายดีสุด`/`ขายน้อยสุด`/`กำไรสูงสุด`, อันดับเมนูพร้อมต้นทุนตามสูตร อัตรากำไร % และหมายเหตุวิธีคำนวณรายได้/ต้นทุน
  - `StockReportTab.tsx`: KPI 3 ใบ, มูลค่าสต็อกคงเหลือปัจจุบัน, ส่วนต่างจากการนับสต็อก, ประวัติของเสีย
  - `StaffAuditTab.tsx`: การ์ดสรุปรายพนักงานกดกรองได้ (ใช้ `<span>` ภายใน `<button>` ตาม HTML5 semantics) + ตารางประวัติ `ยกเลิกบิล`/`ยกเลิกรายการ`/`ส่วนลด`
  - `dev/preview.ts`: เพิ่ม fixture วันนี้ครบทั้ง 4 แท็บ (กะเช้าปิดแล้ว + กะบ่ายเปิดอยู่, บิลเงินสด/PromptPay พร้อมอ้างอิงและคืนเงิน, ของเสีย/นับสต็อก, ประวัติยกเลิก/ส่วนลดจาก `สมชาย` และ `น้อย`) โดยคง fixture สเต็ป 2–6 เดิมครบถ้วน
- Checklist ทดสอบก่อนเปิดใช้จริง (`docs/LAUNCH_CHECKLIST.md`): ครบทั้งระบบจริง (`<username>@homprippri.local`, Realtime, PromptPay 2 ธนาคาร, `print-bridge/`), ออฟไลน์ทั้งวัน, สองเครื่องพร้อมกัน, เครื่องพิมพ์/bridge ดับ + ตัดใบสั่ง 15 นาที + กู้คืน `printing`, และแท็บเล็ตแบตหมดกลางบิล

## เก็บงาน Accessibility & UX Polish (4 ธ.ค. 2026 — จาก `.unslop-anything/visits/2026-12-04-2110-pos-app.md`)
- เพิ่ม `<label htmlFor>` + `id` ครบทั้ง 4 ช่องเหตุผล (`VoidBillDialog.tsx`, `OrderDialogs.tsx`: `void-bill-reason`, `void-line-reason`, `discount-reason`, `cancel-bill-reason`)
- ปรับโฟกัส `.input:focus-within` เป็น `outline: 3px solid var(--c-primary); outline-offset: 1px;`
- เชื่อม URL hash (`#orders`, `#kds`, `#stock`, `#reports`, `#menu`, `#staff`, `#sync`, `#review`) ใน `App.tsx` โดยรักษา query string (`?db=pos-preview`), ตรวจสิทธิ์ตามบทบาท, และล้าง hash เมื่อล็อกหน้าจอ/สลับผู้ใช้เพื่อให้ผู้ใช้คนถัดไปเริ่มที่ `หน้าหลัก` เสมอ
- แยกคอมโพเนนต์ `app/src/components/Modal.tsx` บน `<dialog>` มาตรฐาน (จัดการ `Escape`, คลิกฉากหลังแบบตรวจ `pointerdown` กันลากคลุมข้อความแล้วปิดพลาด, focus trap/restore อัตโนมัติ, พร้อม fallback `open` + `Escape` + CSS overlay สำหรับ WebView เก่าที่ไม่มี `showModal()`) แทน `<div className="overlay">` ทั้งหมดในแอป
- ปรับขนาดตัวอักษรรอง `.tile-note` และ `.sb-who small` เป็น `var(--fs-body)` (`18px`), เพิ่ม `color-scheme: light`, `accent-color: var(--c-primary)`, `@media (prefers-reduced-motion: reduce)`, และใช้ `var(--shadow-1)` บน `.void-stamp`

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
- ~~ไอคอน PWA มีแค่ `icon.svg` iOS ต้องการ PNG 180x180 สำหรับ apple-touch-icon~~ เสร็จแล้ว (`apple-touch-icon.png` 180×180, `icon-192.png`, `icon-512.png`, อัปเดต `index.html` และ `vite.config.ts`)
- ~~ยังไม่ได้ต่อ Realtime เป็นตัวกระตุ้น pull (ทำพร้อม KDS ในสเต็ป 5)~~ ต่อแล้วในสเต็ป 5 (เหลือทดสอบกับ Realtime จริงหลัง apply `0011`)
- ~~ยังไม่มีหน้าเปลี่ยน PIN ของตัวเอง, ปิดการใช้งานพนักงาน, นำผู้ใช้ออกจากเครื่อง (มีฟังก์ชัน `removeUserFromDevice` แล้ว ยังไม่มีปุ่ม)~~ เสร็จแล้ว (`ChangePinDialog`, `setStaffActive` + ปุ่มบน `StaffPage`, โหมด `จัดการผู้ใช้บนเครื่องนี้` + `นำออกจากเครื่อง` บน `LockScreen`)
- ~~ยังไม่ล็อกอัตโนมัติเมื่อไม่ได้ใช้งาน~~ เสร็จแล้ว (`lib/idleLock.ts` + `useIdleLock` + ตัวเลือก `5/10/15/30/ปิด` บนหน้าหลัก; หยุดชั่วคราวอัตโนมัติบนหน้าจอ `kds`)
- ~~outbox ไม่รวมการแก้ซ้ำแถวเดียวกัน (ส่งทุกครั้งตามลำดับ)~~ เสร็จแล้ว (`enqueueOutboxEntry` ใน `outbox.ts` + `saveRows` ใน `repo.ts` พร้อม unit test)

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
- ~~สถานีครัว/บาร์ต่อหมวดหมู่ (สเต็ป 5)~~ ทำแล้วใน `0011_kds_stations.sql` และ `features/kds/` (รออนุมัติ apply)
- ~~view/RPC รายงาน (สเต็ป 7)~~ เขียน SQL RPCs `0013_reports.sql` + offline engine `lib/reports.ts` + `LAUNCH_CHECKLIST.md` แล้ว (รออนุมัติ apply `0013` และทำหน้าจอรายงานหลังอนุมัติดีไซน์)
