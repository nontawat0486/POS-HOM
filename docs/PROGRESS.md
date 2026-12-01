# ความคืบหน้า

| สเต็ป | งาน | สถานะ |
|---|---|---|
| 1 | Supabase schema + RLS + seed | เสร็จ (`0001`, `0002`) |
| 1.1 | เสริมซิงก์และ trigger กันสิทธิ์ (`0003_sync_guards.sql`) | เสร็จ ทดสอบในเครื่องผ่าน 40 ข้อ |
| 1.5 | apply ขึ้นโปรเจกต์ Supabase จริง | เสร็จ 13 พ.ย. 2026 (migration 4 ไฟล์) + 0005-0007 เมื่อ 29 พ.ย. 2026 **ยังไม่ได้สร้างผู้ใช้คนแรกและยังไม่ได้รัน seed** |
| 2 | โครง PWA + Dexie + ซิงก์ + Auth/PIN | เขียนเสร็จ unit test ผ่าน **ยังไม่ได้ทดสอบ flow จริงหลัง login เพราะยังไม่มีผู้ใช้** |
| 3 | เมนู ตัวเลือก สูตร | ยังไม่เริ่ม |
| 4 | ออเดอร์ โต๊ะ ชำระเงิน ปิดกะ | ยังไม่เริ่ม |
| 5 | KDS + print bridge | ยังไม่เริ่ม |
| 6 | สต็อก | ยังไม่เริ่ม |
| 7 | รายงาน + ทดสอบก่อนใช้จริง | ยังไม่เริ่ม |

## โปรเจกต์ Supabase
- `POS_System` ref `zpmxedfwaouwbdmrjtit` (ap-southeast-1, Postgres 17.6) restore จากสถานะพักเมื่อ 13 พ.ย. 2026
- ตารางเดิมจากระบบ Prisma เก่า 7 ตาราง (ข้อมูล 31 แถว) ถูกลบตามคำสั่งเจ้าของก่อน apply
- สถานะหลัง apply: 27 ตาราง เปิด RLS ครบ, 58 policy, `anon` ไม่มีสิทธิ์ตารางหรือฟังก์ชัน, `authenticated` ลบแถวไม่ได้, Realtime มี `orders`, `order_lines`, `order_line_modifiers`, `print_jobs`
- security advisors เหลือ WARN ประเภทเดียว 8 ข้อ (ตั้งใจ): ฟังก์ชัน `SECURITY DEFINER` ที่ `authenticated` เรียกได้ คือ `current_store_id`, `current_user_role` (จำเป็นต่อ RLS), `bootstrap_store`, `has_my_pin`, `set_my_pin`, `verify_my_pin`, `reset_staff_pin`, `add_staff` ทุกตัวตรวจสิทธิ์ข้างในเอง

## ขั้นตอนที่เจ้าของต้องทำเอง (ยังค้าง)
1. สร้างผู้ใช้คนแรกที่ Supabase Dashboard > Authentication > Users (ติ๊ก Auto Confirm User)
2. `cd app && npm run dev` เปิด `http://localhost:5173` login ด้วยผู้ใช้นั้น แอปจะถามชื่อร้านแล้วเรียก `bootstrap_store` ให้ จากนั้นตั้ง PIN และลงทะเบียนเครื่อง
3. รัน `supabase/seed.sql` ที่ SQL editor ถ้าต้องการข้อมูลตัวอย่าง (seed สร้างเครื่องรหัส A ให้ด้วย)

## สเต็ป 2: สิ่งที่มีแล้ว
- `app/` Vite 8 + React 19 + TypeScript 7 + `vite-plugin-pwa` (service worker cache ตัวแอป)
- Dexie: 27 ตารางตรงกับ migration + `outbox`, `sync_state`, `meta`, `local_users`
- ซิงก์: push ตามลำดับ + backoff + สถานะ `failed`, pull ด้วย `synced_at` ย้อน 30 วินาที (รายละเอียดใน `docs/ARCHITECTURE.md`)
- Auth: login ครั้งแรกด้วยรหัสผ่าน, สร้างร้าน, ตั้ง PIN, หน้าล็อกเลือกชื่อ + PIN (ใช้ออฟไลน์ได้), session แยกรายคน
- ลงทะเบียนเครื่อง (เลือกจากรายการ หรือเจ้าของเพิ่มใหม่)
- shell: แถบสถานะออนไลน์/ออฟไลน์, จำนวนรอส่ง, จำนวนส่งไม่ผ่าน, ชื่อผู้ใช้, ปุ่มสลับผู้ใช้
- หน้า "พนักงาน" (owner): เพิ่มด้วยอีเมล, รีเซ็ต PIN
- หน้า "สถานะการส่งข้อมูล": รายการที่เซิร์ฟเวอร์ไม่รับ + ลองส่งใหม่
- `lib/`: `uuid.ts` (UUIDv7), `money.ts` (สตางค์), `pinHash.ts`

## การทดสอบ
- `npm run test` (Vitest 44 ข้อ): outbox (ลำดับ, retry/backoff, idempotent, แถวถูกปฏิเสธ, session หมดอายุ), pull (cursor, overlap, แบ่งหน้า, ไม่ทับของที่ยังไม่ส่ง), แยกประเภท error, UUIDv7, เงิน, PIN hash
- `npm run test:db` (PGlite 64 ข้อ): รัน migration ทั้งหมด + seed แล้วตรวจสิทธิ์ server/cashier/owner/anon บน orders, order_lines, stock_movements, payments, การล็อกบิล `paid`, ห้ามลบจริง, `synced_at`, PIN (ตั้ง/ตรวจ/ล็อก/รีเซ็ต), `add_staff`
- ตรวจในเบราว์เซอร์: หน้า login แสดงผล และ login ผิดได้ข้อความ "อีเมลหรือรหัสผ่านไม่ถูกต้อง" จาก Supabase จริง (ยืนยันว่า URL และ publishable key ใช้ได้)

## สิ่งที่ยังไม่ได้ทดสอบ
- **flow จริงหลัง login ทั้งหมด**: สร้างร้าน, ตั้ง PIN, ล็อก/ปลดล็อก, ลงทะเบียนเครื่อง, เพิ่มพนักงาน, push/pull กับ Supabase จริง ยังไม่ได้ลองเพราะยังไม่มีผู้ใช้
- `supabaseRemote.ts` ส่วนที่คุยกับ Supabase จริง (unit test ใช้ remote จำลอง ทดสอบเฉพาะ `classifyError`)
- การทำงานของ service worker ตอนออฟไลน์จริง และบน iPad/Android
- ยังไม่มี component test ของหน้าจอ
- ทดสอบสิทธิ์ตามบทบาทบน Supabase จริง (ตรวจแล้วเฉพาะโครงสร้าง สิทธิ์ และ advisors)
- Realtime ส่ง event จริง
- ร้านอื่นมองไม่เห็นข้อมูลกัน: ทดสอบบน Postgres 16 ในสเต็ป 1 ยังไม่อยู่ในชุดทดสอบ PGlite
- policy ของ owner แบบครบทุกตาราง, flow ของ orders/payments ทั้งเส้น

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
