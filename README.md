# POS-HOM (POS System Homphippi)

An **offline-first** Point-of-Sale (POS) Progressive Web App for a single-branch restaurant and café, with built-in inventory tracking and PromptPay QR payments. Designed for iPad and Android tablets with **large buttons, Thai UI copy, and minimal steps** for staff of all ages.

## Tech Stack
- **Frontend:** React 19 + TypeScript + Vite 8 (PWA)
- **Local Database:** Dexie (IndexedDB) — primary read/write store for the UI so the app works reliably offline
- **Backend:** Supabase (Postgres 17, Auth, Row-Level Security, Realtime)
- **Printing:** 80mm thermal printer (LAN / WiFi) via `print-bridge/`

## Core Architecture Principles
- **Offline-First:** UI reads and writes Dexie only. Every mutation writes to `outbox` in the same transaction, and the sync engine pushes changes to Supabase when online.
- **Client-Generated IDs:** Every table uses UUIDv7 generated on the device rather than server-assigned IDs.
- **Append-Only Ledger & Audit:** `stock_movements`, `payments`, and `audit_log` are never updated or deleted; adjustments are recorded as new reversing entries.
- **Derived Inventory:** Current stock levels are computed as the sum of `stock_movements` (deducted when order lines are sent to the kitchen).
- **Exact Money Math:** All monetary calculations run in integer satang (1/100 THB) in code and are converted to THB only for display and storage.
- **RLS-Enforced Security:** Every row carries `store_id` with Postgres Row-Level Security enforcing role permissions on the server.
- **Soft Deletes:** Rows are never hard-deleted; deletions set `deleted_at`, and incremental pulls sync by server `synced_at`.

## Roles & Permissions
| Capability | `server` | `cashier` | `owner` |
| :--- | :---: | :---: | :---: |
| Open tables / take orders | Yes | Yes | Yes |
| Take payment / void / discount / stock / close shift | No | Yes | Yes |
| Manage menu / recipes / pricing / profit reports / staff | No | No | Yes |

## Project Structure
```text
pos/
├── app/                 # React + TypeScript + Vite PWA
│   ├── src/
│   │   ├── core.ts      # Singletons: db, sync engine, session, write(), softDelete()
│   │   ├── db/          # Dexie schema, outbox, pull, sync engine, Supabase remote
│   │   ├── lib/         # UUIDv7, satang money math, PIN hash, voidBill
│   │   ├── features/    # auth, staff, sync, review (plus upcoming step modules)
│   │   └── components/
│   └── scripts/
│       └── db-test.mjs  # Migration + RLS role-permission test suite on PGlite
├── supabase/
│   ├── migrations/      # SQL migrations (0001–0007)
│   └── seed.sql         # Sample data (run after bootstrap_store)
├── docs/                # Architecture, decisions, bill lifecycle, and progress docs
└── print-bridge/        # Local print service forwarding print_jobs to ESC/POS (Step 5)
```

## Getting Started

1. Install dependencies in `app/`:
   ```bash
   cd app
   npm install
   ```
2. Create `app/.env.local` from `app/.env.example` with your Supabase project URL and publishable key (never commit `.env.local` or service role keys).
3. Run development and verification commands from `app/`:
   ```bash
   npm run dev          # Start local dev server (http://localhost:5173)
   npm run typecheck    # TypeScript check (tsc --noEmit)
   npm run test         # Unit tests (Vitest)
   npm run test:db      # Run all migrations + RLS checks on PGlite
   npm run build        # Typecheck + production build
   ```

## Documentation
- [`docs/PROGRESS.md`](docs/PROGRESS.md) — Current implementation status and backlog
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — System architecture and sync rules
- [`docs/DECISIONS.md`](docs/DECISIONS.md) — Technical and product decisions
- [`docs/BILL_LIFECYCLE.md`](docs/BILL_LIFECYCLE.md) — Bill states, closed-bill locking, and void rules
