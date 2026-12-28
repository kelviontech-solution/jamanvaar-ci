import {beforeBulkChange} from './backup/beforeChange';
import React, { useEffect, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { CachedImg, Modal, Button, MenuCategoryIcon, StatusBadge } from '@jamanvaar/ui';
import { PREBUILT_MENU_TEMPLATES, db, AuditRepository, KeyValueStore } from '@jamanvaar/database';
import { MenuBuilderService, templateItemKey, templateCategoryKey, existingTemplateItem, exactCategory } from '@jamanvaar/business';
import { publishMenuToGuests } from '../cloud/cloudClient';
import { getCurrentAdminName } from '../currentAdminIdentity';

interface Props { isOpen: boolean; onClose: () => void; onImported: (count: number) => void; initialTemplateId?: string }

// Keep old miniature presets compatible with saved IDs, but offer complete restaurant catalogs for onboarding.
export const onboardingTemplates = PREBUILT_MENU_TEMPLATES.filter(template => template.approxItemCount >= 25);

export const PrebuiltMenuModal: React.FC<Props> = ({ isOpen, onClose, onImported, initialTemplateId }) => {
  const [templateId, setTemplateId] = useState(initialTemplateId || 'tpl-pizza');
  const [selected, setSelected] = useState<string[]>([]);
  const [categories, setCategories] = useState<string[]>([]);
  // Category cards are collapsed by default (37+ items in one flat list was the "not easy to
  // load" complaint) -- the first category opens automatically so the modal never looks empty.
  const [expanded, setExpanded] = useState<string[]>([]);
  const [strategy, setStrategy] = useState<'SKIP_DUPLICATE' | 'UPDATE_EXISTING' | 'IMPORT_AS_NEW'>('SKIP_DUPLICATE');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [tenant, setTenant] = useState<string | null>(null);

  const template = PREBUILT_MENU_TEMPLATES.find(t => t.id === templateId)!;
  const entries = template.categories.flatMap(c => c.items.map(item => ({ item, cat: c, key: templateItemKey(template.id, c.slug, item.sku) })));

  // The modal stays mounted between opens, so a card elsewhere picking a different template
  // needs this to take effect on open, not just the one `useState` default from first mount.
  useEffect(() => {
    if (isOpen && initialTemplateId) setTemplateId(initialTemplateId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  useEffect(() => {
    if (isOpen) {
      setSelected([]);
      setCategories([]);
      setMessage('');
      setTenant(KeyValueStore.get('jamanvaar_tenant_id'));
      setExpanded(template.categories[0] ? [templateCategoryKey(template.id, template.categories[0].slug, template.categories[0].name)] : []);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, templateId]);

  const chooseAll = () => { setSelected(entries.map(e => e.key)); setCategories(template.categories.map(c => templateCategoryKey(template.id, c.slug, c.name))); };
  const clearAll = () => { setSelected([]); setCategories([]); };
  const selectedEntries = entries.filter(e => selected.includes(e.key));
  const duplicateCount = selectedEntries.filter(e => existingTemplateItem(e.key, e.item, exactCategory(e.cat.name))).length;

  const toggleCategory = (category: typeof template.categories[number], checked: boolean) => {
    const slug = category.slug;
    const key = templateCategoryKey(template.id, slug, category.name);
    const dependencies = slug === 'combos' && checked ? new Set(template.combos?.flatMap(c => c.itemSkus || [])) : null;
    const matching = entries.filter(e => dependencies ? dependencies.has(e.item.sku) : e.cat.slug === slug && e.cat.name === category.name);
    const itemKeys = matching.map(e => e.key);
    setCategories(current => checked ? [...new Set([...current, key, ...matching.map(e => templateCategoryKey(template.id, e.cat.slug, e.cat.name))])] : current.filter(k => k !== key));
    setSelected(current => checked ? [...new Set([...current, ...itemKeys])] : current.filter(k => !itemKeys.includes(k)));
  };

  const toggleExpanded = (key: string) => setExpanded(current => current.includes(key) ? current.filter(k => k !== key) : [...current, key]);

  async function handleLoad() {
    setBusy(true); setMessage('');
    try {
      if (!await beforeBulkChange()) return;
      if (tenant !== KeyValueStore.get('jamanvaar_tenant_id')) throw Error('Restaurant changed. Close and preview again.');
      const result = MenuBuilderService.executeSelectiveImport([template.id], selected, {}, {}, { selectedOnly: true, selectedCategoryKeys: categories, duplicateStrategy: strategy });
      AuditRepository.log({ action: 'MENU_TEMPLATE_IMPORTED', category: 'MENU', details: `${template.name}: ${result.summaryMessage}`, username: getCurrentAdminName() });
      onImported(result.importedItemsCount + result.updatedItemsCount);
      // Done: close, the page's toast reports the result. A failed publish keeps the popup open so its reason is read.
      try { await publishMenuToGuests('Restaurant menu template import'); onClose(); }
      catch (error) { setMessage(`${result.summaryMessage} Saved locally; publication pending: ${(error as Error).message}`); }
    } catch (error) { setMessage((error as Error).message); } finally { setBusy(false); }
  }

  return (
    <Modal
      isOpen={isOpen}
      onClose={busy ? () => {} : onClose}
      title="Load Restaurant Menu Template"
      maxWidth="3xl"
      bodyClassName="!p-0"
      footer={
        <div className="space-y-3">
          <div className="grid sm:grid-cols-2 gap-3 items-end">
            <label className="text-sm">
              <span className="block font-semibold text-[#0B253A] mb-1">Existing items</span>
              <select
                aria-label="Template duplicate strategy"
                className="block w-full border border-[#EBE6DD] rounded-xl p-2.5 text-sm"
                disabled={busy}
                value={strategy}
                onChange={e => setStrategy(e.target.value as typeof strategy)}
              >
                <option value="SKIP_DUPLICATE">Skip Existing (recommended)</option>
                <option value="UPDATE_EXISTING">Update Existing</option>
                <option value="IMPORT_AS_NEW">Create New Copy</option>
              </select>
            </label>
            <p className="text-xs text-slate-600 sm:pb-1">GST: imported dishes use your restaurant rate from GST &amp; Tax. Suggested prices should be reviewed before trading.</p>
          </div>

          <div className="flex items-center justify-between gap-3 flex-wrap">
            <p className="text-sm text-[#0B253A]">
              <strong>{selected.length}</strong> item{selected.length === 1 ? '' : 's'} selected
              {duplicateCount > 0 && <span className="text-amber-700"> · {duplicateCount} potential duplicate{duplicateCount === 1 ? '' : 's'}</span>}
            </p>
            <div className="flex gap-3">
              <Button variant="outline" disabled={busy} onClick={onClose}>Close</Button>
              <Button variant="accent" disabled={busy || !selected.length} onClick={handleLoad}>
                {busy ? 'Loading…' : `Load ${selected.length} Selected Item${selected.length === 1 ? '' : 's'}`}
              </Button>
            </div>
          </div>

          {message && <p role="status" className="rounded-xl bg-slate-50 p-3 text-sm">{message}</p>}
        </div>
      }
    >
      {/* Fixed intro + picker — short, stays at the top of the one scroll region below. */}
      <div className="p-4 sm:p-6 pb-4 space-y-4 border-b border-[#F3EFE6] bg-[#FBF9F5]">
        <p className="text-sm text-slate-600">Choose a niche, review the complete starter menu, then load all or individual categories and items. Your current menu is retained.</p>
        <label className="block font-semibold text-[#0B253A]">
          Restaurant type / template
          <select
            aria-label="Restaurant menu template"
            className="block w-full rounded-xl border border-[#EBE6DD] p-3 mt-1 bg-white"
            value={templateId}
            disabled={busy}
            onChange={e => setTemplateId(e.target.value)}
          >
            {onboardingTemplates.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </label>
        <p className="text-sm text-slate-700">{template.description}</p>
        <div data-testid="template-counts" className="rounded-xl bg-orange-50 border border-orange-100 p-3 text-sm text-[#0B253A] font-medium">
          {template.categories.length} categories · {entries.length} items · {entries.reduce((n, e) => n + (e.item.variants?.length || 0), 0)} variants · {entries.reduce((n, e) => n + (e.item.addons?.length || 0), 0)} add-ons · {template.combos?.length || 0} combos
        </div>
        <div className="flex gap-3">
          <Button variant="outline" size="sm" onClick={chooseAll} disabled={busy}>Select Complete Template</Button>
          <Button variant="ghost" size="sm" onClick={clearAll} disabled={busy}>Clear Selection</Button>
        </div>
      </div>

      {/* The one scrollable region in this dialog — the Modal body itself scrolls (no nested
          scrollbar), and category cards are collapsible so a 39-item template doesn't force a
          long flat scroll just to find the Load button (which lives in the pinned footer instead). */}
      <div className="p-4 sm:p-6 space-y-3 bg-white">
        {template.categories.map(cat => {
          const catKey = templateCategoryKey(template.id, cat.slug, cat.name);
          const isOpenCard = expanded.includes(catKey);
          const catChecked = categories.includes(catKey);
          const itemCount = cat.items.length || (cat.slug === 'combos' ? (template.combos?.length ?? 0) : 0);
          const catSelectedCount = cat.items.filter(item => selected.includes(templateItemKey(template.id, cat.slug, item.sku))).length;
          return (
            <div key={catKey} className="rounded-2xl border border-[#EBE6DD] bg-white shadow-sm overflow-hidden">
              <div
                className={`flex items-center gap-3 px-4 py-3 cursor-pointer select-none ${catChecked ? 'bg-orange-50' : 'bg-[#FBF9F5]'}`}
                onClick={() => toggleExpanded(catKey)}
              >
                <input
                  type="checkbox"
                  aria-label={`Select category ${cat.name}`}
                  disabled={busy}
                  checked={catChecked}
                  onClick={e => e.stopPropagation()}
                  onChange={e => toggleCategory(cat, e.target.checked)}
                  className="w-4 h-4 shrink-0"
                />
                {cat.imageUrl && <CachedImg src={cat.imageUrl} alt={`${cat.name} category cover`} className="w-10 h-10 rounded-xl object-cover shrink-0" />}
                <MenuCategoryIcon name={cat.name} iconName={cat.iconName} />
                <div className="flex-1 min-w-0">
                  <div className="font-bold text-[#0B253A] truncate">{cat.name}</div>
                  <div className="text-xs text-slate-500">
                    {itemCount} item{itemCount === 1 ? '' : 's'}
                    {catSelectedCount > 0 && <span className="text-[#BF540F] font-semibold"> · {catSelectedCount} selected</span>}
                  </div>
                </div>
                {isOpenCard ? <ChevronDown className="w-5 h-5 text-slate-400 shrink-0" /> : <ChevronRight className="w-5 h-5 text-slate-400 shrink-0" />}
              </div>

              {isOpenCard && (
                <div className="border-t border-[#F3EFE6]">
                  {cat.slug === 'combos' && (
                    <p className="text-xs text-slate-600 px-4 pt-3">Selecting Combos also selects their component dishes for review. They use fixed portions and an authoritative bundle price.</p>
                  )}
                  {cat.items.map(item => {
                    const key = templateItemKey(template.id, cat.slug, item.sku);
                    const existing = existingTemplateItem(key, item, exactCategory(cat.name));
                    const isChecked = selected.includes(key);
                    return (
                      <label
                        key={key}
                        className={`flex gap-3 items-start px-4 py-3 border-b border-[#F3EFE6] last:border-0 cursor-pointer transition-colors ${isChecked ? 'bg-orange-50/60' : 'hover:bg-[#FBF9F5]'}`}
                      >
                        <input
                          aria-label={`Select item ${item.name}`}
                          type="checkbox"
                          disabled={busy}
                          checked={isChecked}
                          onChange={e => {
                            setSelected(current => e.target.checked ? [...new Set([...current, key])] : current.filter(k => k !== key));
                            if (e.target.checked) setCategories(current => [...new Set([...current, catKey])]);
                          }}
                          className="w-4 h-4 mt-1 shrink-0"
                        />
                        <CachedImg src={item.imageUrl} alt={item.name} className="w-14 h-14 rounded-lg object-cover shrink-0" />
                        <span className="flex-1 min-w-0 text-sm">
                          <span className="flex items-center gap-2 flex-wrap">
                            <strong className="text-[#0B253A]">{item.name}</strong>
                            <span className="font-semibold text-[#BF540F]">₹{item.suggestedPrice}</span>
                            <StatusBadge status={item.dietaryType} type="dietary" />
                            {item.subcategory && <span className="text-xs text-slate-500">{item.subcategory}</span>}
                          </span>
                          <span className="block text-xs text-slate-600 mt-0.5">{item.description}</span>
                          <span className="block text-xs text-slate-500 mt-1">
                            {item.variants?.map(v => `${v.name} ₹${v.price}`).join(' / ')}
                            {item.addons?.length ? ` · ${item.addons.length} add-ons` : ''}
                            {item.imageUrl?.includes('placeholder') ? ' · Photo needed' : ''}
                            {existing ? ' · Already exists' : ''}
                          </span>
                        </span>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </Modal>
  );
};
