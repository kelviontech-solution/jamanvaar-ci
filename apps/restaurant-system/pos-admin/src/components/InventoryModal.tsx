import React, { useState, useEffect } from 'react';
import { InventoryItem } from '@jamanvaar/types';
import { Modal, Button, FormInput, FormSelect } from '@jamanvaar/ui';
import { InventoryRepository, InventoryControl, RecipeRepository } from '@jamanvaar/database';
import { getCurrentAdminName } from '../currentAdminIdentity';

const MAX_STOCK_QUANTITY = 1_000_000;

const BUILTIN_UNITS: Array<{ name: string; label: string }> = [
  { name: 'kg', label: 'kg (Kilograms)' },
  { name: 'g', label: 'g (Grams)' },
  { name: 'l', label: 'l (Litres)' },
  { name: 'ml', label: 'ml (Millilitres)' },
  { name: 'pcs', label: 'pcs (Pieces / Units)' }
];

/**
 * B2-044: the form auto-filled `RAW-` + a random 3-digit number (900 possible values —
 * collisions start at ~35 items, confirmed live: two items both got `RAW-525`). Widened to 4
 * digits (9,000 values) and, more importantly, actually checks it's unique against every
 * existing item's SKU before accepting it, regenerating on a collision instead of trusting the
 * odds.
 */
function generateUniqueSku(): string {
  const existing = new Set(InventoryRepository.getAllItems().map((i) => i.sku));
  let candidate: string;
  let attempts = 0;
  do {
    candidate = `RAW-${Math.floor(1000 + Math.random() * 9000)}`;
    attempts++;
  } while (existing.has(candidate) && attempts < 50);
  return candidate;
}

interface InventoryModalProps {
  isOpen: boolean;
  onClose: () => void;
  itemToEdit: InventoryItem | null;
  onSaved: () => void;
}

export const InventoryModal: React.FC<InventoryModalProps> = ({
  isOpen,
  onClose,
  itemToEdit,
  onSaved
}) => {
  const [name, setName] = useState('');
  const [sku, setSku] = useState('');
  const [category, setCategory] = useState('');
  const [unit, setUnit] = useState('kg');
  const [warehouseId, setWarehouseId] = useState('');
  const [currentStock, setCurrentStock] = useState('10');
  const [minStockLevel, setMinStockLevel] = useState('3');
  const [reorderLevel, setReorderLevel] = useState('5');
  const [costPerUnit, setCostPerUnit] = useState('100');
  const [supplierName, setSupplierName] = useState('');
  // I-03: the supplier's pack unit (tray, bag, tin) and how many stock units one holds.
  const [purchaseUnit, setPurchaseUnit] = useState('');
  const [parLevel, setParLevel] = useState('');
  const [purchaseUnitFactor, setPurchaseUnitFactor] = useState('');
  const [formError, setFormError] = useState('');

  const [settings, setSettings] = useState(() => InventoryRepository.getSettings());
  const refreshSettings = () => setSettings(InventoryRepository.getSettings());
  const [showAddCategory, setShowAddCategory] = useState(false);
  const [newCategory, setNewCategory] = useState('');
  const [showAddUnit, setShowAddUnit] = useState(false);
  const [newUnitName, setNewUnitName] = useState('');
  const [newUnitLinked, setNewUnitLinked] = useState(false);
  const [newUnitBase, setNewUnitBase] = useState('pcs');
  const [newUnitFactor, setNewUnitFactor] = useState('');

  useEffect(() => {
    if (itemToEdit) {
      setName(itemToEdit.name);
      setSku(itemToEdit.sku);
      setCategory(itemToEdit.category);
      setUnit(itemToEdit.unit);
      setWarehouseId(itemToEdit.warehouseId || '');
      setCurrentStock(itemToEdit.currentStock.toString());
      setMinStockLevel(itemToEdit.minStockLevel.toString());
      setReorderLevel(itemToEdit.reorderLevel.toString());
      setCostPerUnit(itemToEdit.costPerUnit.toString());
      setSupplierName(itemToEdit.supplierName || '');
      setPurchaseUnit(itemToEdit.purchaseUnit || '');
      setParLevel(itemToEdit.parLevel ? String(itemToEdit.parLevel) : '');
      setPurchaseUnitFactor(itemToEdit.purchaseUnitFactor ? String(itemToEdit.purchaseUnitFactor) : '');
    } else {
      setName('');
      setSku(generateUniqueSku());
      setCategory(InventoryRepository.getSettings().categories[0] || 'General');
      setUnit('kg');
      setWarehouseId('');
      setCurrentStock('10');
      setMinStockLevel('3');
      setReorderLevel('5');
      setCostPerUnit('100');
      setSupplierName('');
      setPurchaseUnit('');
      setPurchaseUnitFactor('');
      setParLevel('');
    }
    setShowAddCategory(false);
    setShowAddUnit(false);
    refreshSettings();
  }, [itemToEdit, isOpen]);

  // An item's existing category/unit always renders, even if it predates the owner's configured
  // lists (an old hardcoded value, or one edited out) -- never silently falls back to blank.
  const categoryOptions = settings.categories.includes(category) || !category ? settings.categories : [category, ...settings.categories];
  const unitOptions = [
    ...BUILTIN_UNITS,
    ...settings.units.map((u) => ({ name: u.name, label: u.baseUnit ? `${u.name} (= ${u.factor} × ${u.baseUnit})` : u.name }))
  ];
  const resolvedUnitOptions = unitOptions.some((u) => u.name === unit) ? unitOptions : [{ name: unit, label: unit }, ...unitOptions];
  const warehouses = InventoryRepository.getWarehouses();
  const usedInRecipes = itemToEdit
    ? RecipeRepository.getAllRecipes()
        .filter((r) => r.isActive)
        .flatMap((r) => r.ingredients.filter((ing) => ing.inventoryItemId === itemToEdit.id).map((ing) => ({ menuItemId: r.menuItemId, menuItemName: r.menuItemName, quantityPerPortion: ing.quantityPerPortion, unit: ing.unit })))
    : [];

  const handleAddCategory = () => {
    if (!newCategory.trim()) return;
    try {
      InventoryRepository.addCategory(newCategory.trim());
      refreshSettings();
      setCategory(newCategory.trim());
      setNewCategory('');
      setShowAddCategory(false);
    } catch (err) {
      setFormError((err as Error).message);
    }
  };

  const handleAddUnit = () => {
    try {
      InventoryRepository.addUnit({ name: newUnitName.trim(), baseUnit: newUnitLinked ? newUnitBase : undefined, factor: newUnitLinked ? Number(newUnitFactor) : undefined });
      refreshSettings();
      setUnit(newUnitName.trim());
      setNewUnitName('');
      setNewUnitFactor('');
      setNewUnitLinked(false);
      setShowAddUnit(false);
    } catch (err) {
      setFormError((err as Error).message);
    }
  };

  // B2-044: none of these seven inputs (name, cost, stock, threshold) had any validation at all
  // — negative stock, negative cost, a 1,000,000,000,000-unit quantity and a duplicate item name
  // were all accepted, none refused, no message on any. Every rule below is a real, live-confirmed
  // gap, not a guess: the repository itself (InventoryRepository.createItem/updateItem) enforces
  // the same numeric limits as a second, independent layer — this pre-check exists purely so the
  // cashier sees exactly *which* field is wrong, immediately, instead of a generic failure.
  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');
    if (!name || !costPerUnit) {
      setFormError('Item name and cost per unit are required.');
      return;
    }

    const stockNum = parseFloat(currentStock);
    const minNum = parseFloat(minStockLevel);
    const reorderNum = parseFloat(reorderLevel);
    const costNum = parseFloat(costPerUnit);

    if (!Number.isFinite(stockNum) || stockNum < 0) {
      setFormError('Current stock cannot be negative.');
      return;
    }
    if (stockNum > MAX_STOCK_QUANTITY) {
      setFormError(`Current stock is unrealistically large — enter a value under ${MAX_STOCK_QUANTITY.toLocaleString('en-IN')}.`);
      return;
    }
    if (!Number.isFinite(minNum) || minNum < 0) {
      setFormError('Min threshold cannot be negative.');
      return;
    }
    if (!Number.isFinite(reorderNum) || reorderNum < 0) {
      setFormError('Reorder level cannot be negative.');
      return;
    }
    if (!Number.isFinite(costNum) || costNum < 0) {
      setFormError('Cost per unit cannot be negative.');
      return;
    }

    // A duplicate item name is almost never intentional — it just splits one ingredient's real
    // stock across two untracked records (confirmed live: two separate "QA Paneer" items).
    const nameCollision = InventoryRepository.getAllItems().find(
      (i) => i.name.trim().toLowerCase() === name.trim().toLowerCase() && i.id !== itemToEdit?.id
    );
    if (nameCollision) {
      setFormError(`"${name}" already exists in inventory (${nameCollision.currentStock} ${nameCollision.unit} in stock) — edit that item instead of creating a duplicate.`);
      return;
    }

    const payload = {
      name,
      sku,
      category,
      unit,
      warehouseId: warehouseId || undefined,
      currentStock: stockNum,
      minStockLevel: minNum,
      reorderLevel: reorderNum,
      costPerUnit: costNum,
      supplierName,
      parLevel: Number(parLevel) > 0 ? Number(parLevel) : undefined,
      purchaseUnit: purchaseUnit.trim() && Number(purchaseUnitFactor) > 0 ? purchaseUnit.trim() : undefined,
      purchaseUnitFactor: purchaseUnit.trim() && Number(purchaseUnitFactor) > 0 ? Number(purchaseUnitFactor) : undefined
    };

    const saved = itemToEdit
      ? InventoryRepository.updateItem(itemToEdit.id, payload, getCurrentAdminName())
      : InventoryRepository.createItem(payload, getCurrentAdminName());

    if (!saved) {
      setFormError('Could not save this item — check the SKU is not already in use on another item.');
      return;
    }

    onSaved();
    onClose();
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={itemToEdit ? `Edit Stock Item: ${itemToEdit.name}` : 'Add New Inventory Raw Ingredient'}
      maxWidth="2xl"
    >
      <form onSubmit={handleSubmit} className="space-y-4 py-1">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">Item Name *</label>
            <FormInput
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Fresh Malai Paneer"

            />
          </div>
          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">Raw SKU Code</label>
            <FormInput
              type="text"
              value={sku}
              onChange={(e) => setSku(e.target.value)}
              placeholder="e.g. RAW-PAN-01"
              mono
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">Category</label>
            {showAddCategory ? (
              <div className="flex items-center gap-1.5">
                <FormInput autoFocus type="text" value={newCategory} onChange={(e) => setNewCategory(e.target.value)} placeholder="New category name" />
                <button type="button" onClick={handleAddCategory} className="px-2.5 py-2 bg-jaman-navy text-white font-bold text-xs rounded-xl shrink-0">Add</button>
                <button type="button" onClick={() => setShowAddCategory(false)} className="px-2.5 py-2 text-slate-500 font-bold text-xs shrink-0">Cancel</button>
              </div>
            ) : (
              <FormSelect
                value={category}
                onChange={(e) => (e.target.value === '__add__' ? setShowAddCategory(true) : setCategory(e.target.value))}
              >
                {categoryOptions.map((c) => <option key={c} value={c}>{c}</option>)}
                <option value="__add__">+ Add new category…</option>
              </FormSelect>
            )}
          </div>
          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">Stock Unit of Measurement</label>
            {showAddUnit ? (
              <div className="space-y-1.5 p-2.5 bg-jaman-cream border border-jaman-border rounded-xl">
                <FormInput autoFocus type="text" value={newUnitName} onChange={(e) => setNewUnitName(e.target.value)} placeholder="e.g. Dozen, Tray, Packet" />
                <label className="flex items-center gap-1.5 text-[11px] font-bold text-slate-600">
                  <input type="checkbox" checked={newUnitLinked} onChange={(e) => setNewUnitLinked(e.target.checked)} />
                  <span>Equals a fixed amount of an existing unit (so a recipe can convert it)</span>
                </label>
                {newUnitLinked && (
                  <div className="flex items-center gap-1.5">
                    <span className="text-[11px] font-bold text-slate-600">1 {newUnitName || 'unit'} =</span>
                    <input type="number" min="0.0001" step="any" value={newUnitFactor} onChange={(e) => setNewUnitFactor(e.target.value)} className="w-20 bg-white border border-jaman-border rounded-lg px-2 py-1 text-xs font-mono" />
                    <select value={newUnitBase} onChange={(e) => setNewUnitBase(e.target.value)} className="bg-white border border-jaman-border rounded-lg px-2 py-1 text-xs">
                      {BUILTIN_UNITS.map((u) => <option key={u.name} value={u.name}>{u.name}</option>)}
                    </select>
                  </div>
                )}
                <div className="flex items-center gap-1.5">
                  <button type="button" onClick={handleAddUnit} className="px-2.5 py-1.5 bg-jaman-navy text-white font-bold text-xs rounded-lg">Add Unit</button>
                  <button type="button" onClick={() => setShowAddUnit(false)} className="px-2.5 py-1.5 text-slate-500 font-bold text-xs">Cancel</button>
                </div>
              </div>
            ) : (
              <FormSelect
                value={unit}
                onChange={(e) => (e.target.value === '__add__' ? setShowAddUnit(true) : setUnit(e.target.value))}
              >
                {resolvedUnitOptions.map((u) => <option key={u.name} value={u.name}>{u.label}</option>)}
                <option value="__add__">+ Add custom unit…</option>
              </FormSelect>
            )}
          </div>
        </div>

        {warehouses.length > 0 && (
          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">Stock Location (optional)</label>
            <FormSelect value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
              <option value="">No specific location</option>
              {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
            </FormSelect>
          </div>
        )}

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">Current Stock ({unit})</label>
            <FormInput
              type="number"
              step="0.1"
              min="0"
              max={MAX_STOCK_QUANTITY}
              required
              value={currentStock}
              onChange={(e) => setCurrentStock(e.target.value)}
              mono
            />
          </div>
          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">Min Threshold ({unit})</label>
            <FormInput
              type="number"
              step="0.1"
              min="0"
              required
              value={minStockLevel}
              onChange={(e) => setMinStockLevel(e.target.value)}
              mono
            />
          </div>
          <div>
            {/* B2-044: this level existed on every item (`reorderLevel`) but had no input anywhere
                in this form — it was hardcoded to a fixed '5' regardless of the item's real unit,
                so "5" meant 5kg of rice and 5 saffron threads alike, and Purchasing's "Reorder &
                expiry" tab (which reads this field) was silently wrong for almost every item. */}
            <label className="block text-xs font-bold text-slate-600 mb-1">Reorder Level ({unit})</label>
            <FormInput
              type="number"
              step="0.1"
              min="0"
              required
              value={reorderLevel}
              onChange={(e) => setReorderLevel(e.target.value)}
              mono
            />
          </div>
          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">Cost / Unit (₹)</label>
            <FormInput
              type="number"
              step="0.1"
              min="0"
              required
              value={costPerUnit}
              onChange={(e) => setCostPerUnit(e.target.value)}
              mono
            />
          </div>
        </div>

        <div>
          <label className="block text-xs font-bold text-slate-600 mb-1">Supplier Name / Vendor (Optional)</label>
          <FormInput
            type="text"
            list="inventory-supplier-list"
            value={supplierName}
            onChange={(e) => setSupplierName(e.target.value)}
            placeholder="e.g. Amul Dairy Direct / Metro Wholesale"

          />
          <datalist id="inventory-supplier-list">
            {InventoryControl.getSuppliers().map((s) => <option key={s.id} value={s.name} />)}
          </datalist>
        </div>

        <div>
          <label className="block text-xs font-bold text-slate-600 mb-1">Supplier pack (optional)</label>
          <div className="flex items-center gap-2 text-xs">
            <span>1</span>
            <FormInput type="text" aria-label="Pack unit name" value={purchaseUnit} onChange={(e) => setPurchaseUnit(e.target.value)} placeholder="tray / bag / tin" />
            <span>=</span>
            <FormInput type="number" aria-label="Stock units per pack" value={purchaseUnitFactor} onChange={(e) => setPurchaseUnitFactor(e.target.value)} placeholder="30" />
            <span className="whitespace-nowrap">{unit}</span>
          </div>
          <p className="text-[11px] text-slate-500 mt-1">Lets you receive deliveries in the supplier's own unit; stock is still kept in {unit}.</p>
          <label className="flex items-center gap-2 text-xs mt-2"><span className="font-bold text-slate-600">Buy back up to (par level)</span>
            <FormInput type="number" aria-label="Par level" value={parLevel} onChange={(e) => setParLevel(e.target.value)} placeholder="optional" /><span>{unit}</span></label>
        </div>

        {itemToEdit && usedInRecipes.length > 0 && (
          <div className="p-3 bg-jaman-cream border border-jaman-border rounded-xl">
            <p className="text-xs font-bold text-jaman-navy">
              Used in {usedInRecipes.length} recipe{usedInRecipes.length === 1 ? '' : 's'} — changing this item's cost or unit affects {usedInRecipes.length === 1 ? 'its' : 'their'} margin:
            </p>
            <ul className="mt-1 flex flex-wrap gap-1.5">
              {usedInRecipes.map((r) => (
                <li key={r.menuItemId} className="px-2 py-0.5 bg-white border border-jaman-border rounded-lg text-[11px] font-bold text-slate-700">
                  {r.menuItemName} ({r.quantityPerPortion}{r.unit})
                </li>
              ))}
            </ul>
          </div>
        )}

        {formError && (
          <p className="text-xs font-bold text-rose-600 bg-rose-50 border border-rose-200 rounded-xl px-3 py-2">
            {formError}
          </p>
        )}

        <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
          <Button variant="outline" size="sm" type="button" onClick={onClose}>
            Cancel
          </Button>
          <button
            type="submit"
            className="min-h-11 px-4 py-2 bg-brand hover:bg-brand-hover active:bg-brand-press text-white font-bold text-sm rounded-xl shadow-xs transition-all active:scale-95"
          >
            {itemToEdit ? 'Save Changes' : 'Create Inventory Item'}
          </button>
        </div>
      </form>
    </Modal>
  );
};
