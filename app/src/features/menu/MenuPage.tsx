import { useLiveQuery } from 'dexie-react-hooks'
import { useEffect, useRef, useState } from 'react'
import { Icon } from '../../components/Icon'
import { db } from '../../core'
import type { LocalUser } from '../../db/schema'
import { useOnline } from '../../hooks'
import { toSatang } from '../../lib/money'
import { ConfirmDialog } from './ConfirmDialog'
import { MenuItemEditor } from './MenuItemEditor'
import { ModifiersTab } from './ModifiersTab'
import {
  bahtFull,
  calcMargin,
  calcMenuCostSatang,
  calcPriceRangeSatang,
  createCategory,
  deleteCategory,
  formatPriceRange,
  loadMenuData,
  renameCategory,
  swapCategoryOrder,
  toggleMenuItemActive,
  validateCategoryName,
  type Category,
  type MarginTier,
  type MenuItem,
  type StockItem,
} from './menu'

type MenuTab = 'items' | 'categories' | 'modifiers' | 'recipes'

interface Props {
  user: LocalUser
  onEditingChange?: (editing: boolean) => void
}

const TIER_CLASS: Record<MarginTier, string> = {
  ok: 'ink-ok',
  warn: 'ink-warn',
  bad: 'ink-danger',
}

export function MenuPage({ user, onEditingChange }: Props) {
  const online = useOnline()
  const data = useLiveQuery(() => loadMenuData(db), [])

  const [tab, setTab] = useState<MenuTab>('items')
  const [catFilter, setCatFilter] = useState<string>('all')
  const [editing, setEditing] = useState<{ item: MenuItem | null; scrollToRecipe?: boolean } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Category modal + delete confirm
  const [catModal, setCatModal] = useState<{ existing: Category | null; name: string } | null>(null)
  const [catErr, setCatErr] = useState<string | null>(null)
  const [delCat, setDelCat] = useState<{ cat: Category; affected: MenuItem[] } | null>(null)

  useEffect(() => {
    onEditingChange?.(editing !== null)
  }, [editing, onEditingChange])

  useEffect(
    () => () => {
      onEditingChange?.(false)
      if (toastTimer.current) clearTimeout(toastTimer.current)
    },
    [onEditingChange],
  )

  function showSavedToast(msg: string) {
    if (toastTimer.current) clearTimeout(toastTimer.current)
    setToast(online ? msg : `${msg} (รอส่งเมื่อมีเน็ต)`)
    toastTimer.current = setTimeout(() => setToast(null), 4000)
  }

  if (!data) {
    return (
      <section className="page">
        <p className="muted">กำลังโหลด…</p>
      </section>
    )
  }

  if (editing !== null) {
    return (
      <>
        <MenuItemEditor
          storeId={user.store_id}
          data={data}
          item={editing.item}
          scrollToRecipe={editing.scrollToRecipe}
          onCancel={() => setEditing(null)}
          onSaved={(msg) => {
            setEditing(null)
            showSavedToast(msg)
          }}
          onDeleted={(msg) => {
            setEditing(null)
            showSavedToast(msg)
          }}
        />
        {toast && (
          <div className="toast" role="status">
            <span className="toast-text">
              <Icon name="check" />
              {toast}
            </span>
          </div>
        )}
      </>
    )
  }

  const categories = data.categories
  const catMap = new Map(categories.map((c) => [c.id, c]))
  const stockById = new Map<string, StockItem>(data.allStockItems.map((s) => [s.id, s]))
  const isUncat = (m: MenuItem) => !m.category_id || !catMap.has(m.category_id)
  const hasUncat = data.menuItems.some(isUncat)

  const activeFilter =
    catFilter === 'all' || (catFilter === 'uncat' && hasUncat) || catMap.has(catFilter) ? catFilter : 'all'

  const filteredItems = data.menuItems.filter((m) => {
    if (activeFilter === 'all') return true
    if (activeFilter === 'uncat') return isUncat(m)
    return m.category_id === activeFilter
  })

  async function handleToggleActive(m: MenuItem) {
    setError(null)
    try {
      const updated = await toggleMenuItemActive(m)
      showSavedToast(updated.active ? `เปิดขาย "${m.name}" แล้ว` : `หยุดขาย "${m.name}" ชั่วคราวแล้ว`)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'บันทึกไม่สำเร็จ ลองอีกครั้ง')
    }
  }

  function openCatModal(existing: Category | null) {
    setCatErr(null)
    setCatModal({ existing, name: existing?.name ?? '' })
  }

  async function submitCategory() {
    if (!catModal) return
    const err = validateCategoryName(catModal.name, categories, catModal.existing?.id)
    if (err) {
      setCatErr(err)
      return
    }
    setBusy(true)
    setCatErr(null)
    try {
      if (catModal.existing) {
        await renameCategory(catModal.existing, catModal.name, categories)
        showSavedToast('แก้ชื่อหมวดหมู่เรียบร้อย')
      } else {
        await createCategory(user.store_id, catModal.name, categories)
        showSavedToast('เพิ่มหมวดหมู่เรียบร้อย')
      }
      setCatModal(null)
    } catch (e) {
      setCatErr(e instanceof Error ? e.message : 'บันทึกไม่สำเร็จ ลองอีกครั้ง')
    } finally {
      setBusy(false)
    }
  }

  async function moveCategory(idx: number, dir: -1 | 1) {
    setError(null)
    try {
      await swapCategoryOrder(categories, idx, dir)
      showSavedToast('เปลี่ยนลำดับหมวดหมู่แล้ว')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'บันทึกไม่สำเร็จ ลองอีกครั้ง')
    }
  }

  async function confirmDeleteCategory() {
    if (!delCat) return
    setBusy(true)
    setError(null)
    try {
      await deleteCategory(delCat.cat, delCat.affected)
      if (catFilter === delCat.cat.id) setCatFilter('all')
      showSavedToast(`ลบหมวดหมู่ "${delCat.cat.name}" แล้ว`)
      setDelCat(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'ลบไม่สำเร็จ ลองอีกครั้ง')
      setDelCat(null)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="page">
      <h1>จัดการเมนู</h1>
      <p className="muted">ตั้งค่าราคา หมวดหมู่ ตัวเลือกเสริม และสูตรตัดสต็อก (เฉพาะเจ้าของร้าน)</p>

      <div className="menu-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'items'}
          className={tab === 'items' ? 'tab on' : 'tab'}
          onClick={() => setTab('items')}
        >
          <Icon name="book" />
          รายการเมนู
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'categories'}
          className={tab === 'categories' ? 'tab on' : 'tab'}
          onClick={() => setTab('categories')}
        >
          <Icon name="folder" />
          หมวดหมู่
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'modifiers'}
          className={tab === 'modifiers' ? 'tab on' : 'tab'}
          onClick={() => setTab('modifiers')}
        >
          <Icon name="sliders" />
          ตัวเลือกเสริม
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'recipes'}
          className={tab === 'recipes' ? 'tab on' : 'tab'}
          onClick={() => setTab('recipes')}
        >
          <Icon name="chart" />
          สูตรและต้นทุน
        </button>
      </div>

      {error && (
        <p className="error" role="alert">
          <Icon name="alert" />
          {error}
        </p>
      )}

      {/* TAB 1: MENU ITEMS */}
      {tab === 'items' && (
        <>
          <div className="toolbar toolbar-action-top">
            <div className="pills">
              <button
                type="button"
                className={activeFilter === 'all' ? 'pill on' : 'pill'}
                aria-pressed={activeFilter === 'all'}
                onClick={() => setCatFilter('all')}
              >
                ทั้งหมด ({data.menuItems.length})
              </button>
              {data.categories.map((c) => {
                const cnt = data.menuItems.filter((m) => m.category_id === c.id).length
                return (
                  <button
                    key={c.id}
                    type="button"
                    className={activeFilter === c.id ? 'pill on' : 'pill'}
                    aria-pressed={activeFilter === c.id}
                    onClick={() => setCatFilter(c.id)}
                  >
                    {c.name} ({cnt})
                  </button>
                )
              })}
              {hasUncat && (
                <button
                  type="button"
                  className={activeFilter === 'uncat' ? 'pill on' : 'pill'}
                  aria-pressed={activeFilter === 'uncat'}
                  onClick={() => setCatFilter('uncat')}
                >
                  ยังไม่จัดหมวด
                </button>
              )}
            </div>
            <button type="button" className="btn btn-primary" onClick={() => setEditing({ item: null })}>
              <Icon name="plus" />
              เพิ่มเมนูใหม่
            </button>
          </div>

          {filteredItems.length === 0 ? (
            <div className="panel empty">
              {data.menuItems.length === 0 ? (
                <>
                  <h2>ยังไม่มีรายการเมนู</h2>
                  <p className="muted">เริ่มเพิ่มเมนูแรกของร้าน พร้อมตั้งราคาและสูตรตัดสต็อก</p>
                  <button type="button" className="btn btn-primary" onClick={() => setEditing({ item: null })}>
                    <Icon name="plus" />
                    เพิ่มเมนูแรก
                  </button>
                </>
              ) : (
                <>
                  <h2>
                    ยังไม่มีเมนูในหมวด “{activeFilter === 'uncat' ? 'ยังไม่จัดหมวด' : (catMap.get(activeFilter)?.name ?? '')}”
                  </h2>
                  <p className="muted">กดเพิ่มเมนูใหม่ หรือเปลี่ยนไปดูหมวดอื่น</p>
                  <button type="button" className="btn btn-primary" onClick={() => setEditing({ item: null })}>
                    <Icon name="plus" />
                    เพิ่มเมนูใหม่
                  </button>
                </>
              )}
            </div>
          ) : (
            <div className="menu-grid">
              {filteredItems.map((m) => {
                const range = calcPriceRangeSatang(m, data.variants)
                const baseSatang = toSatang(m.base_price)
                const itemRecipes = data.recipes.filter((r) => r.menu_item_id === m.id)
                const hasRecipe = m.kind === 'retail' || itemRecipes.length > 0
                const cost = calcMenuCostSatang(m, data.recipes, stockById, null)
                const margin = calcMargin(baseSatang, cost)
                const catName = m.category_id ? (catMap.get(m.category_id)?.name ?? 'ยังไม่จัดหมวด') : 'ยังไม่จัดหมวด'

                return (
                  <article key={m.id} className={m.active ? 'item-card' : 'item-card paused'}>
                    <div className="item-top">
                      <div>
                        <div className="item-name">{m.name}</div>
                        <div className="badges">
                          <span className="badge">{catName}</span>
                          <span className="badge badge-brand">{m.kind === 'made' ? 'ทำเอง' : 'ขายปลีก'}</span>
                          <span className={m.active ? 'badge badge-ok' : 'badge badge-warn'}>
                            {m.active ? 'เปิดขาย' : 'หยุดขายชั่วคราว'}
                          </span>
                        </div>
                      </div>
                      <div className="item-price num">{formatPriceRange(range.min, range.max)}</div>
                    </div>

                    <div className="cost-mini num">
                      {hasRecipe ? (
                        <>
                          <span>ต้นทุน {bahtFull(cost)}</span>
                          <strong className={TIER_CLASS[margin.tier]}>
                            กำไร {bahtFull(margin.profitSatang)} ({margin.pct}%)
                          </strong>
                        </>
                      ) : (
                        <span className="ink-warn" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 700 }}>
                          <Icon name="alert" size={20} />
                          ยังไม่ตั้งสูตรตัดสต็อก
                        </span>
                      )}
                    </div>

                    <div className="card-actions">
                      <button type="button" className="btn btn-soft" onClick={() => void handleToggleActive(m)}>
                        <Icon name={m.active ? 'pause' : 'play'} />
                        {m.active ? 'หยุดขาย' : 'เปิดขาย'}
                      </button>
                      <button type="button" className="btn" onClick={() => setEditing({ item: m })}>
                        <Icon name="edit" />
                        แก้ไข
                      </button>
                    </div>
                  </article>
                )
              })}
            </div>
          )}
        </>
      )}

      {/* TAB 2: CATEGORIES */}
      {tab === 'categories' && (
        <>
          <div className="toolbar">
            <h2>หมวดหมู่ทั้งหมด ({data.categories.length})</h2>
            <button type="button" className="btn btn-primary" onClick={() => openCatModal(null)}>
              <Icon name="plus" />
              เพิ่มหมวดหมู่
            </button>
          </div>

          {data.categories.length === 0 ? (
            <div className="panel empty">
              <h2>ยังไม่มีหมวดหมู่</h2>
              <p className="muted">เพิ่มหมวดหมู่ เช่น กาแฟ อาหารจานเดียว เพื่อจัดกลุ่มเมนูให้หาง่าย</p>
              <button type="button" className="btn btn-primary" onClick={() => openCatModal(null)}>
                <Icon name="plus" />
                เพิ่มหมวดหมู่แรก
              </button>
            </div>
          ) : (
            <div className="list-stack">
              {data.categories.map((c, idx) => {
                const affected = data.menuItems.filter((m) => m.category_id === c.id)
                return (
                  <div key={c.id} className="row-card">
                    <span className="order-num num">{idx + 1}</span>
                    <div className="row-grow">
                      <div className="row-title">{c.name}</div>
                      <div className="muted">{affected.length} เมนู</div>
                    </div>
                    <div className="row-btns">
                      <button
                        type="button"
                        className="btn btn-soft"
                        disabled={idx === 0}
                        onClick={() => void moveCategory(idx, -1)}
                      >
                        <Icon name="up" />
                        ขึ้น
                      </button>
                      <button
                        type="button"
                        className="btn btn-soft"
                        disabled={idx === data.categories.length - 1}
                        onClick={() => void moveCategory(idx, 1)}
                      >
                        <Icon name="down" />
                        ลง
                      </button>
                      <button type="button" className="btn" onClick={() => openCatModal(c)}>
                        <Icon name="edit" />
                        แก้ชื่อ
                      </button>
                      <button
                        type="button"
                        className="btn btn-danger-outline"
                        onClick={() => setDelCat({ cat: c, affected })}
                      >
                        <Icon name="trash" />
                        ลบ
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </>
      )}

      {/* TAB 3: MODIFIERS */}
      {tab === 'modifiers' && <ModifiersTab storeId={user.store_id} data={data} onSaved={showSavedToast} />}

      {/* TAB 4: RECIPES & COST OVERVIEW */}
      {tab === 'recipes' && (
        <>
          <div className="toolbar">
            <div>
              <h2>สรุปสูตร ต้นทุน และกำไรต่อเมนู</h2>
              <p className="muted" style={{ margin: '4px 0 0' }}>
                คำนวณจากต้นทุนเฉลี่ยล่าสุดของวัตถุดิบในสต็อก
              </p>
            </div>
          </div>

          {data.menuItems.length === 0 ? (
            <div className="panel empty">
              <h2>ยังไม่มีรายการเมนู</h2>
              <p className="muted">เริ่มเพิ่มเมนูแรกของร้าน พร้อมตั้งราคาและสูตรตัดสต็อก</p>
              <button type="button" className="btn btn-primary" onClick={() => setEditing({ item: null })}>
                <Icon name="plus" />
                เพิ่มเมนูแรก
              </button>
            </div>
          ) : (
            <div className="list-stack">
              {data.menuItems.map((m) => {
                const baseSatang = toSatang(m.base_price)
                const itemRecipes = data.recipes.filter((r) => r.menu_item_id === m.id)
                const cost = calcMenuCostSatang(m, data.recipes, stockById, null)
                const margin = calcMargin(baseSatang, cost)
                const noRecipe = m.kind === 'made' && itemRecipes.length === 0
                const catName = m.category_id ? (catMap.get(m.category_id)?.name ?? 'ยังไม่จัดหมวด') : 'ยังไม่จัดหมวด'

                return (
                  <div key={m.id} className="row-card">
                    <div className="row-grow">
                      <div className="row-title">{m.name}</div>
                      <div className="badges">
                        <span className="badge">{catName}</span>
                        <span className="badge badge-brand">
                          {m.kind === 'made' ? `ทำเอง · ${itemRecipes.length} วัตถุดิบ` : 'ขายปลีก (ตัดเป็นชิ้น)'}
                        </span>
                        {!m.active && <span className="badge badge-warn">หยุดขายชั่วคราว</span>}
                        {noRecipe && (
                          <span className="badge badge-warn">
                            <Icon name="alert" />
                            ยังไม่ตั้งสูตร
                          </span>
                        )}
                        {!noRecipe && margin.tier === 'bad' && <span className="badge badge-bad">กำไรน้อย</span>}
                      </div>
                    </div>

                    <div className="recipe-metrics num">
                      <div className="recipe-metric">
                        <span className="muted">ราคาขาย</span>
                        <strong>{bahtFull(baseSatang)}</strong>
                      </div>
                      <div className="recipe-metric">
                        <span className="muted">ต้นทุน</span>
                        <strong>{bahtFull(cost)}</strong>
                      </div>
                      <div className="recipe-metric">
                        <span className="muted">กำไรขั้นต้น</span>
                        <strong className={TIER_CLASS[margin.tier]}>
                          {bahtFull(margin.profitSatang)} ({margin.pct}%)
                        </strong>
                      </div>
                    </div>

                    <button
                      type="button"
                      className="btn recipe-btn-full"
                      onClick={() => setEditing({ item: m, scrollToRecipe: true })}
                    >
                      <Icon name="edit" />
                      แก้สูตร
                    </button>
                  </div>
                )
              })}
            </div>
          )}
        </>
      )}

      {/* Category Add / Rename Modal */}
      {catModal && (
        <div className="overlay" onClick={(e) => e.target === e.currentTarget && !busy && setCatModal(null)}>
          <div
            className="dialog"
            role="dialog"
            aria-modal="true"
            aria-label={catModal.existing ? 'แก้ชื่อหมวดหมู่' : 'เพิ่มหมวดหมู่ใหม่'}
          >
            <h2>{catModal.existing ? 'แก้ชื่อหมวดหมู่' : 'เพิ่มหมวดหมู่ใหม่'}</h2>
            <div className="dialog-stack">
              <label className="field" htmlFor="catNameInput">
                ชื่อหมวดหมู่
                <span className="input">
                  <input
                    id="catNameInput"
                    type="text"
                    placeholder="เช่น กาแฟ, อาหารจานเดียว"
                    autoFocus
                    value={catModal.name}
                    onChange={(e) => setCatModal({ ...catModal, name: e.target.value })}
                    onKeyDown={(e) => e.key === 'Enter' && void submitCategory()}
                  />
                </span>
              </label>
              {catErr && (
                <p className="error" role="alert">
                  <Icon name="alert" />
                  {catErr}
                </p>
              )}
            </div>
            <div className="dialog-foot">
              <button type="button" className="btn" disabled={busy} onClick={() => setCatModal(null)}>
                ยกเลิก
              </button>
              <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void submitCategory()}>
                <Icon name="check" />
                บันทึก
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Category Delete Confirmation */}
      {delCat && (
        <ConfirmDialog
          title={`ยืนยันการลบหมวดหมู่ "${delCat.cat.name}"?`}
          body={
            delCat.affected.length > 0
              ? `หมวดนี้มีเมนูอยู่ ${delCat.affected.length} รายการ เมนูเหล่านี้จะไม่ถูกลบ แต่จะย้ายไปอยู่ที่ "ยังไม่จัดหมวด"`
              : 'หมวดหมู่นี้จะถูกลบออกจากรายการ'
          }
          busy={busy}
          onCancel={() => setDelCat(null)}
          onConfirm={() => void confirmDeleteCategory()}
        />
      )}

      {toast && (
        <div className="toast" role="status">
          <span className="toast-text">
            <Icon name="check" />
            {toast}
          </span>
        </div>
      )}
    </section>
  )
}
