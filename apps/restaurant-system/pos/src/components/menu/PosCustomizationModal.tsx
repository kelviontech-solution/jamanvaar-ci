import { CachedImg, ModalBackdrop, useDialogFocus } from '@jamanvaar/ui';
import React, { useState, useEffect, useMemo } from 'react';
import { usePosStore } from '../../store/posStore';
import { resolveModifierGroups, defaultModifierSelection, selectionToModifiers, missingRequiredGroups } from '@jamanvaar/business';
import { db } from '@jamanvaar/database';
import { ModifierGroup, ModifierOption, SelectedModifier } from '@jamanvaar/types';
import { X, Plus, Minus, Check } from 'lucide-react';
import { API_BASE } from '../../cloud/cloudClient';

const QUICK_INSTRUCTIONS = [
  'Less Spicy',
  'No Onion / Garlic',
  'Extra Spicy / Kolhapuri',
  'Jain Preparation',
  'Pack Separately',
  'Crispy / Well Done',
  'Less Oil / Ghee',
  'Cut into 4 Pieces'
];

export const PosCustomizationModal: React.FC = () => {
  const { customizingItem, setCustomizingItem, addItemToCart } = usePosStore();
  const [selectedOptions, setSelectedOptions] = useState<SelectedModifier[]>([]);
  const [quantity, setQuantity] = useState(1);
  const [specialInstructions, setSpecialInstructions] = useState('');

  const [query, setQuery] = useState('');
  const groups = useMemo(() => customizingItem ? resolveModifierGroups(customizingItem, db.modifierGroups) : [], [customizingItem]);
  const {cardRef} = useDialogFocus<HTMLDivElement>(!!customizingItem, () => setCustomizingItem(null));
  useEffect(() => {setSelectedOptions(selectionToModifiers(groups, defaultModifierSelection(groups)));setQuantity(customizingItem?.minQuantity ?? 1);setSpecialInstructions('');setQuery('');}, [customizingItem]);
  if (!customizingItem) return null;

  const minQty = customizingItem.minQuantity ?? 1;
  const maxQty = customizingItem.maxQuantity ?? Infinity;

  // Retrieve modifier groups for this item
  const modifierGroups = groups;
  const missing = missingRequiredGroups(groups, Object.fromEntries(groups.map(group=>[group.id,selectedOptions.filter(option=>option.groupId===group.id).map(option=>option.optionId)])));

  const handleToggleOption = (group: ModifierGroup, option: ModifierOption) => {
    const isMulti = group.maxSelections > 1;

    if (!isMulti) {
      // Single select: Replace existing selection in this group
      const filtered = selectedOptions.filter((so) => so.groupId !== group.id);
      setSelectedOptions([
        ...filtered,
        {
          groupId: group.id,
          groupName: group.name,
          optionId: option.id,
          optionName: option.name,
          priceDelta: option.priceDelta || 0
        }
      ]);
    } else {
      // Multi-select toggle
      const exists = selectedOptions.some((so) => so.optionId === option.id);
      if (exists) {
        setSelectedOptions(selectedOptions.filter((so) => so.optionId !== option.id));
      } else {
        const groupCount = selectedOptions.filter((so) => so.groupId === group.id).length;
        if (groupCount < group.maxSelections) {
          setSelectedOptions([
            ...selectedOptions,
            {
              groupId: group.id,
              groupName: group.name,
              optionId: option.id,
              optionName: option.name,
              priceDelta: option.priceDelta || 0
            }
          ]);
        }
      }
    }
  };

  const isOptionSelected = (optionId: string) => {
    return selectedOptions.some((so) => so.optionId === optionId);
  };

  const modifierTotal = selectedOptions.reduce((acc, so) => acc + (so.priceDelta || 0), 0);
  const unitPrice = customizingItem.price + modifierTotal;
  const totalPrice = unitPrice * quantity;

  const handleAddToCart = () => {
    if (missing.length) return;
    addItemToCart(customizingItem, selectedOptions, specialInstructions, quantity);
    setCustomizingItem(null);
  };

  const toggleQuickInstruction = (text: string) => {
    if (specialInstructions.includes(text)) {
      setSpecialInstructions(
        specialInstructions
          .replace(text, '')
          .replace(/,\s*,/g, ',')
          .replace(/^,\s*|,\s*$/g, '')
          .trim()
      );
    } else {
      setSpecialInstructions((prev) => (prev ? `${prev}, ${text}` : text));
    }
  };

  // Sizes read best as a full price. That is only unambiguous when a dish has one "pick one" group.
  const singleGroups = modifierGroups.filter((g) => g.maxSelections <= 1);
  const priceLabel = (group: ModifierGroup, option: ModifierOption) => {
    if (singleGroups.length === 1 && singleGroups[0].id === group.id && (group.isRequired || group.minSelections > 0)) return `₹${customizingItem.price + (option.priceDelta || 0)}`;
    if (!option.priceDelta) return 'No extra';
    return option.priceDelta > 0 ? `+₹${option.priceDelta}` : `-₹${Math.abs(option.priceDelta)}`;
  };

  return (
    <ModalBackdrop className="flex items-center justify-center p-4 select-none animate-in fade-in duration-150">
      <div ref={cardRef} role="dialog" aria-modal="true" aria-label="Customize dish" tabIndex={-1} className="bg-white rounded-xl max-w-xl w-full max-h-[90vh] flex flex-col shadow-2xl overflow-hidden text-jaman-navy focus:outline-none">
        <header className="shrink-0 px-5 py-4 flex items-center gap-3 border-b border-jaman-border">
          <div className="w-12 h-12 rounded-lg overflow-hidden border border-jaman-border bg-jaman-cream shrink-0">
            <CachedImg
              src={customizingItem.imageUrl || '/assets/menu/common/menu-placeholder-v2.svg'}
              apiBase={API_BASE}
              alt={customizingItem.name}
              className="w-full h-full object-cover"
            />
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="text-lg font-bold leading-tight truncate">{customizingItem.name}</h2>
            <p className="text-xs text-slate-500">Base ₹{customizingItem.price} · {customizingItem.kitchenStation || 'Kitchen'}</p>
            {!!customizingItem.allergens?.length && <p className="text-xs font-semibold text-amber-800">Declared allergens: {customizingItem.allergens.join(', ')}</p>}
          </div>
          <button
            type="button"
            aria-label="Close dish customization" onClick={() => setCustomizingItem(null)}
            className="w-10 h-10 shrink-0 rounded-lg flex items-center justify-center text-slate-500 hover:bg-slate-100 hover:text-jaman-navy"
          >
            <X className="w-5 h-5" />
          </button>
        </header>

        <div className="px-5 py-4 overflow-y-auto space-y-5 flex-1">
          {modifierGroups.some(group=>group.options.length>8) && <input aria-label="Search dish options" value={query} onChange={e=>setQuery(e.target.value)} placeholder="Search options; selected options stay visible" className="w-full h-11 rounded-lg border border-jaman-border px-3 text-sm focus:border-jaman-saffron focus:outline-none" />}

          {modifierGroups.map((group) => {
            const single = group.maxSelections <= 1;
            return (
              <section key={group.id}>
                <div className="flex items-baseline justify-between gap-3 mb-2">
                  <h3 className="text-sm font-bold">{group.name}</h3>
                  <span className={`text-xs ${group.isRequired ? 'font-semibold text-jaman-saffronText' : 'text-slate-500'}`}>
                    {group.isRequired || group.minSelections > 0
                      ? single ? 'Required: choose 1' : `Required: choose ${Math.max(1, group.minSelections)} to ${group.maxSelections}`
                      : single ? 'Optional' : `Optional: up to ${group.maxSelections}`}
                    {group.options.length === 0 && ' — no options available; ask staff'}
                  </span>
                </div>

                <div className={single ? 'grid grid-cols-2 sm:grid-cols-3 gap-2' : 'grid grid-cols-1 sm:grid-cols-2 gap-2'}>
                  {group.options.filter(opt=>isOptionSelected(opt.id) || opt.name.toLowerCase().includes(query.toLowerCase())).map((opt) => {
                    const selected = isOptionSelected(opt.id);
                    const frame = selected ? 'border-jaman-saffron bg-[#FFF6EF] ring-1 ring-jaman-saffron' : 'border-jaman-border bg-white hover:border-slate-400';
                    return single ? (
                      <button key={opt.id} type="button" aria-pressed={selected} onClick={() => handleToggleOption(group, opt)} className={`min-h-[72px] px-3 py-2.5 rounded-lg border text-left flex flex-col justify-center gap-1 transition-colors cursor-pointer ${frame}`}>
                        <span className="flex items-start justify-between gap-2">
                          <span className="text-sm font-semibold leading-tight">{opt.name}</span>
                          <span className={`w-4 h-4 shrink-0 rounded-full border-2 ${selected ? 'border-jaman-saffron bg-jaman-saffron shadow-[inset_0_0_0_2px_#fff]' : 'border-slate-300'}`} aria-hidden="true" />
                        </span>
                        <span className="text-base font-bold tabular-nums">{priceLabel(group, opt)}</span>
                      </button>
                    ) : (
                      <button key={opt.id} type="button" aria-pressed={selected} onClick={() => handleToggleOption(group, opt)} className={`min-h-12 px-3 rounded-lg border text-left flex items-center justify-between gap-2 transition-colors cursor-pointer ${frame}`}>
                        <span className="flex items-center gap-2.5 min-w-0">
                          <span className={`w-4 h-4 shrink-0 rounded border flex items-center justify-center ${selected ? 'bg-jaman-saffron border-jaman-saffron text-white' : 'border-slate-300'}`} aria-hidden="true">
                            {selected && <Check className="w-3 h-3 stroke-[3]" />}
                          </span>
                          <span className="text-sm">{opt.name}</span>
                        </span>
                        <span className="text-sm font-semibold tabular-nums text-slate-600 shrink-0">{priceLabel(group, opt)}</span>
                      </button>
                    );
                  })}
                </div>
              </section>
            );
          })}

          <section>
            <h3 className="text-sm font-bold mb-2">Kitchen Instructions</h3>
            <div className="flex flex-wrap gap-2 mb-2">
              {QUICK_INSTRUCTIONS.map((text) => {
                const active = specialInstructions.includes(text);
                return (
                  <button
                    key={text}
                    type="button"
                    aria-pressed={active}
                    onClick={() => toggleQuickInstruction(text)}
                    className={`h-9 px-3 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                      active ? 'bg-jaman-navy text-white border-jaman-navy' : 'bg-white border-jaman-border text-slate-600 hover:border-slate-400'
                    }`}
                  >
                    {text}
                  </button>
                );
              })}
            </div>
            <input
              type="text"
              aria-label="Custom kitchen instruction"
              value={specialInstructions}
              onChange={(e) => setSpecialInstructions(e.target.value)}
              placeholder="Custom instruction for kitchen chef..."
              className="w-full h-11 rounded-lg border border-jaman-border px-3 text-sm placeholder:text-slate-500 focus:outline-none focus:border-jaman-saffron"
            />
          </section>
        </div>

        <footer className="shrink-0 border-t border-jaman-border px-5 py-4 flex items-center gap-3">
          <div className="flex items-center rounded-lg border border-jaman-border h-12">
            <button
              type="button"
              aria-label="Decrease dish quantity" disabled={quantity <= minQty} onClick={() => setQuantity((q) => Math.max(minQty, q - 1))}
              className="w-11 h-full flex items-center justify-center hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <Minus className="w-4 h-4" />
            </button>
            <span className="w-9 text-center font-bold text-base tabular-nums">{quantity}</span>
            <button
              type="button"
              aria-label="Increase dish quantity" disabled={quantity >= maxQty} onClick={() => setQuantity((q) => Math.min(maxQty, q + 1))}
              className="w-11 h-full flex items-center justify-center hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <Plus className="w-4 h-4" />
            </button>
          </div>
          {(minQty > 1 || Number.isFinite(maxQty)) && (
            <span className="text-xs font-semibold text-slate-500">
              {minQty > 1 ? `Min ${minQty}` : ''}{minQty > 1 && Number.isFinite(maxQty) ? ' · ' : ''}{Number.isFinite(maxQty) ? `Max ${maxQty}` : ''}
            </span>
          )}
          <button
            type="button"
            disabled={missing.length>0} title={missing.length ? `Choose: ${missing.join(', ')}` : undefined} onClick={handleAddToCart}
            className="flex-1 h-12 px-5 rounded-lg bg-jaman-saffron hover:bg-[#C95A12] text-white font-bold text-base flex items-center justify-between cursor-pointer transition-colors disabled:bg-slate-200 disabled:text-slate-500 disabled:cursor-not-allowed"
          >
            <span>Add to Order</span>
            <span className="tabular-nums">₹{totalPrice}</span>
          </button>
        </footer>
      </div>
    </ModalBackdrop>
  );
};
