import React, { useEffect, useState } from 'react';
import { DiningTable, Reservation } from '@jamanvaar/types';
import { Modal, Button, FormInput, FormSelect } from '@jamanvaar/ui';
import { ReservationRepository, AuditRepository } from '@jamanvaar/database';
import { getCurrentAdminName } from '../../currentAdminIdentity';

interface ReservationModalProps {
  isOpen: boolean;
  onClose: () => void;
  tables: DiningTable[];
  defaultDate: string;
  onSaved: (customerName: string) => void;
  reservations?: Reservation[];
}

export const ReservationModal: React.FC<ReservationModalProps> = ({
  isOpen,
  onClose,
  tables,
  defaultDate,
  onSaved,
  reservations = []
}) => {
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [guestCount, setGuestCount] = useState('2');
  const [date, setDate] = useState(defaultDate);
  const [time, setTime] = useState('19:00');
  const [tableId, setTableId] = useState('');
  const [specialRequests, setSpecialRequests] = useState('');
  const [depositAmount, setDepositAmount] = useState('0');
  const [formError, setFormError] = useState('');

  useEffect(() => {
    if (isOpen) {
      setCustomerName('');
      setCustomerPhone('');
      setGuestCount('2');
      setDate(defaultDate);
      setTime('19:00');
      setTableId('');
      setSpecialRequests('');
      setDepositAmount('0');
      setFormError('');
    }
  }, [isOpen, defaultDate]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');

    if (!customerName.trim()) {
      setFormError('Guest name is required.');
      return;
    }
    const guests = Number(guestCount);
    if (!guestCount || isNaN(guests) || guests <= 0) {
      setFormError('Guest count must be a number greater than zero.');
      return;
    }
    if (!date || !time) {
      setFormError('Reservation date and time are required.');
      return;
    }

    const reservationTime = new Date(`${date}T${time}:00`).toISOString();
    if (new Date(reservationTime).getTime() <= Date.now()) {
      setFormError('Reservation time must be in the future.');
      return;
    }
    const table = tables.find((t) => t.id === tableId);
    if (table && guests > table.capacity) {
      setFormError(`Table ${table.tableNumber} seats ${table.capacity} — choose a larger table or reduce the guest count.`);
      return;
    }
    // A table seats one party at a time; guard the typical dining window either side of the slot.
    const OVERLAP_WINDOW_MS = 90 * 60000;
    if (table) {
      const clash = reservations.find(
        (r) =>
          r.tableId === table.id &&
          r.status !== 'CANCELLED' &&
          r.status !== 'NO_SHOW' &&
          Math.abs(new Date(r.reservationTime).getTime() - new Date(reservationTime).getTime()) < OVERLAP_WINDOW_MS
      );
      if (clash) {
        setFormError(`Table ${table.tableNumber} already has a reservation for ${clash.customerName} at ${new Date(clash.reservationTime).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}. Choose a different table or time.`);
        return;
      }
    }

    const created = ReservationRepository.create({
      customerName: customerName.trim(),
      customerPhone: customerPhone.trim(),
      guestCount: guests,
      tableId: table?.id,
      tableNumber: table?.tableNumber,
      reservationTime,
      status: 'CONFIRMED',
      specialRequests: specialRequests.trim() || undefined,
      depositAmount: Number(depositAmount) || 0
    });

    AuditRepository.log({
      action: 'RESERVATION_CREATED',
      category: 'SETTINGS',
      details: `Reservation for ${created.customerName} (${created.guestCount} guests) at ${new Date(created.reservationTime).toLocaleString('en-IN')}`,
      username: getCurrentAdminName()
    });

    onSaved(created.customerName);
    onClose();
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="New Table Reservation" maxWidth="2xl">
      <form onSubmit={handleSubmit} className="space-y-4 py-1">
        {formError && (
          <div className="bg-rose-50 border border-rose-200 text-rose-700 text-xs font-bold rounded-xl px-3 py-2">
            {formError}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">Guest Name *</label>
            <FormInput
              type="text"
              value={customerName}
              onChange={(e) => setCustomerName(e.target.value)}
              placeholder="e.g. Rohan Mehta"

            />
          </div>
          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">Phone Number</label>
            <FormInput
              type="tel"
              value={customerPhone}
              onChange={(e) => setCustomerPhone(e.target.value)}
              placeholder="e.g. 98765 43210"

            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">Date *</label>
            <FormInput
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}

            />
          </div>
          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">Time *</label>
            <FormInput
              type="time"
              value={time}
              onChange={(e) => setTime(e.target.value)}
              mono
            />
          </div>
          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">Guests *</label>
            <FormInput
              type="number"
              min="1"
              value={guestCount}
              onChange={(e) => setGuestCount(e.target.value)}
              mono
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">Preferred Table (optional)</label>
            <FormSelect
              value={tableId}
              onChange={(e) => setTableId(e.target.value)}

            >
              <option value="">No preference — assign at arrival</option>
              {tables.map((t) => (
                <option key={t.id} value={t.id}>Table {t.tableNumber} ({t.capacity} seats, {t.zone})</option>
              ))}
            </FormSelect>
          </div>
          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">Deposit Collected (₹)</label>
            <FormInput
              type="number"
              min="0"
              value={depositAmount}
              onChange={(e) => setDepositAmount(e.target.value)}
              mono
            />
          </div>
        </div>

        <div>
          <label className="block text-xs font-bold text-slate-600 mb-1">Special Requests (optional)</label>
          <input
            type="text"
            value={specialRequests}
            onChange={(e) => setSpecialRequests(e.target.value)}
            placeholder="e.g. Birthday cake, window seating, high chair needed"
            className="w-full bg-jaman-ivory border border-jaman-border rounded-xl px-3 py-2 text-xs font-semibold focus:outline-none focus:border-brand"
          />
        </div>

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary">Confirm Reservation</Button>
        </div>
      </form>
    </Modal>
  );
};
