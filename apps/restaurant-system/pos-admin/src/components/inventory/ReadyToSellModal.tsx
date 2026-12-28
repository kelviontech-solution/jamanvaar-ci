import React, { useState } from 'react';
import { Modal } from '@jamanvaar/ui';
import { db, InventoryRepository } from '@jamanvaar/database';
import { getCurrentAdminName } from '../../currentAdminIdentity';

const field = 'w-full bg-jaman-ivory border border-jaman-border rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-jaman-navy';
const NEW_CATEGORY = '__new__';

/**
 * Items bought ready-made and sold as they are (ice-cream cups, cold drinks, water bottles, packaged snacks). One form
 * puts the item on the menu and in stock together; each sale takes one off stock. No recipe to build.
 */
export const ReadyToSellModal: React.FC<{ isOpen: boolean; onClose: () => void; showToast: (msg: string) => void }> = ({ isOpen, onClose, showToast }) => {
  const categories = db.categories.filter((c) => c.isActive !== false);
  const [name, setName] = useState('');
  const [price, setPrice] = useState('');
  const [categoryId, setCategoryId] = useState(categories[0]?.id ?? NEW_CATEGORY);
  const [newCategory, setNewCategory] = useState('');
  const [unit, setUnit] = useState('pcs');
  const [stock, setStock] = useState('');
  const [cost, setCost] = useState('');
  const [reorder, setReorder] = useState('');
  const [supplier, setSupplier] = useState('');
  const [error, setError] = useState('');

  const reset = () => { setName(''); setPrice(''); setStock(''); setCost(''); setReorder(''); setSupplier(''); setNewCategory(''); setError(''); };
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    const result = InventoryRepository.createReadyToSellItem(
      {
        name,
        price: Number(price),
        ...(categoryId === NEW_CATEGORY ? { newCategoryName: newCategory } : { categoryId }),
        unit,
        openingStock: Number(stock || 0),
        costPerUnit: Number(cost || 0),
        reorderLevel: Number(reorder || 0),
        supplierName: supplier
      },
      getCurrentAdminName()
    );
    if (!result.ok) { setError(result.message); return; }
    showToast(`${result.item.name} added: on the menu at ₹${result.menuItem.price}, ${result.item.currentStock} ${result.item.unit} in stock`);
    reset();
    onClose();
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Add a ready-to-sell item">
      <form onSubmit={save} className="space-y-3" data-testid="ready-to-sell-form">
        <p className="text-xs text-slate-600">
          For things you buy ready and sell as they are, like ice-cream cups, cold drinks, water bottles or packaged snacks. It goes on
          your menu and into stock together, and each one sold takes one off stock. It shows as sold out when stock reaches 0.
        </p>
        <div>
          <label htmlFor="rts-name" className="block text-xs font-bold text-slate-600 mb-1">Item name *</label>
          <input id="rts-name" required value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Chocolate Cone, Coke 300 ml" className={field} />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor="rts-price" className="block text-xs font-bold text-slate-600 mb-1">Selling price (₹) *</label>
            <input id="rts-price" type="number" min={0} step="0.01" required value={price} onChange={(e) => setPrice(e.target.value)} className={field} />
          </div>
          <div>
            <label htmlFor="rts-cost" className="block text-xs font-bold text-slate-600 mb-1">Cost to you, per {unit === 'pcs' ? 'piece' : unit} (₹)</label>
            <input id="rts-cost" type="number" min={0} step="0.01" value={cost} onChange={(e) => setCost(e.target.value)} placeholder="0" className={field} />
          </div>
        </div>
        <div>
          <label htmlFor="rts-category" className="block text-xs font-bold text-slate-600 mb-1">Menu category *</label>
          <select id="rts-category" value={categoryId} onChange={(e) => setCategoryId(e.target.value)} className={field}>
            {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            <option value={NEW_CATEGORY}>+ New category…</option>
          </select>
          {categoryId === NEW_CATEGORY && (
            <input aria-label="New category name" required value={newCategory} onChange={(e) => setNewCategory(e.target.value)} placeholder="e.g. Ice Creams, Cold Drinks" className={`${field} mt-2`} />
          )}
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label htmlFor="rts-stock" className="block text-xs font-bold text-slate-600 mb-1">In stock now</label>
            <input id="rts-stock" type="number" min={0} step="1" value={stock} onChange={(e) => setStock(e.target.value)} placeholder="0" className={field} />
          </div>
          <div>
            <label htmlFor="rts-unit" className="block text-xs font-bold text-slate-600 mb-1">Counted in</label>
            <select id="rts-unit" value={unit} onChange={(e) => setUnit(e.target.value)} className={field}>
              <option value="pcs">pieces</option>
              <option value="bottles">bottles</option>
              <option value="cups">cups</option>
              <option value="cans">cans</option>
              <option value="packs">packs</option>
            </select>
          </div>
          <div>
            <label htmlFor="rts-reorder" className="block text-xs font-bold text-slate-600 mb-1">Reorder when below</label>
            <input id="rts-reorder" type="number" min={0} step="1" value={reorder} onChange={(e) => setReorder(e.target.value)} placeholder="0" className={field} />
          </div>
        </div>
        <div>
          <label htmlFor="rts-supplier" className="block text-xs font-bold text-slate-600 mb-1">Supplier (optional)</label>
          <input id="rts-supplier" value={supplier} onChange={(e) => setSupplier(e.target.value)} placeholder="e.g. Havmor distributor" className={field} />
        </div>
        {error && <p role="alert" className="text-xs font-bold text-rose-700 bg-rose-50 border border-rose-200 rounded-xl px-3 py-2">{error}</p>}
        <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
          <button type="button" onClick={onClose} className="px-4 py-2 rounded-xl border border-jaman-border text-sm font-bold text-slate-700">Cancel</button>
          <button type="submit" className="px-4 py-2 rounded-xl bg-brand text-white text-sm font-bold">Add to menu and stock</button>
        </div>
      </form>
    </Modal>
  );
};
