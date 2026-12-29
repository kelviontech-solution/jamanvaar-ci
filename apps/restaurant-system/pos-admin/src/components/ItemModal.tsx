import React, { useState, useEffect, useRef } from 'react';
import { KitchenStationRepository, RecipeRepository } from '@jamanvaar/database';
import { MenuItem, Category, DietaryType, SpiceLevel, RecipeIngredient } from '@jamanvaar/types';
import { CachedImg, Modal, Button, VirtualKeyboard, type VirtualKeyboardLanguage, FormInput, FormSelect, useConfirm } from '@jamanvaar/ui';
import { MenuRepository, FOOD_IMAGE_LIBRARY, AuditRepository, db, KioskDisplaySettingsRepository, safeMenuImage } from '@jamanvaar/database';
import { Image as ImageIcon, Sliders, Plus, Trash2, AlertTriangle } from 'lucide-react';
import { GroupEditor } from './menu/MenuOptionsModule';
import { GST_RATES, groupRate, readGstSettings, taxGroupIdForRate } from './gst/gstSettings';
import { quantitySanityIssue } from './RecipeModal';
import { getCurrentAdminName } from '../currentAdminIdentity';
import { API_BASE } from '../cloud/cloudClient';
import { useEditConflictGuard } from '../hooks/useEditConflictGuard';

/** Mirrors kiosk-admin's KIOSK_LANGUAGE_LABELS (apps/kiosk-system/kiosk-admin/src/App.tsx:234-242). */
const KIOSK_LANGUAGE_LABELS: Record<string, string> = {
  en: 'English',
  hi: 'हिन्दी (Hindi)',
  gu: 'ગુજરાતી (Gujarati)',
  mr: 'मराठी (Marathi)',
  ta: 'தமிழ் (Tamil)',
  te: 'తెలుగు (Telugu)',
  kn: 'ಕನ್ನಡ (Kannada)'
};

interface ItemModalProps {
  isOpen: boolean;
  onClose: () => void;
  itemToEdit: MenuItem | null;
  categories: Category[];
  onSaved: () => void;
}

export const ItemModal: React.FC<ItemModalProps> = ({
  isOpen,
  onClose,
  itemToEdit,
  categories,
  onSaved
}) => {
  const [name, setName] = useState('');
  const [sku, setSku] = useState('');
  const [subcategory, setSubcategory] = useState('');
  const [tags, setTags] = useState('');
  const [price, setPrice] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [kitchenStation, setKitchenStation] = useState('Main Kitchen');
  const [dietaryType, setDietaryType] = useState<DietaryType>('VEG');
  const [spiceLevel, setSpiceLevel] = useState<SpiceLevel>('NONE');
  const [description, setDescription] = useState('');
  const [allergens, setAllergens] = useState('');
  const [imageUrl, setImageUrl] = useState('');
  const [isAvailable, setIsAvailable] = useState(true);
  const [isPopular, setIsPopular] = useState(false);
  const [isFeatured, setIsFeatured] = useState(false);
  const [isLibraryOpen, setIsLibraryOpen] = useState(false);
  const [modifierGroupIds, setModifierGroupIds] = useState<string[]>([]);
  const [isCreatingGroup, setIsCreatingGroup] = useState(false);
  // db.modifierGroups is read fresh on every render, not reactively -- this just forces one
  // after a save, the same "bump" pattern the Customisations & Tax page itself uses.
  const [groupsTick, setGroupsTick] = useState(0);
  void groupsTick;
  const [taxGroupId, setTaxGroupId] = useState('');
  // '' = the restaurant's GST; 'rate:18' = a rate picked here; otherwise the group already on the dish.
  const gst = readGstSettings();
  const ownGroup = db.taxGroups.find((t) => t.id === taxGroupId && t.isActive);
  const dishRate = taxGroupId.startsWith('rate:') ? taxGroupId.slice(5) : ownGroup && (!gst.configured || groupRate(ownGroup) !== gst.rate) ? String(groupRate(ownGroup)) : '';
  const dishTaxGroupId = () => (dishRate !== '' ? taxGroupIdForRate(Number(dishRate)) : gst.configured ? taxGroupIdForRate(gst.rate) : undefined);
  const [sellOnQr, setSellOnQr] = useState(true);
  const [sortOrder, setSortOrder] = useState('');
  const [minQuantity, setMinQuantity] = useState('1');
  const [maxQuantity, setMaxQuantity] = useState('50');
  const [allowInstructions, setAllowInstructions] = useState(true);
  const [formError, setFormError] = useState('');
  const [translations, setTranslations] = useState<Record<string, { name: string; description: string }>>({});
  // Optional, inline recipe/ingredient-cost builder -- skippable. Previously recipes could only
  // be added from a separate Inventory -> Recipes screen with no link back to the dish editor,
  // so most dishes never got one and margin reports showed "No recipe cost" by default.
  const [recipeIngredients, setRecipeIngredients] = useState<RecipeIngredient[]>([]);
  const [activeKeyboardField, setActiveKeyboardField] = useState<{ lang: VirtualKeyboardLanguage; field: 'name' | 'description' } | null>(null);

  // #2: two admins (e.g. owner on a laptop, manager on the restaurant tablet) could edit the
  // same dish at once with no warning -- whichever save landed last silently won, discarding
  // the other's price/availability change. Checked right before save, below.
  const { confirm, confirmDialog } = useConfirm();
  const conflictGuard = useEditConflictGuard<MenuItem>();
  const initializedForm = useRef<string | null>(null);
  // Shared by the open-time populate effect and the "discard mine & reload latest" conflict
  // path below, so reloading after a conflict shows the actual live record, not just whatever
  // stale `itemToEdit` prop the parent passed in when this editor was first opened.
  const applyItemToForm = (item: MenuItem) => {
    conflictGuard.snapshot(item.id, item);
    setRecipeIngredients(RecipeRepository.getRecipeByMenuItemId(item.id)?.ingredients ?? []);
    setName(item.name);
    setSku(item.sku); setSubcategory(item.subcategory || ''); setTags((item.tags || []).join('; '));
    setPrice(item.price.toString());
    setCategoryId(item.categoryId);
    setKitchenStation(item.kitchenStation || 'Main Kitchen');
    setDietaryType(item.dietaryType || 'VEG');
    setSpiceLevel(item.spiceLevel || 'NONE');
    setDescription(item.description || '');
    setAllergens((item.allergens ?? []).join(', '));
    setImageUrl(item.imageUrl || '');
    setIsAvailable(item.isAvailable ?? true);
    setIsPopular(!!item.isPopular);
    setIsFeatured(!!item.isFeatured);
    setModifierGroupIds(item.modifierGroupIds || []);
    setTaxGroupId(item.taxGroupId || '');
    setSellOnQr(item.salesChannels ? item.salesChannels.includes('QR') : item.isQrOrderingEnabled !== false);
    setSortOrder(String(item.sortOrder ?? ''));
    setMinQuantity(String(item.minQuantity ?? 1));
    setMaxQuantity(String(item.maxQuantity ?? 50));
    setAllowInstructions(item.allowInstructions !== false);
    setTranslations(
      Object.fromEntries(
        Object.entries(item.translations ?? {}).map(([code, t]) => [code, { name: t.name, description: t.description ?? '' }])
      )
    );
  };
  useEffect(() => {
    if (!isOpen) { initializedForm.current = null; return; }
    const session = itemToEdit?.id ?? 'new';
    if (initializedForm.current === session) return;
    initializedForm.current = session;
    if (itemToEdit) {
      applyItemToForm(itemToEdit);
    } else {
      setName(''); setSubcategory(''); setTags('');
      setSku(`SKU-${Math.floor(100 + Math.random() * 900)}`);
      setPrice('');
      setCategoryId(categories[0]?.id || '');
      setKitchenStation('Main Kitchen');
      setDietaryType('VEG');
      setSpiceLevel('NONE');
      setDescription('');
      setAllergens('');
      setImageUrl('/assets/menu/common/fallback-dish.svg');
      setIsAvailable(true);
      setIsPopular(false);
      setIsFeatured(false);
      // A new dish starts with NO customisations: the restaurant attaches the ones that belong to it.
      setModifierGroupIds([]);
      setTaxGroupId('');
      setSellOnQr(true);
      setSortOrder('');
      setMinQuantity('1');
      setMaxQuantity('50');
      setAllowInstructions(true);
      setTranslations({});
      setRecipeIngredients([]);
    }
  }, [itemToEdit, categories, isOpen]);

  const handleDeviceImageUpload = (file: File) => {
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 2 * 1024 * 1024) { setFormError('Choose a PNG, JPEG or WebP under 2MB.'); return; }
    const reader = new FileReader();
    reader.onload = (ev) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const maxW = 600;
        const maxH = 600;
        let w = img.width;
        let h = img.height;
        if (w > h) {
          if (w > maxW) {
            h = Math.round((h * maxW) / w);
            w = maxW;
          }
        } else {
          if (h > maxH) {
            w = Math.round((w * maxH) / h);
            h = maxH;
          }
        }
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(img, 0, 0, w, h);
          setImageUrl(canvas.toDataURL('image/jpeg', 0.85));
        }
      };
      img.src = ev.target?.result as string;
    };
    reader.onerror = () => setFormError('Could not read this image.');
    reader.readAsDataURL(file);
  };

  const handleAddIngredient = () => {
    const firstInv = db.inventoryItems[0];
    if (!firstInv) return;
    setRecipeIngredients((prev) => [
      ...prev,
      { inventoryItemId: firstInv.id, inventoryItemName: firstInv.name, quantityPerPortion: 0.1, unit: firstInv.unit }
    ]);
  };
  const handleRemoveIngredient = (idx: number) => setRecipeIngredients((prev) => prev.filter((_, i) => i !== idx));
  const handleIngredientChange = (idx: number, field: 'inventoryItemId' | 'quantityPerPortion', val: string) => {
    setRecipeIngredients((prev) => {
      const updated = [...prev];
      if (field === 'inventoryItemId') {
        const itm = db.inventoryItems.find((i) => i.id === val);
        if (itm) updated[idx] = { ...updated[idx], inventoryItemId: itm.id, inventoryItemName: itm.name, unit: itm.unit };
      } else {
        updated[idx] = { ...updated[idx], quantityPerPortion: parseFloat(val) || 0 };
      }
      return updated;
    });
  };
  const recipeCost = recipeIngredients.reduce((sum, ing) => sum + (db.inventoryItems.find((i) => i.id === ing.inventoryItemId)?.costPerUnit || 0) * ing.quantityPerPortion, 0);
  const recipeQuantityIssues = recipeIngredients.map(quantitySanityIssue);

  // B2-039: none of these had any validation — a blank (whitespace-only) name, a duplicate name,
  // a ₹9,99,99,999 price and raw HTML in the name were all accepted, none refused, no message on
  // any. React escapes the name on screen, so nothing executes there, but the raw string is still
  // stored and synced to receipts/KOTs/printers, which don't get that same escaping for free.
  const MAX_DISH_PRICE = 100000; // no real dish costs more; catches the fat-finger ₹9,99,99,999 case
  const MAX_NAME_LENGTH = 80;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');
    if (!safeMenuImage(imageUrl)) { setFormError('Use an HTTP(S), local asset or raster image URL.'); return; }
    const trimmedName = name.trim();
    if (!trimmedName || !price) {
      setFormError('Dish name and price are required.');
      return;
    }
    if (trimmedName.length > MAX_NAME_LENGTH) {
      setFormError(`Dish name is too long — keep it under ${MAX_NAME_LENGTH} characters.`);
      return;
    }
    if (/[<>]/.test(trimmedName)) {
      setFormError('Dish name cannot contain < or > characters.');
      return;
    }

    if (!categoryId) {
      setFormError('Create a category first, then choose it for this dish.');
      return;
    }
    const minQ = Math.floor(Number(minQuantity) || 1);
    const maxQ = Math.floor(Number(maxQuantity) || 50);
    if (minQ < 1 || maxQ < minQ || maxQ > 50) {
      setFormError('Quantity limits must satisfy 1 ≤ minimum ≤ maximum ≤ 50.');
      return;
    }
    const numPrice = Number(price);
    if (isNaN(numPrice) || numPrice <= 0) {
      setFormError('Price must be a number greater than zero.');
      return;
    }
    if (numPrice > MAX_DISH_PRICE) {
      setFormError(`Price is unrealistically large — enter a value under ₹${MAX_DISH_PRICE.toLocaleString('en-IN')}.`);
      return;
    }

    // Only a NEW name can clash: saving a dish whose name did not change (a price edit, say) must never be blocked by another record
    // that happens to share it.
    const nameChanged = !itemToEdit || MenuRepository.normalizeDishName(itemToEdit.name) !== MenuRepository.normalizeDishName(trimmedName);
    const nameCollision = nameChanged
      ? db.menuItems.find((i) => MenuRepository.normalizeDishName(i.name) === MenuRepository.normalizeDishName(trimmedName) && i.id !== itemToEdit?.id && !i.archivedAt && i.categoryId === categoryId)
      : undefined;
    if (nameCollision) {
      setFormError(`"${trimmedName}" already exists on the menu — edit that dish instead of creating a duplicate.`);
      return;
    }

    // Empty translation fields are never saved -- only a language the admin actually typed a
    // name for (matches kiosk-admin's handleCreateMenuItem, the reference implementation).
    const cleanedTranslations: MenuItem['translations'] = {};
    for (const [code, t] of Object.entries(translations)) {
      if (t.name.trim()) cleanedTranslations[code] = { name: t.name.trim(), description: t.description.trim() || undefined };
    }
    const translationsToSave = Object.keys(cleanedTranslations).length > 0 ? cleanedTranslations : undefined;

    if (recipeIngredients.length > 0) {
      const realIssues = recipeQuantityIssues.filter((i): i is string => !!i);
      const costExceedsPrice = recipeCost > numPrice * 3;
      if (realIssues.length || costExceedsPrice) {
        const lines = [
          ...realIssues,
          ...(costExceedsPrice ? [`Estimated ingredient cost (₹${recipeCost.toFixed(2)}) is more than 3x this dish's price (₹${numPrice}) -- check quantities and ingredient costs.`] : [])
        ];
        if (!(await confirm({
          title: 'Check these ingredient quantities before saving',
          message: lines.join(' '),
          confirmLabel: 'Save anyway',
          tone: 'danger'
        }))) return;
      }
    }

    if (itemToEdit) {
      const { conflicted, live } = conflictGuard.check(itemToEdit.id, () => MenuRepository.getMenuItemById(itemToEdit.id));
      if (conflicted) {
        const changes = !live
          ? ['This dish was archived or removed elsewhere while you were editing.']
          : [
              live.price !== itemToEdit.price ? `Price: ₹${itemToEdit.price} → ₹${live.price}` : '',
              live.isAvailable !== itemToEdit.isAvailable ? `Availability: ${itemToEdit.isAvailable ? 'Available' : 'Unavailable'} → ${live.isAvailable ? 'Available' : 'Unavailable'}` : '',
              live.name !== itemToEdit.name ? `Name: "${itemToEdit.name}" → "${live.name}"` : ''
            ].filter(Boolean);
        const overwrite = live && await confirm({
          title: 'Someone else changed this dish',
          message: `${changes.length ? changes.join(' · ') : 'Another change was saved to this dish'} while you were editing. Saving now will overwrite that with your version.`,
          confirmLabel: 'Keep my changes & overwrite',
          cancelLabel: 'Discard mine & reload latest',
          tone: 'danger'
        });
        if (!overwrite) {
          if (live) applyItemToForm(live);
          else onClose();
          return;
        }
      }
      MenuRepository.updateMenuItem(itemToEdit.id, {
        name: trimmedName,
        sku, subcategory: subcategory.trim() || undefined, tags: tags.split(';').map(t => t.trim()).filter(Boolean),
        price: numPrice,
        categoryId,
        kitchenStation: kitchenStation.trim() || 'Main Kitchen',
        dietaryType,
        spiceLevel,
        description,
        allergens: [...new Set(allergens.split(',').map(v=>v.trim()).filter(Boolean))].slice(0,30),
        imageUrl,
        isAvailable,
        isPopular,
        isFeatured,
        taxGroupId: dishTaxGroupId(),
        isQrOrderingEnabled: sellOnQr,
        ...(itemToEdit?.salesChannels ? { salesChannels: (sellOnQr ? Array.from(new Set([...itemToEdit.salesChannels, 'QR'])) : itemToEdit.salesChannels.filter((c) => c !== 'QR')) as MenuItem['salesChannels'] } : {}),
        minQuantity: minQ,
        maxQuantity: maxQ,
        allowInstructions,
        ...(sortOrder.trim() !== '' && Number.isFinite(Number(sortOrder)) ? { sortOrder: Number(sortOrder) } : {}),
        modifierGroupIds,
        translations: translationsToSave
      });
      AuditRepository.log({
        action: 'MENU_ITEM_UPDATED',
        category: 'MENU',
        details: `Updated dish "${trimmedName}" (Price: ₹${numPrice}, SKU: ${sku}, Modifiers: ${modifierGroupIds.length})`,
        username: getCurrentAdminName()
      });
    }
    let createdItem: MenuItem | undefined;
    if (!itemToEdit) {
      createdItem = MenuRepository.createMenuItem({
        name: trimmedName,
        sku, subcategory: subcategory.trim() || undefined, tags: tags.split(';').map(t => t.trim()).filter(Boolean),
        price: numPrice,
        categoryId: categoryId || categories[0]?.id,
        kitchenStation: kitchenStation.trim() || 'Main Kitchen',
        dietaryType,
        spiceLevel,
        description,
        allergens: [...new Set(allergens.split(',').map(v=>v.trim()).filter(Boolean))].slice(0,30),
        imageUrl,
        isAvailable,
        isPopular,
        isFeatured,
        taxGroupId: dishTaxGroupId(),
        isQrOrderingEnabled: sellOnQr,
        minQuantity: minQ,
        maxQuantity: maxQ,
        allowInstructions,
        ...(sortOrder.trim() !== '' && Number.isFinite(Number(sortOrder)) ? { sortOrder: Number(sortOrder) } : {}),
        modifierGroupIds,
        translations: translationsToSave
      });
      AuditRepository.log({
        action: 'MENU_ITEM_CREATED',
        category: 'MENU',
        details: `Created dish "${trimmedName}" (Price: ₹${numPrice}, SKU: ${sku}, Modifiers: ${modifierGroupIds.length})`,
        username: getCurrentAdminName()
      });
    }

    const dishId = itemToEdit?.id ?? createdItem?.id;
    if (dishId) {
      const existingRecipe = RecipeRepository.getRecipeByMenuItemId(dishId);
      if (recipeIngredients.length > 0) {
        RecipeRepository.createRecipe({ menuItemId: dishId, menuItemName: trimmedName, ingredients: recipeIngredients, isActive: true });
      } else if (existingRecipe) {
        RecipeRepository.deleteRecipe(existingRecipe.id);
      }
    }

    onSaved();
    onClose();
  };

  return (
    <>
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={itemToEdit ? `Edit Dish: ${itemToEdit.name}` : 'Add New Dish to Catalog'}
      maxWidth="2xl"
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="outline" size="sm" type="button" onClick={onClose}>
            Cancel
          </Button>
          <button
            type="submit"
            form="item-modal-form"
            className="min-h-11 px-4 py-2 bg-brand hover:bg-brand-hover active:bg-brand-press text-white font-bold text-sm rounded-xl shadow-xs transition-all active:scale-95"
          >
            {itemToEdit ? 'Save Changes' : 'Create Dish'}
          </button>
        </div>
      }
    >
      <form id="item-modal-form" onSubmit={handleSubmit} className="space-y-4 py-1">
        {/* Name & Price */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">Dish Name *</label>
            <FormInput
              type="text"
              required
              maxLength={MAX_NAME_LENGTH}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Paneer Butter Masala"

            />
          </div>
          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">Price (₹) *</label>
            <FormInput
              type="number"
              required
              min="1"
              max={MAX_DISH_PRICE}
              value={price}
              onChange={(e) => setPrice(e.target.value)}
              placeholder="e.g. 260"
              mono
            />
          </div>
        </div>

        {/* SKU & Category */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">SKU / Item Code</label>
            <FormInput
              type="text"
              value={sku}
              onChange={(e) => setSku(e.target.value)}
              placeholder="e.g. PBM-01"
              mono
            />
          </div>
          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">Menu Category</label>
            <FormSelect
              value={categoryId}
              onChange={(e) => setCategoryId(e.target.value)}

            >
              {categories.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </FormSelect>
          </div>
        </div>

        <div className="grid sm:grid-cols-2 gap-3"><label className="text-xs font-bold text-slate-600">Subcategory<input aria-label="Dish subcategory" maxLength={120} value={subcategory} onChange={e => setSubcategory(e.target.value)} className="block w-full border p-2 rounded-xl" /></label><label className="text-xs font-bold text-slate-600">Food tags (separate with semicolons)<input aria-label="Dish tags" value={tags} onChange={e => setTags(e.target.value)} className="block w-full border p-2 rounded-xl" /></label></div>
        {/* Station & Dietary */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">Kitchen Station</label>
            {/* Any station name works; the ones already on the menu are suggested. The KDS screens list exactly these. */}
            <FormInput
              list="kitchen-station-options"
              value={kitchenStation}
              onChange={(e) => setKitchenStation(e.target.value)}
              placeholder="e.g. Main Kitchen, Tandoor, Bar"
              maxLength={40}

            />
            <datalist id="kitchen-station-options">
              {Array.from(new Set(['Main Kitchen', ...KitchenStationRepository.list().map(row => row.name), ...db.menuItems.map((m) => KitchenStationRepository.resolve(m.kitchenStation || '')?.name || (m.kitchenStation || '').trim()).filter(Boolean)])).map((n) => (
                <option key={n} value={n} />
              ))}
            </datalist>
          </div>
          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">Dietary Type</label>
            <FormSelect
              value={dietaryType}
              onChange={(e) => setDietaryType(e.target.value as DietaryType)}

            >
              <option value="VEG">Veg</option>
              <option value="JAIN">Jain</option>
              <option value="VEGAN">Vegan</option>
              <option value="NON_VEG">Non-Veg</option><option value="EGG">Egg</option>
            </FormSelect>
          </div>
          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">Spice Level</label>
            <FormSelect
              value={spiceLevel}
              onChange={(e) => setSpiceLevel(e.target.value as SpiceLevel)}

            >
              <option value="NONE">Mild / Non-Spicy</option>
              <option value="MILD">Mild</option>
              <option value="MEDIUM">Medium Spice</option>
              <option value="SPICY">Spicy </option>
              <option value="EXTRA_SPICY">Extra Spicy </option>
            </FormSelect>
          </div>
        </div>

        <div><label className="block text-xs font-bold text-slate-600 mb-1" htmlFor="dish-allergens">Declared allergens</label><input id="dish-allergens" value={allergens} onChange={e=>setAllergens(e.target.value)} maxLength={500} placeholder="Milk, peanuts, wheat" className="w-full rounded-xl border border-jaman-border p-3"/><p className="text-xs text-slate-500 mt-1">Enter the restaurant's verified ingredient declarations. Tell staff about preparation and cross-contact risks separately.</p></div>
        {/* Description */}
        <div>
          <label className="block text-xs font-bold text-slate-600 mb-1">Dish Description</label>
          <textarea
            rows={2}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="e.g. Rich tomato cashew gravy with cottage cheese cubes & aromatic spices"
            className="w-full bg-jaman-ivory border border-jaman-border rounded-xl px-3 py-2 text-xs focus:outline-none focus:border-brand"
          />
        </div>

        {/* Tax, QR ordering and ordering rules: the restaurant decides these per dish; nothing is assumed. */}
        <div className="p-3 bg-jaman-ivory border border-jaman-border rounded-2xl space-y-3">
          <span className="text-xs font-bold text-slate-700">Tax, QR ordering &amp; rules</span>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1" htmlFor="item-gst">GST on this dish</label>
              <select id="item-gst" value={dishRate} onChange={(e) => setTaxGroupId(e.target.value === '' ? '' : `rate:${e.target.value}`)} className="w-full bg-white border border-jaman-border rounded-xl px-3 py-2 text-xs">
                <option value="">{gst.configured ? `Same as restaurant (${gst.rate}%)` : 'Same as restaurant (not set up)'}</option>
                {[...new Set([...GST_RATES, ...(dishRate === '' ? [] : [Number(dishRate)])])].filter((r) => !gst.configured || r !== gst.rate).map((r) => <option key={r} value={r}>{r === 0 ? 'No GST (0%)' : `${r}% GST`}</option>)}
              </select>
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">Position in menu (lower shows first)</label>
              <input type="number" value={sortOrder} onChange={(e) => setSortOrder(e.target.value)} placeholder="Automatic" className="w-full bg-white border border-jaman-border rounded-xl px-3 py-2 text-xs" />
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">Guests may order</label>
              <div className="flex items-center gap-2 text-xs">
                <input type="number" min={1} max={50} value={minQuantity} onChange={(e) => setMinQuantity(e.target.value)} className="w-16 bg-white border border-jaman-border rounded-lg px-2 py-1.5" />
                <span>to</span>
                <input type="number" min={1} max={50} value={maxQuantity} onChange={(e) => setMaxQuantity(e.target.value)} className="w-16 bg-white border border-jaman-border rounded-lg px-2 py-1.5" />
                <span>at a time</span>
              </div>
            </div>
            <div className="space-y-1.5 text-xs">
              <label className="flex items-center gap-2"><input type="checkbox" checked={sellOnQr} onChange={(e) => setSellOnQr(e.target.checked)} /> Sell this dish through QR ordering</label>
              <label className="flex items-center gap-2"><input type="checkbox" checked={allowInstructions} onChange={(e) => setAllowInstructions(e.target.checked)} /> Let guests add a cooking note</label>
            </div>
          </div>
        </div>

        {/* Customization & Modifier Groups Selector */}
        <div className="p-3 bg-jaman-ivory border border-jaman-border rounded-2xl space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-slate-700 flex items-center gap-1.5">
              <Sliders className="w-3.5 h-3.5 text-slate-500" />
              <span>Customization & Modifier Groups</span>
            </span>
            <span className="text-[11px] font-bold text-slate-500 bg-white px-2 py-0.5 rounded-full border border-slate-200">
              {modifierGroupIds.length} Attached
            </span>
          </div>
          <p className="text-[11px] text-slate-500">
            Select modifier options applicable to this dish (Spice Level, Portions, Add-ons, etc.). This
            list is shared across every dish in the restaurant — if none of these fit (e.g. editing a
            thali but only pizza groups exist), create a new one scoped to this dish below.
          </p>

          {isCreatingGroup ? (
            <GroupEditor
              group={null}
              onCancel={() => setIsCreatingGroup(false)}
              onSaved={(g) => {
                setModifierGroupIds((prev) => [...prev, g.id]);
                setIsCreatingGroup(false);
                setGroupsTick((t) => t + 1);
              }}
            />
          ) : (
            <button
              type="button"
              onClick={() => setIsCreatingGroup(true)}
              className="inline-flex items-center gap-1.5 text-xs font-bold text-brand hover:underline"
            >
              <Plus className="w-3.5 h-3.5" /> New group for this dish
            </button>
          )}

          <div className="space-y-1.5 max-h-44 overflow-y-auto pr-1">
            {db.modifierGroups.map((group) => {
              const isChecked = modifierGroupIds.includes(group.id);
              return (
                <div
                  key={group.id}
                  onClick={() => {
                    setModifierGroupIds((prev) =>
                      isChecked ? prev.filter((id) => id !== group.id) : [...prev, group.id]
                    );
                  }}
                  className={`p-2.5 rounded-xl border transition-all flex items-center justify-between cursor-pointer ${
                    isChecked
                      ? 'bg-[#FFF7ED] border-brand shadow-2xs'
                      : 'bg-white border-jaman-border hover:border-slate-300'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <input
                      type="checkbox"
                      checked={isChecked}
                      onChange={() => {}}
                      className="w-4 h-4 rounded text-brand focus:ring-brand cursor-pointer"
                    />
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-xs text-jaman-navy truncate">{group.name}</span>
                        {group.isRequired && (
                          <span className="text-[10px] font-bold uppercase px-1.5 py-0.2 rounded bg-rose-50 text-rose-600 border border-rose-200">
                            Required
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-500 truncate">
                        {group.options.map((o) => `${o.name}${o.priceDelta ? ` (+₹${o.priceDelta})` : ''}`).join(', ')}
                      </p>
                    </div>
                  </div>
                  <span className={`text-[11px] font-bold px-2 py-0.5 rounded-md shrink-0 ${
                    isChecked ? 'bg-brand text-white' : 'bg-slate-100 text-slate-500'
                  }`}>
                    {isChecked ? 'Active' : '+ Add'}
                  </span>
                </div>
              );
            })}
          </div>
        </div>

        {/* Optional ingredient cost / recipe, inline so it's never a separate screen owners have
            to discover on their own -- margin reports show real numbers only for dishes that
            have one. Skip it entirely for dishes you don't want to cost out. */}
        <div className="p-3 bg-jaman-ivory border border-jaman-border rounded-2xl space-y-2">
          <div className="flex items-center justify-between">
            <div>
              <span className="text-xs font-bold text-slate-700">Ingredient cost (optional)</span>
              <p className="text-[11px] text-slate-500 mt-0.5">Add this dish's ingredients so margin reports show a real number instead of "No recipe cost." Skip it if you don't track this.</p>
            </div>
            <button
              type="button"
              onClick={handleAddIngredient}
              disabled={db.inventoryItems.length === 0}
              className="shrink-0 px-2.5 py-1 bg-brand/[0.07] border border-brand/30 text-brand font-bold text-xs rounded-lg flex items-center gap-1 hover:bg-[#FFE8D6] disabled:opacity-50"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Ingredient</span>
            </button>
          </div>

          {db.inventoryItems.length === 0 ? (
            <p className="text-[11px] text-amber-600">No inventory items yet. Add one under Inventory to cost out this dish's ingredients.</p>
          ) : recipeIngredients.length === 0 ? (
            <p className="text-[11px] text-slate-500">No ingredients added — this dish's margin report will show "No recipe cost."</p>
          ) : (
            <div className="space-y-2 max-h-52 overflow-y-auto">
              {recipeIngredients.map((ing, idx) => (
                <div key={idx}>
                  <div className="p-2.5 bg-white border border-jaman-border rounded-xl flex items-center gap-2">
                    <div className="flex-1">
                      <select
                        value={ing.inventoryItemId}
                        onChange={(e) => handleIngredientChange(idx, 'inventoryItemId', e.target.value)}
                        className="w-full bg-white border border-jaman-border rounded-lg px-2 py-1.5 text-xs font-bold"
                      >
                        {db.inventoryItems.map((inv) => (
                          <option key={inv.id} value={inv.id}>{inv.name} (₹{inv.costPerUnit}/{inv.unit})</option>
                        ))}
                      </select>
                    </div>
                    <div className="w-28 flex items-center gap-1">
                      <input
                        type="number"
                        step="0.01"
                        value={ing.quantityPerPortion}
                        onChange={(e) => handleIngredientChange(idx, 'quantityPerPortion', e.target.value)}
                        className="w-full bg-white border border-jaman-border rounded-lg px-2 py-1.5 text-xs font-bold font-mono text-right"
                      />
                      <span className="text-xs font-semibold text-slate-500">{ing.unit}</span>
                    </div>
                    <button type="button" onClick={() => handleRemoveIngredient(idx)} aria-label="Remove ingredient" className="min-w-11 min-h-11 flex items-center justify-center text-rose-500 hover:bg-rose-50 rounded-lg">
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                  {recipeQuantityIssues[idx] && (
                    <p className="mt-1 ml-1 text-[11px] font-bold text-amber-700 flex items-start gap-1">
                      <AlertTriangle className="w-3 h-3 mt-0.5 shrink-0" /> {recipeQuantityIssues[idx]}
                    </p>
                  )}
                </div>
              ))}
              <div className="p-2.5 rounded-xl flex items-center justify-between text-xs bg-emerald-50 border border-emerald-200">
                <span className="font-bold text-emerald-800">Estimated ingredient cost per dish:</span>
                <span className="tabular-nums font-bold text-emerald-950">₹{recipeCost.toFixed(2)}</span>
              </div>
            </div>
          )}
        </div>

        {/* Image Preview & Upload */}
        <div className="p-3 bg-jaman-ivory border border-jaman-border rounded-2xl space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-slate-600">Photo & Visual Asset</span>
            <button
              type="button"
              onClick={() => setIsLibraryOpen(!isLibraryOpen)}
              className="text-xs font-bold text-brand hover:underline flex items-center gap-1"
            >
              <ImageIcon className="w-3.5 h-3.5" />
              <span>{isLibraryOpen ? 'Close Library' : 'Pick from Image Library'}</span>
            </button>
          </div>

          <div className="flex items-center gap-3">
            <CachedImg
              src={imageUrl || '/assets/menu/common/fallback-dish.svg'}
              apiBase={API_BASE}
              alt="Preview"
              className="w-14 h-14 rounded-xl object-cover border border-slate-200 shrink-0 bg-slate-100"
              onError={(e) => {
                (e.target as HTMLImageElement).src = '/assets/menu/common/fallback-dish.svg';
              }}
            />
            <div className="flex-1 space-y-1.5">
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) handleDeviceImageUpload(f);
                }}
                className="text-xs text-slate-600 file:mr-2 file:py-1 file:px-3 file:rounded-xl file:border-0 file:text-xs file:font-bold file:bg-jaman-navy file:text-white"
              />
              <input
                type="text"
                value={imageUrl}
                onChange={(e) => setImageUrl(e.target.value)}
                placeholder="Or paste direct image URL..."
                className="w-full bg-white border border-jaman-border rounded-xl px-2.5 py-1 text-[11px] font-mono"
              />
              <button type="button" onClick={() => setImageUrl('')} className="text-xs text-rose-700">Remove Image</button>
            </div>
          </div>

          {/* Quick Library Picker Drawer */}
          {isLibraryOpen && (
            <div className="grid grid-cols-4 sm:grid-cols-6 gap-2 pt-2 border-t border-slate-200 max-h-40 overflow-y-auto">
              {FOOD_IMAGE_LIBRARY.map((libImg) => (
                <CachedImg
                  key={libImg.id}
                  src={libImg.url}
                  alt={libImg.title}
                  title={libImg.title}
                  onClick={() => {
                    setImageUrl(libImg.url);
                    setIsLibraryOpen(false);
                  }}
                  className="w-full h-12 rounded-lg object-cover cursor-pointer hover:ring-2 hover:ring-brand transition-all"
                />
              ))}
            </div>
          )}
        </div>

        {/* Toggles */}
        <div className="flex flex-wrap gap-4 pt-1 text-xs font-bold text-slate-700">
          <label className="flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={isAvailable}
              onChange={(e) => setIsAvailable(e.target.checked)}
              className="rounded"
            />
            <span>In Stock (Available for ordering)</span>
          </label>
          <label className="flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={isPopular}
              onChange={(e) => setIsPopular(e.target.checked)}
              className="rounded"
            />
            <span>Show "Popular" Tag</span>
          </label>
        </div>

        {/* Admin writes these by hand; nothing auto-translates. Before this, there was no way at
            all to set these, so every admin-added dish showed only in English on the customer
            kiosk regardless of selected language. The keyboard button opens a phonetic on-screen
            keyboard for admins without a native-script keyboard. */}
        <div className="pt-2 border-t border-slate-200 space-y-3">
          <p className="text-xs font-bold text-slate-600">Translations (optional, shown when a customer selects that language)</p>

          {KioskDisplaySettingsRepository.getSettings().enabledLanguages.filter((code) => code !== 'en').length === 0 && (
            <p className="text-xs text-[#64748B]">No other languages are enabled on this kiosk yet — turn one on from Restaurant Settings → Customer Kiosk Language to add a translation here.</p>
          )}

          {KioskDisplaySettingsRepository.getSettings().enabledLanguages.filter((code) => code !== 'en').map((code) => {
            const lang = code as VirtualKeyboardLanguage;
            const current = translations[lang] ?? { name: '', description: '' };
            const setCurrent = (next: Partial<{ name: string; description: string }>) =>
              setTranslations((prev) => ({ ...prev, [lang]: { ...current, ...next } }));
            return (
              <div key={lang} className="space-y-2 p-3 bg-jaman-ivory rounded-xl border border-jaman-border">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-bold text-slate-600">{KIOSK_LANGUAGE_LABELS[lang]} Name</label>
                  <button
                    type="button"
                    onClick={() => setActiveKeyboardField({ lang, field: 'name' })}
                    className="text-[11px] font-bold text-brand px-2 py-0.5 rounded-md border border-brand/30 hover:bg-brand/[0.07]"
                  >
                    ⌨ Keyboard
                  </button>
                </div>
                <input
                  type="text"
                  value={current.name}
                  onChange={(e) => setCurrent({ name: e.target.value })}
                  placeholder={`${KIOSK_LANGUAGE_LABELS[lang]} dish name`}
                  className="w-full bg-white border border-jaman-border rounded-xl px-3 py-2 text-sm focus:outline-none"
                />
                <div className="flex items-center justify-between">
                  <label className="text-xs font-bold text-slate-600">{KIOSK_LANGUAGE_LABELS[lang]} Description</label>
                  <button
                    type="button"
                    onClick={() => setActiveKeyboardField({ lang, field: 'description' })}
                    className="text-[11px] font-bold text-brand px-2 py-0.5 rounded-md border border-brand/30 hover:bg-brand/[0.07]"
                  >
                    ⌨ Keyboard
                  </button>
                </div>
                <textarea
                  rows={2}
                  value={current.description}
                  onChange={(e) => setCurrent({ description: e.target.value })}
                  className="w-full bg-white border border-jaman-border rounded-xl px-3 py-2 text-sm focus:outline-none"
                />
              </div>
            );
          })}
        </div>

        {formError && (
          <p className="text-xs font-bold text-rose-600 bg-rose-50 border border-rose-200 rounded-xl px-3 py-2">
            {formError}
          </p>
        )}
      </form>

      {/* Phonetic virtual keyboard for the translation fields above — bound to whichever
          language/field was last opened. */}
      {activeKeyboardField && (
        <VirtualKeyboard
          language={activeKeyboardField.lang}
          value={(translations[activeKeyboardField.lang] ?? { name: '', description: '' })[activeKeyboardField.field]}
          onChange={(next) =>
            setTranslations((prev) => ({
              ...prev,
              [activeKeyboardField.lang]: { ...(prev[activeKeyboardField.lang] ?? { name: '', description: '' }), [activeKeyboardField.field]: next }
            }))
          }
          onClose={() => setActiveKeyboardField(null)}
        />
      )}
    </Modal>
    {confirmDialog}
    </>
  );
};
