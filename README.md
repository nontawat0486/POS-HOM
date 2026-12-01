# POS-HOM (POS System Homphippi)

ระบบ POS แบบ **Offline-First** สำหรับร้านอาหารและกาแฟขนาดเล็ก (1 สาขา) มีระบบจัดการสต็อกในตัวและรองรับการรับชำระผ่าน PromptPay QR ออกแบบให้ใช้งานง่ายบนแท็บเล็ต (iPad / Android) สำหรับพนักงานทุกวัย โดยเน้น **ปุ่มใหญ่ ข้อความภาษาไทย และขั้นตอนน้อย**

## Tech Stack
- **Frontend:** React 19 + TypeScript + Vite 8 (PWA)
- **Local Database:** Dexie (IndexedDB) — แหล่งอ่านเขียนหลักของ UI เพื่อให้ทำงานออฟไลน์ได้เต็มรูปแบบ
- **Backend:** Supabase (Postgres 17, Auth, Row-Level Security, Realtime)
- **การพิมพ์:** เครื่องพิมพ์ความร้อน 80mm (LAN / WiFi) ผ่าน `print-bridge/`

## หลักการออกแบบสำคัญ
- **Offline-First:** UI อ่านและเขียนผ่าน Dexie เท่านั้น ทุกการเปลี่ยนแปลงลง `outbox` ใน transaction เดียวกัน แล้วให้ Sync Engine ทยอยส่งขึ้น Supabase
- **Client-Generated ID:** ใช้ UUIDv7 ทุกตาราง ไม่ต้องพึ่ง ID จากเซิร์ฟเวอร์
- **Append-Only Audit & Ledger:** `stock_movements`, `payments`, และ `audit_log` ห้ามแก้ไขหรือลบทิ้ง การปรับปรุงทำด้วยการเพิ่มรายการกลับยอด
- **สต็อกคำนวณจากยอดเคลื่อนไหว:** ยอดคงเหลือคือผลรวมของ `stock_movements` (ตัดสต็อกเมื่อส่งเข้าครัว)
- **ความแม่นยำของเงิน:** คำนวณในหน่วยสตางค์ (integer) เสมอ แปลงเป็นบาทเฉพาะตอนแสดงผลและบันทึก
- **Security by RLS:** ทุกตารางมี `store_id` และบังคับสิทธิ์ตามบทบาทด้วย Postgres RLS เป็นด่านจริง
- **Soft Delete:** ไม่ลบแถวจริง ใช้ `deleted_at` และซิงก์ข้อมูลด้วย `synced_at` จากเวลาเซิร์ฟเวอร์

## บทบาทผู้ใช้
| สิทธิ์การใช้งาน | `server` (เสิร์ฟ) | `cashier` (แคชเชียร์/หัวหน้ากะ) | `owner` (เจ้าของร้าน) |
| :--- | :---: | :---: | :---: |
| เปิดโต๊ะ / สั่งอาหาร | ได้ | ได้ | ได้ |
| รับชำระเงิน / Void / ส่วนลด / สต็อก / ปิดกะ | ไม่ได้ | ได้ | ได้ |
| จัดการเมนู / สูตร / ราคา / รายงานกำไร / ผู้ใช้ | ไม่ได้ | ไม่ได้ | ได้ |

## โครงสร้างโฟลเดอร์
```text
pos/
├── app/                 # Web App (React + TypeScript + Vite PWA)
│   ├── src/
│   │   ├── core.ts      # singleton: db, sync engine, session, write(), softDelete()
│   │   ├── db/          # Dexie schema, outbox, pull, sync engine, Supabase remote
│   │   ├── lib/         # UUIDv7, money (สตางค์), PIN hash, voidBill
│   │   ├── features/    # auth, staff, sync, review (และโมดูลสเต็ปถัดไป)
│   │   └── components/
│   └── scripts/
│       └── db-test.mjs  # ทดสอบ migration และสิทธิ์ตามบทบาทบน PGlite
├── supabase/
│   ├── migrations/      # SQL migrations (0001–0007)
│   └── seed.sql         # ข้อมูลตัวอย่าง (รันหลัง bootstrap_store)
├── docs/                # เอกสารสถาปัตยกรรม การตัดสินใจ และความคืบหน้า
└── print-bridge/        # บริการรับ print_jobs ส่ง ESC/POS (สเต็ป 5)
```

## การติดตั้งและรันในเครื่อง

1. ติดตั้ง dependencies ใน `app/`:
   ```bash
   cd app
   npm install
   ```
2. สร้างไฟล์ `app/.env.local` จาก `app/.env.example` แล้วใส่ Supabase URL และ Publishable Key ของโปรเจกต์ (ห้าม commit `.env.local` หรือ service role key)
3. รันคำสั่งพัฒนาและทดสอบในโฟลเดอร์ `app/`:
   ```bash
   npm run dev          # เริ่ม dev server (http://localhost:5173)
   npm run typecheck    # ตรวจ TypeScript (tsc --noEmit)
   npm run test         # รัน Unit Tests (Vitest)
   npm run test:db      # รัน Migrations + ตรวจสิทธิ์ RLS บน PGlite
   npm run build        # ตรวจ typecheck และ build production
   ```

## เอกสารเพิ่มเติม
- [`docs/PROGRESS.md`](docs/PROGRESS.md) — สถานะความคืบหน้าและรายการงานค้าง
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — สถาปัตยกรรมระบบและกฎการซิงก์
- [`docs/DECISIONS.md`](docs/DECISIONS.md) — บันทึกการตัดสินใจทางเทคนิค
- [`docs/BILL_LIFECYCLE.md`](docs/BILL_LIFECYCLE.md) — วงจรชีวิตบิล การล็อกบิล และการ Void
