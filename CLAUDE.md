# POS ร้านอาหาร/กาแฟ (1 สาขา)

ระบบ POS แบบ offline-first สำหรับร้านอาหารและกาแฟขนาดเล็ก มีสต็อกในตัวและรับชำระผ่าน PromptPay QR
เจ้าของโปรเจกต์คือเจ้าของร้านเอง (มีพื้นฐาน IT) พนักงานราว 10 คน หลายคนสูงอายุ: **UI ต้องปุ่มใหญ่ ข้อความภาษาไทย ขั้นตอนน้อย**

อ่านก่อนเริ่มงาน: `docs/DECISIONS.md` (ข้อตัดสินใจ), `docs/ARCHITECTURE.md` (สถาปัตยกรรม + กฎซิงก์), `docs/PROGRESS.md` (ทำถึงไหนแล้ว)

## Stack
- Frontend: React + TypeScript + Vite เป็น PWA (ใช้บนแท็บเล็ต iPad/Android)
- Local DB: Dexie (IndexedDB) เป็นฐานข้อมูลที่ UI อ่านเขียนจริง
- Backend: Supabase (Postgres 17, Auth, RLS, Realtime)
- พิมพ์: เครื่องพิมพ์ความร้อน 80mm แบบ LAN/WiFi ผ่าน print bridge (Safari บน iPad ไม่มี Web Bluetooth)

## โครงสร้างโฟลเดอร์
```
supabase/
  migrations/0001_schema.sql   # ตาราง enum view ฟังก์ชัน (เสร็จแล้ว)
  migrations/0002_rls.sql      # RLS ตามบทบาท + Realtime (เสร็จแล้ว)
  migrations/0003_sync_guards.sql  # synced_at, deleted_at, trigger กันสถานะบิล/void, สิทธิ์ฟังก์ชัน
  migrations/0004_pin_staff.sql    # ฟังก์ชัน PIN (ตั้ง/ตรวจ/ล็อก), add_staff, reset_staff_pin
  migrations/0005_client_lww.sql   # การแก้ทีหลังตามเวลาเครื่องชนะ + sync_conflicts + นาฬิกาเครื่อง
  migrations/0006_closed_bill_lock_void.sql  # ล็อกบิลที่ปิดแล้ว + voided_bills + คืนเงิน (refund)
  migrations/0007_commands.sql     # ตาราง commands + run_command() คำสั่ง void_bill
  seed.sql                     # ข้อมูลตัวอย่าง (รันหลัง bootstrap_store)
app/                           # PWA (โครงเสร็จในสเต็ป 2)
  scripts/db-test.mjs          # ทดสอบ migration + สิทธิ์ตามบทบาทบน PGlite
  src/
    core.ts    # singleton: db, engine, session (ผู้ใช้ที่ปลดล็อกอยู่), write(), softDelete()
    hooks.ts   # useActiveUser, useOnline, useSyncStatus
    db/        # schema.ts (Dexie), tables.ts (รายการตารางซิงก์), repo.ts (saveRow), outbox.ts, pull.ts, syncEngine.ts, supabaseRemote.ts
    lib/       # uuid.ts, money.ts, pinHash.ts (ต่อไป: promptpay.ts, billNo.ts, stock.ts)
    features/  # auth, staff, sync (ต่อไป: menu, orders, payments, kitchen, stock, reports)
    components/
print-bridge/                  # บริการเล็กๆ ในร้าน รับ print_jobs ส่ง ESC/POS (สเต็ป 5)
docs/
```

## กฎที่ห้ามละเมิด
1. **Offline-first:** UI อ่านเขียน Dexie เท่านั้น ห้ามเรียก Supabase ตรงจาก component การเขียนทุกครั้งต้องผ่าน `write()`/`writeBatch()`/`softDelete()` ใน `core.ts` (ลง outbox ใน transaction เดียวกัน) แล้วให้ sync engine ส่ง ข้อยกเว้นเดียวคืองานบัญชีที่ต้องออนไลน์ใน `features/auth/authService.ts` (login, สร้างร้าน, PIN, เพิ่มพนักงาน)
2. **ID สร้างที่เครื่อง:** ใช้ UUIDv7 ทุกตาราง ห้ามพึ่ง id จากเซิร์ฟเวอร์
3. **Append-only:** `stock_movements`, `payments`, `audit_log` ห้าม update/delete การแก้ไขคือเพิ่มรายการกลับยอด
4. **สต็อก = ผลรวม `stock_movements`:** ห้ามเก็บยอดคงเหลือเป็นคอลัมน์ที่ถูกเขียนทับ
5. **ตัดสต็อกตอนส่งเข้าครัว** (`order_lines.status` เป็น `sent`): void ก่อนทำ = เพิ่ม `sale_return`, void หลังทำ = ไม่คืนสต็อก บันทึกเป็นของเสียใน `audit_log` (ห้ามเพิ่ม movement `waste` ซ้ำ)
6. **void/ส่วนลด/ปรับสต็อก ต้องเขียน `audit_log`** พร้อมเหตุผลและผู้ทำเสมอ
7. **เลขบิล:** `{รหัสเครื่อง}-{YYMMDD}-{ลำดับ 4 หลัก}` เช่น `A-261113-0042` นับลำดับแยกต่อเครื่อง
8. **เงิน:** คำนวณเป็นสตางค์ (integer) ในโค้ด แปลงเป็นบาทตอนแสดงและตอนบันทึก ห้ามใช้ float บวกเงิน
9. **ทุกแถวมี `store_id`** และ RLS บังคับผ่าน `current_store_id()` ตารางใหม่ต้องเปิด RLS และมี policy เสมอ
10. **ห้ามลบแถวจริง:** ตั้ง `deleted_at` แทน และ pull ด้วย `synced_at` (เวลาเซิร์ฟเวอร์) เท่านั้น
11. **PromptPay ตอนนี้เป็นแบบ A:** สร้าง QR ในเครื่อง แคชเชียร์กดยืนยันเอง โค้ดชำระเงินต้องอยู่หลัง interface `PaymentProvider` เพื่อเปลี่ยนเป็น gateway ภายหลัง

## บทบาท
| | server (เสิร์ฟ) | cashier (แคชเชียร์/หัวหน้ากะ) | owner |
|---|---|---|---|
| เปิดโต๊ะ/สั่ง | ได้ | ได้ | ได้ |
| รับชำระ, void, ส่วนลด, สต็อก, ปิดกะ | ไม่ได้ | ได้ | ได้ |
| เมนู/สูตร/ราคา, กำไร, ผู้ใช้ | ไม่ได้ | ไม่ได้ | ได้ |

RLS คือด่านจริง การซ่อนปุ่มใน UI เป็นแค่ความสะดวก

## วิธีทำงาน
- ทำทีละสเต็ปตาม `PROMPT.md` อธิบายแผนสั้นๆ ก่อนเขียนโค้ด และอัปเดต `docs/PROGRESS.md` เมื่อจบสเต็ป
- เปลี่ยน schema ต้องเป็นไฟล์ migration ใหม่ (`000N_ชื่อ.sql`) ห้ามแก้ไฟล์ที่ apply แล้ว
- ทดสอบ migration กับ Postgres ในเครื่องหรือ `supabase start` ก่อน apply ขึ้นโปรเจกต์จริง
- logic สำคัญต้องมี unit test (Vitest): PromptPay payload/CRC, เลขบิล, ตัดสต็อกตามสูตร+modifier, โปรโมชัน, sync/outbox
- ข้อความใน UI เป็นภาษาไทย ชื่อตัวแปร/คอมเมนต์ในโค้ดเป็นอังกฤษ
- ห้าม commit `.env` หรือ service role key ใช้เฉพาะ publishable key ฝั่ง client

## คำสั่ง (รันใน app/)
```
npm run dev                  # dev server (ต้องมี app/.env.local ตาม .env.example)
npm run test                 # Vitest
npm run test:db              # รัน migration ทั้งหมด + seed บน PGlite แล้วตรวจสิทธิ์ตามบทบาท
npm run typecheck            # tsc --noEmit
npm run build                # typecheck + production build
supabase db push             # apply migrations (ต้อง link โปรเจกต์ก่อน)
```

## เรื่องที่ยังค้าง
- โปรเจกต์ Supabase: ใช้ `POS_System` ref `zpmxedfwaouwbdmrjtit` (ap-southeast-1) apply migration `0001` ถึง `0007` แล้ว (0005-0007 apply 29 พ.ย. 2026) ยังไม่ได้สร้างผู้ใช้คนแรก (สร้างร้านทำในแอปได้หลัง login ครั้งแรก) และยังไม่ได้รัน seed
- VAT: ยังไม่ทราบสถานะการจด มี `orders.vat_amount` และ `stores.vat_registered` เผื่อไว้
- รุ่นเครื่องพิมพ์และวิธีทำ print bridge ยังไม่ได้เลือก
