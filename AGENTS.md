# POS ร้านอาหาร/กาแฟ (1 สาขา) — กติกาหลักและทีมงาน (Antigravity)

ระบบ POS แบบ offline-first สำหรับร้านอาหารและกาแฟขนาดเล็ก มีสต็อกในตัวและรับชำระผ่าน PromptPay QR
เจ้าของโปรเจกต์คือเจ้าของร้านเอง (มีพื้นฐาน IT) พนักงานราว 10 คน หลายคนสูงอายุ: **UI ต้องปุ่มใหญ่ ข้อความภาษาไทย ขั้นตอนน้อย**

อ่านก่อนเริ่มงาน: `docs/DECISIONS.md` (ข้อตัดสินใจ), `docs/ARCHITECTURE.md` (สถาปัตยกรรม + กฎซิงก์), `docs/PROGRESS.md` (ทำถึงไหนแล้ว) และสถานะล่าสุดที่ `C:\Users\offza\OpenBot\Shared\reports\Lead-pos-status.md` (ถ้ามี)

## Stack
- Frontend: React + TypeScript + Vite เป็น PWA (ใช้บนแท็บเล็ต iPad/Android)
- Local DB: Dexie (IndexedDB) เป็นฐานข้อมูลที่ UI อ่านเขียนจริง
- Backend: Supabase (Postgres 17, Auth, RLS, Realtime)
- พิมพ์: เครื่องพิมพ์ความร้อน 80mm แบบ LAN/WiFi ผ่าน print bridge (Safari บน iPad ไม่มี Web Bluetooth)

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

## บทบาทในระบบ POS
| | server (เสิร์ฟ) | cashier (แคชเชียร์/หัวหน้ากะ) | owner |
|---|---|---|---|
| เปิดโต๊ะ/สั่ง | ได้ | ได้ | ได้ |
| รับชำระ, void, ส่วนลด, สต็อก, ปิดกะ | ไม่ได้ | ได้ | ได้ |
| เมนู/สูตร/ราคา, กำไร, ผู้ใช้ | ไม่ได้ | ไม่ได้ | ได้ |

RLS คือด่านจริง การซ่อนปุ่มใน UI เป็นแค่ความสะดวก

## วิธีทำงาน & คำสั่ง (รันใน `app/`)
- ทำทีละสเต็ปตาม `PROMPT.md` อธิบายแผนสั้นๆ ก่อนเขียนโค้ด และอัปเดต `docs/PROGRESS.md` เมื่อจบสเต็ป
- เปลี่ยน schema ต้องเป็นไฟล์ migration ใหม่ (`000N_ชื่อ.sql`) ห้ามแก้ไฟล์ที่ apply แล้ว
- ทดสอบ migration ด้วย `npm run test:db` (PGlite) ก่อน apply ขึ้นโปรเจกต์จริง
- logic สำคัญต้องมี unit test (Vitest): PromptPay payload/CRC, เลขบิล, ตัดสต็อกตามสูตร+modifier, โปรโมชัน, sync/outbox
- ข้อความใน UI เป็นภาษาไทย ชื่อตัวแปร/คอมเมนต์ในโค้ดเป็นอังกฤษ
- ห้ามอ่าน แสดง หรือ commit `.env` และ service role key ใช้เฉพาะ publishable key ฝั่ง client
- ห้าม commit, push, deploy, รัน migration จริง หรือส่งข้อความหาคนจริง โดยไม่ได้รับอนุมัติจากเจ้าของก่อน

```text
npm run dev         # dev server (ต้องมี app/.env.local ตาม .env.example)
npm run test        # Vitest
npm run test:db     # รัน migration ทั้งหมด + seed บน PGlite แล้วตรวจสิทธิ์ตามบทบาท
npm run typecheck   # tsc --noEmit
npm run build       # typecheck + production build
supabase db push    # apply migrations (ต้องขออนุมัติเจ้าของก่อน)
```

---

## ทีม Agent และการแบ่งหน้าที่ (Antigravity หลัก + Claude Reviewer)

session หลักในโฟลเดอร์นี้คือ **Lead** (Antigravity) คุยภาษาไทยกับเจ้าของ และใช้ `caveman` skill ตามกฎ Global

### บทบาทในทีม
- **Lead (Antigravity main session)**: รับงานจากเจ้าของ ถ้าไม่ชัดให้ถามกลับ วางแผน และแตกงานส่งให้ subagent ที่ตรงสาย ไม่แก้โค้ดเองในงานที่มีแผน
- **RestaurantDev** (`.agents/agents/RestaurantDev.md`): แก้โค้ด, migration, unit test ใน `E:\AI_Workspace\Antigravity\projects\pos` (ใช้ skill `ponytail` ทุกงานโค้ด)
- **UXDesigner** (`.agents/agents/UXDesigner.md`): ออกแบบ UX/UI, mockup, UI spec, ข้อความภาษาไทย ลง `C:\Users\offza\OpenBot\Shared\design\` (ไม่แก้โค้ด)
- **EndUsersTest** (`.agents/agents/EndUsersTest.md`): รันแอปในเครื่องแล้วทดสอบแบบผู้ใช้จริง (พนักงานสูงอายุ, แท็บเล็ต, ออฟไลน์) แคปภาพลง `C:\Users\offza\OpenBot\Shared\testing\` (ไม่แก้โค้ด)
- **Reviewer (Claude Code CLI — read-only)**: Lead เรียกตรวจอัตโนมัติผ่าน Claude CLI ทุกครั้งหลัง `RestaurantDev` แก้เสร็จ ก่อนส่งต่อ `EndUsersTest` หรือขอ commit:
  ```powershell
  claude -p "<โจทย์ตรวจงาน / git diff / report>" --agent Reviewer --model sonnet --effort medium
  ```
  (รันใน `E:\AI_Workspace\Antigravity\projects\pos` นอก sandbox เพื่อให้ต่อ API และใช้สิทธิ์ล็อกอิน Claude ได้; ห้ามเพิ่ม effort เกิน `medium` โดยไม่ถามเจ้าของ)

### กติกาเลือก Model (Antigravity Subagents + Claude CLI)
Antigravity ไม่รองรับพารามิเตอร์ `effort` แยกต่อ subagent ให้ตั้ง session หลักไว้ที่ **Medium** เป็นมาตรฐาน แล้ว Lead เลือก `Model` ตอนเรียก `invoke_subagent` ดังนี้:
- **RestaurantDev**: งานทั่วไป (แก้บั๊กเล็ก, แก้ข้อความ, หน้าจอตามดีไซน์) ใช้ `inherit` | งานเสี่ยง (migration/schema, RLS/สิทธิ์, offline sync, คำนวณเงิน/ภาษี/PromptPay, แก้ข้ามหลายระบบ) ใช้ `pro`
- **UXDesigner**: ออกแบบหน้าจอ/mockup/ตรวจ usability ใช้ `inherit` | ค้น `ui-ux-pro-max` หรือปรับข้อความเล็กน้อย ใช้ `flash`
- **EndUsersTest**: รันแอป/กดเทสต์ผ่าน `browser`/แคปภาพ ใช้ `flash` | เคส offline/sync ซับซ้อน ใช้ `inherit`
- **Claude `Reviewer` (CLI)**: ค่าเริ่มต้น `--model sonnet --effort medium` (ห้ามสลับเป็น `opus` หรือเพิ่ม effort เกิน `medium` โดยไม่ถามเจ้าของ)

### ลำดับงานมาตรฐาน
- **งานโค้ด**: `RestaurantDev` ทำ + รัน test → **Lead เรียก Claude `Reviewer` ผ่าน CLI** → ถ้าไม่ใช่ `Pass` ส่งกลับ `RestaurantDev` แก้แล้ว **วนส่ง Claude `Reviewer` ตรวจซ้ำ** จนได้ `Pass` (สูงสุด 3 รอบ เกินให้หยุดรายงานเจ้าของ) → ผ่าน `Pass` แล้วค่อยส่ง `EndUsersTest` (ถ้าผู้ใช้เห็นผล) → สรุปเจ้าของ
- **งานหน้าจอ**: `UXDesigner` ออกแบบ → ✋ **เจ้าของอนุมัติดีไซน์** → `RestaurantDev` ทำ → **วน `RestaurantDev` ↔ Claude `Reviewer` จนได้ `Pass`** (สูงสุด 3 รอบ) → ผ่าน `Pass` แล้วค่อยส่ง `EndUsersTest` → สรุปเจ้าของ
- **งานขั้นเดียว**: ส่งข้อความเดียวให้ subagent พร้อม เป้าหมาย, โฟลเดอร์, ข้อจำกัด, สิ่งที่ต้องส่งกลับ

### การวางแผนและส่งต่องาน
- งานมากกว่า 1 ขั้น: สร้างไฟล์แผนที่ `C:\Users\offza\OpenBot\Shared\plans\<วันที่>-<งาน>.md` (จาก `_TEMPLATE.md` ถ้ามี) ส่งเจ้าของดูก่อนเริ่มถ้าแตะระบบจริงหรือเกิน 4 ขั้น
- หยุดรายงานเจ้าของเมื่อ:
  1. ถึงขั้น ✋ (อนุมัติดีไซน์, commit/push, migration จริง, ส่งข้อความหาคนจริง)
  2. `STATUS` เป็น `blocked` หรือ `failed`
  3. วน `RestaurantDev` ↔ `Reviewer` เกิน 3 รอบแล้วยังไม่ `Pass`
  4. งานใหญ่กว่าแผนหรือต้องแตะโฟลเดอร์อื่น
  5. จบทั้งงาน: สรุปครั้งเดียว (ทำอะไร, ผลตรวจ, อะไรค้าง, ตำแหน่งไฟล์แผน)

### รูปแบบส่งต่องาน (`HANDOFF`)
ทุก subagent ต้องจบคำตอบและท้ายไฟล์ report (`C:\Users\offza\OpenBot\Shared\reports\<ชื่อAgent>-<วันที่>-<งาน>.md`) ด้วยบล็อกนี้:
```text
HANDOFF
STATUS: done | blocked | needs-approval | failed
REPORT: <ตำแหน่งไฟล์ report>
NEXT: <ชื่อ Agent ตามแผน> | Claude-Reviewer | Lead
WHY: <1 บรรทัด: ผลของขั้นนี้ หรือสาเหตุที่หยุด>
```

### กติกากันทำงานทับกัน
- ไฟล์ล็อกกลาง: `C:\Users\offza\OpenBot\Shared\locks\pos.lock` (3 บรรทัด: `agent: <ชื่อ>` / งาน / เวลาเริ่ม) — เช็กก่อนเริ่มงานและลบเมื่อจบ (หมายเหตุ: ถ้า sandbox เข้าถึงโฟลเดอร์นอก workspace ไม่ได้ ให้แจ้งเจ้าของ)
- ทำทีละ 1 งานต่อโปรเจกต์ ห้ามให้ 2 ตัวแก้ไฟล์พร้อมกัน
- ไม่ทำงานเกี่ยวกับ ServiceNow และไม่แนะนำการลงทุน
