# POS-HOM Print Bridge (Method A: Raster Bitmap ESC/POS)

Local print bridge for 80mm LAN/Wi-Fi thermal printers (TCP 9100). Renders Thai kitchen tickets, bar tickets, 80mm customer receipts (with PromptPay QR & VOID watermark), and test prints to a 576px 1-bit monochrome raster bitmap (`GS v 0`).

## Setup

1. Install dependencies:
   ```powershell
   npm install
   ```
2. Copy `.env.example` to `.env` and fill in `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and `STORE_ID`.
   - Set `DRY_RUN=1` to write `.png` preview images and raw `.bin` ESC/POS payloads to `./dry-run-output` without a physical printer.
3. Run in development or build for production:
   ```powershell
   npm run dev
   # or
   npm run build && npm start
   ```

## Scripts

- `npm run typecheck` — TypeScript check
- `npm test` — Vitest unit tests (`GS v 0` encoding, Thai SVG/bitmap rendering, receipt/ticket formatting, bridge job lifecycle)
- `npm run build` — compile to `dist/`
