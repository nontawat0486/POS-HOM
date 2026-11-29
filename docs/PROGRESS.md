# ความคืบหน้า

| สเต็ป | งาน | สถานะ |
|---|---|---|
| 1 | Supabase schema + RLS + seed | เสร็จ (`0001`, `0002`) |
| 1.1 | เสริมซิงก์และ trigger กันสิทธิ์ (`0003_sync_guards.sql`) | เสร็จ ทดสอบในเครื่องผ่าน 40 ข้อ |
| 1.5 | apply ขึ้นโปรเจกต์ Supabase จริง | เสร็จ 13 พ.ย. 2026 (migration 4 ไฟล์) **ยังไม่ได้สร้างผู้ใช้คนแรกและยังไม่ได้รัน seed** |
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
- last-write-wins: ตอนนี้ trigger เขียนทับ `updated_at` ด้วยเวลาเซิร์ฟเวอร์ ผลคือแถวที่มาถึงเซิร์ฟเวอร์ทีหลังชนะ ไม่ใช่แถวที่แก้ทีหลังตามเวลาเครื่อง ข้อมูลหลักมี owner แก้คนเดียวจึงไม่กระทบ ต้องตัดสินใจก่อนสเต็ป 4 สำหรับ `orders`/`order_lines`
- ล็อกการแก้ lines และยอดของบิลที่ `paid` แล้ว (สเต็ป 4) ตอนนี้ล็อกเฉพาะสถานะ
- สถานีครัว/บาร์ต่อหมวดหมู่ (สเต็ป 5)
- view/RPC รายงาน (สเต็ป 7)
