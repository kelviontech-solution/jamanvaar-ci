// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { beforeEach, afterEach, describe, expect, it } from 'vitest';
import { db, InventoryRepository } from '@jamanvaar/database';
import { InventoryModal } from '../apps/restaurant-system/pos-admin/src/components/InventoryModal';

/**
 * Inventory "industry level" pass: the Add/Edit Ingredient form used to have a hardcoded
 * category/unit dropdown (6 fixed values each) baked into the component. This covers the new
 * owner-configurable lists (InventorySettings) and inline "+ add" flow that replaced them, plus
 * the new optional stock-location (Warehouse) assignment.
 */

let root: Root | undefined;
let container: HTMLDivElement | undefined;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  InventoryRepository.startFresh();
  db.inventorySettings = [];
  db.warehouses = [];
});

afterEach(() => {
  if (root) act(() => root!.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
});

const render = (itemToEdit: Parameters<typeof InventoryModal>[0]['itemToEdit'] = null) => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  const onSaved = () => {};
  const onClose = () => {};
  act(() => root!.render(<InventoryModal isOpen onClose={onClose} itemToEdit={itemToEdit} onSaved={onSaved} />));
};

const byLabel = (label: string): HTMLElement => {
  const el = [...document.querySelectorAll('label')].find((l) => l.textContent?.includes(label));
  const forId = el?.getAttribute('for');
  const field = forId ? document.getElementById(forId) : el?.parentElement?.querySelector('input,select');
  return (field ?? el!.nextElementSibling!) as HTMLElement;
};
const selectByValue = (select: HTMLSelectElement, value: string) => {
  const nativeSetter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!;
  nativeSetter.call(select, value);
  select.dispatchEvent(new Event('change', { bubbles: true }));
};
const typeInto = (input: HTMLInputElement, value: string) => {
  const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  nativeSetter.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
};
const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === text)!;

describe('InventoryModal configurable categories, units and stock locations', () => {
  it('offers the built-in category list by default, with no hardcoded old categories', () => {
    render();
    const categorySelect = document.querySelectorAll('select')[0] as HTMLSelectElement;
    const options = [...categorySelect.options].map((o) => o.value);
    expect(options).toContain('Dairy & Cheese');
    expect(options).not.toContain('Beverage Raw'); // the old hardcoded value
  });

  it('adds a new category inline and selects it, persisting it to InventorySettings', () => {
    render();
    const categorySelect = document.querySelectorAll('select')[0] as HTMLSelectElement;
    selectByValue(categorySelect, '__add__');
    const input = document.querySelector('input[placeholder="New category name"]') as HTMLInputElement;
    typeInto(input, 'Condiments');
    act(() => button('Add').click());
    expect(InventoryRepository.getSettings().categories).toContain('Condiments');
  });

  it('adds a custom unit with a conversion factor, which a recipe can then use', () => {
    render();
    const unitSelect = document.querySelectorAll('select')[1] as HTMLSelectElement;
    selectByValue(unitSelect, '__add__');
    const nameInput = document.querySelector('input[placeholder="e.g. Dozen, Tray, Packet"]') as HTMLInputElement;
    typeInto(nameInput, 'Dozen');
    const linkCheckbox = document.querySelector('input[type="checkbox"]') as HTMLInputElement;
    act(() => linkCheckbox.click());
    const factorInput = document.querySelector('input[type="number"][min="0.0001"]') as HTMLInputElement;
    typeInto(factorInput, '12');
    act(() => button('Add Unit').click());
    expect(InventoryRepository.getSettings().units).toContainEqual({ name: 'Dozen', baseUnit: 'pcs', factor: 12 });
  });

  it('an item created with no stock location has warehouseId undefined; one can be assigned afterward', () => {
    InventoryRepository.createWarehouse('Main Kitchen');
    render();
    const nameInput = document.querySelector('input[placeholder="e.g. Fresh Malai Paneer"]') as HTMLInputElement;
    typeInto(nameInput, 'Test Ingredient');
    act(() => button('Create Inventory Item').click());
    const created = InventoryRepository.getAllItems().find((i) => i.name === 'Test Ingredient')!;
    expect(created.warehouseId).toBeUndefined();
  });

  it('keeps the stock location chosen when creating a new item (not just when editing one afterward)', () => {
    const bar = InventoryRepository.createWarehouse('Bar');
    render();
    const nameInput = document.querySelector('input[placeholder="e.g. Fresh Malai Paneer"]') as HTMLInputElement;
    typeInto(nameInput, 'Bar Ingredient');
    const warehouseSelect = [...document.querySelectorAll('select')].find((s) => [...s.options].some((o) => o.value === bar.id)) as HTMLSelectElement;
    selectByValue(warehouseSelect, bar.id);
    act(() => button('Create Inventory Item').click());
    const created = InventoryRepository.getAllItems().find((i) => i.name === 'Bar Ingredient')!;
    expect(created.warehouseId).toBe(bar.id);
  });

  it('shows an item\'s existing category even if it is not in the configured list, without silently blanking it', () => {
    const item = InventoryRepository.createItem({ name: 'Legacy Item', sku: 'LEG-001', category: 'Some Old Category', unit: 'kg', currentStock: 1, minStockLevel: 0, reorderLevel: 0, costPerUnit: 1 })!;
    render(item);
    const categorySelect = document.querySelectorAll('select')[0] as HTMLSelectElement;
    expect(categorySelect.value).toBe('Some Old Category');
    expect([...categorySelect.options].map((o) => o.value)).toContain('Some Old Category');
  });
});
