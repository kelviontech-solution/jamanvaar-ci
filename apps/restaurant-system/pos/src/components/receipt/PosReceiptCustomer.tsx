import React, { useState } from 'react';
import { CustomerRepository, OrderRepository, db } from '@jamanvaar/database';
import type { Order } from '@jamanvaar/types';

/** Add the guest to a bill that was settled without one. Opens under the receipt actions. */
export function PosReceiptCustomer({ order, onAttached, onClose }: { order: Order; onAttached: (order: Order) => void; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const term = query.trim().toLowerCase();
  const matches = db.customerAccounts
    .filter((c) => !term || c.phone.includes(term) || (c.name || '').toLowerCase().includes(term))
    .slice(0, 20);
  const isNewNumber = /^\+?[\d\s-]{10,}$/.test(query.trim()) && !matches.length;

  const attach = (phone: string, customerName?: string) => {
    try {
      const updated = OrderRepository.attachCustomerToBill(order.id, phone, customerName);
      if (!updated) { setError('This bill already has a customer.'); return; }
      onAttached(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The customer could not be added.');
    }
  };
  const addNew = () => {
    if (!isNewNumber || !name.trim()) return;
    attach(CustomerRepository.getOrCreate(query.trim(), name.trim()).phone, name.trim());
  };

  return (
    <div className="border-t border-jaman-border bg-white px-4 py-3 space-y-2 shrink-0">
      <div className="flex items-center gap-2">
        <input
          autoFocus
          value={query}
          onChange={(e) => { setQuery(e.target.value); setError(''); }}
          aria-label="Search name or mobile number"
          placeholder="Search name or mobile number"
          className="min-w-0 flex-1 h-10 rounded-lg border border-jaman-border px-3 text-sm focus:border-jaman-saffron focus:outline-none"
        />
        <button type="button" onClick={onClose} className="h-10 px-3 rounded-lg text-xs font-semibold text-slate-600 hover:bg-jaman-cream cursor-pointer">Cancel</button>
      </div>
      {error && <p role="alert" className="text-xs font-semibold text-rose-700">{error}</p>}
      {isNewNumber ? (
        <div className="flex items-center gap-2">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') addNew(); }}
            aria-label="Customer name"
            placeholder="Customer name"
            className="min-w-0 flex-1 h-10 rounded-lg border border-jaman-border px-3 text-sm focus:border-jaman-saffron focus:outline-none"
          />
          <button type="button" onClick={addNew} disabled={!name.trim()} className="h-10 px-4 rounded-lg bg-jaman-navy text-white text-xs font-semibold disabled:opacity-40 cursor-pointer">Add customer</button>
        </div>
      ) : (
        <ul className="max-h-32 overflow-y-auto divide-y divide-[#F0ECE5]">
          {matches.map((c) => (
            <li key={c.phone}>
              <button type="button" onClick={() => attach(c.phone, c.name)} className="w-full py-2 px-1 flex items-center justify-between gap-3 text-left text-sm hover:bg-jaman-cream cursor-pointer">
                <span className="font-semibold text-jaman-navy truncate">{c.name || 'Guest'}</span>
                <span className="text-xs text-slate-500 shrink-0">{c.phone}</span>
              </button>
            </li>
          ))}
          {!matches.length && <li className="py-2 text-xs text-slate-500">No customer found. Type their 10-digit mobile number to add them.</li>}
        </ul>
      )}
    </div>
  );
}
