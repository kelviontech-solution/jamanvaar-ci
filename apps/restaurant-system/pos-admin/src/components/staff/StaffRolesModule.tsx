import React, { useState } from 'react';
import { User, StaffShiftSchedule, AttendanceStatus, DeliveryRider } from '@jamanvaar/types';
import { StaffRepository, StaffScheduleRepository, RiderRepository } from '@jamanvaar/database';
import { formatRestaurantDate } from '@jamanvaar/utils';
import { syncStaffUsers, pendingStaffChanges } from '@jamanvaar/sync';
import { Plus, Edit2, Trash2, Calendar, Clock, LogIn, LogOut, Bike } from 'lucide-react';
import { ScheduleShiftModal } from './ScheduleShiftModal';
import { RiderModal } from './RiderModal';
import { useConfirm } from '@jamanvaar/ui';

interface StaffRolesModuleProps {
  users: User[];
  onOpenStaffModal: (usr?: User | null) => void;
  showToast: (msg: string) => void;
  onRequestConfirm?: (dialog: {
    isOpen: boolean;
    title: string;
    message: string;
    confirmText: string;
    isDanger: boolean;
    onConfirm: () => void;
  }) => void;
}

export const StaffRolesModule: React.FC<StaffRolesModuleProps> = ({
  users: allUsers,
  onOpenStaffModal,
  showToast,
  onRequestConfirm
}) => {
  const { confirm, confirmDialog } = useConfirm();
  // B2-013: was `new Date().toISOString().slice(0, 10)` — the UTC calendar date, a day behind
  // for a restaurant in India from midnight until 05:30 IST, exactly when a late-night restaurant
  // opens the next day's roster. Same Asia/Kolkata-via-Intl approach already used for business days.
  const todayKey = formatRestaurantDate(new Date(), 'ISO_DATE');
  const [selectedDate, setSelectedDate] = useState(todayKey);
  const [isShiftModalOpen, setIsShiftModalOpen] = useState(false);
  const [shiftToEdit, setShiftToEdit] = useState<StaffShiftSchedule | null>(null);
  const [isRiderModalOpen, setIsRiderModalOpen] = useState(false);
  const [riderToEdit, setRiderToEdit] = useState<DeliveryRider | null>(null);
  const [, setTick] = useState(0);
  const refresh = () => setTick((t) => t + 1);
  const users = allUsers.filter(user => user.isActive !== false);
  const removeStaff = async (usr: User) => {
    if (!StaffRepository.deleteUser(usr.id)) { showToast('Staff account was not found. Please refresh the list.'); return; }
    refresh();
    showToast(`Staff access removed: ${usr.fullName}. Synchronizing devices…`);
    try {
      await syncStaffUsers({ push: true });
      showToast(pendingStaffChanges() ? `Staff removed locally; access revocation is pending synchronization. Keep this admin connected.` : `Staff access removed and synchronized: ${usr.fullName}`);
    } catch { showToast('Staff removed locally; reconnect this admin to synchronize access revocation.'); }
  };

  const schedulesForDay = StaffScheduleRepository.getSchedules().filter((s) => s.date === selectedDate);
  const attendanceForDay = StaffScheduleRepository.getAttendanceForDate(selectedDate);
  const riders = RiderRepository.getAllRiders();

  const handleDeleteRider = async (rider: DeliveryRider) => {
    if (!(await confirm({ title: 'Remove rider?', message: `"${rider.name}" will be removed from the delivery roster.`, confirmLabel: 'Remove', tone: 'danger' }))) return;
    RiderRepository.deleteRider(rider.id);
    refresh();
    showToast(`Removed rider: ${rider.name}`);
  };

  const toggleRiderActive = (rider: DeliveryRider) => {
    RiderRepository.updateRider(rider.id, { isActive: !rider.isActive });
    refresh();
  };

  const attendanceStatusFor = (userId: string): AttendanceStatus | null => {
    const rec = attendanceForDay.find((a) => a.userId === userId);
    return rec?.status || null;
  };

  const handleDeleteShift = async (shift: StaffShiftSchedule) => {
    if (!(await confirm({ title: 'Remove shift?', message: `${shift.userName}'s shift on ${shift.date} will be removed.`, confirmLabel: 'Remove shift', tone: 'danger' }))) return;
    StaffScheduleRepository.deleteSchedule(shift.id);
    refresh();
    showToast('Shift removed');
  };

  const handleClockIn = (usr: User) => {
    StaffScheduleRepository.clockIn(usr.id, usr.fullName);
    refresh();
    showToast(`${usr.fullName} clocked in`);
  };

  const handleClockOut = (usr: User) => {
    StaffScheduleRepository.clockOut(usr.id, usr.fullName);
    refresh();
    showToast(`${usr.fullName} clocked out`);
  };

  const handleMarkAttendance = (usr: User, status: AttendanceStatus) => {
    StaffScheduleRepository.markAttendance(usr.id, usr.fullName, selectedDate, status);
    refresh();
    showToast(`${usr.fullName} marked ${status.replace('_', ' ').toLowerCase()}`);
  };

  const isOwnerOrManager = (u: User) => u.roleId === 'role-super-admin' || u.roleId === 'role-manager';

  const handleDeleteStaff = (usr: User) => {
    if (isOwnerOrManager(usr) && users.filter(isOwnerOrManager).length <= 1) {
      showToast('Cannot remove the last owner/manager — add another manager first, so someone can always administer this restaurant.');
      return;
    }
    if (onRequestConfirm) {
      onRequestConfirm({
        isOpen: true,
        title: 'Remove Staff Account',
        message: `Are you sure you want to deactivate and remove staff access for "${usr.fullName}"?`,
        confirmText: 'Remove Staff',
        isDanger: true,
        onConfirm: () => { void removeStaff(usr); }
      });
    } else {
      if (window.confirm(`Remove staff access for "${usr.fullName}"?`)) {
        void removeStaff(usr);
      }
    }
  };

  return (
    <>
    <div className="space-y-6 max-w-7xl mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl sm:text-3xl font-bold text-jaman-navy tracking-tight">
              Team & Permissions
            </h1>
            <span className="bg-emerald-50 text-emerald-800 font-bold text-[11px] px-2.5 py-0.5 rounded-full border border-emerald-200/70">
              SECURE PERMISSIONS
            </span>
          </div>
          <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
            Manage owner PINs, cashier logins, manager overrides, and kitchen credentials.
          </p>
        </div>
        <button
          onClick={() => onOpenStaffModal(null)}
          className="px-3.5 py-2 rounded-xl bg-brand hover:bg-brand-hover active:bg-brand-press text-white font-bold text-xs flex items-center gap-1.5 shadow-2xs transition-all active:scale-95 cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          <span>Add Employee</span>
        </button>
      </div>

      {/* Staff Summary Row */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="bg-white p-4 rounded-2xl border border-jaman-border shadow-2xs space-y-1">
          <span className="text-[11px] font-bold uppercase text-slate-500">TOTAL TEAM</span>
          <div className="text-2xl font-bold text-jaman-navy tabular-nums">{users.length} Active</div>
          <span className="text-[11px] text-slate-500 font-medium">Registered Staff Accounts</span>
        </div>
        <div className="bg-white p-4 rounded-2xl border border-jaman-border shadow-2xs space-y-1">
          <span className="text-[11px] font-bold uppercase text-slate-500">OWNERS & MANAGERS</span>
          <div className="text-2xl font-bold text-jaman-navy font-mono">
            {users.filter((u) => u.roleId === 'role-super-admin' || u.roleId === 'role-manager').length}
          </div>
          <span className="text-[11px] text-slate-500 font-medium">Full System Authority</span>
        </div>
        <div className="bg-white p-4 rounded-2xl border border-jaman-border shadow-2xs space-y-1">
          <span className="text-[11px] font-bold uppercase text-slate-500">CASHIERS</span>
          <div className="text-2xl font-bold text-jaman-navy font-mono">
            {users.filter((u) => u.roleId === 'role-cashier').length}
          </div>
          <span className="text-[11px] text-slate-500 font-medium">POS Register Terminal</span>
        </div>
        <div className="bg-white p-4 rounded-2xl border border-jaman-border shadow-2xs space-y-1">
          <span className="text-[11px] font-bold uppercase text-slate-500">CAPTAINS & SERVICE</span>
          <div className="text-2xl font-bold text-jaman-navy font-mono">
            {users.filter((u) => u.roleId === 'role-captain').length}
          </div>
          <span className="text-[11px] text-slate-500 font-medium">Floor Order Taking</span>
        </div>
      </div>

      {users.length === 0 && (
        <div className="p-8 text-center bg-white rounded-2xl border border-dashed border-jaman-border">
          <p className="text-sm font-bold text-jaman-navy">No staff yet.</p>
          <p className="text-xs text-slate-500 mt-1">
            Add your first employee — creating one issues a working PIN for POS, Captain, KDS and Kiosk.
          </p>
        </div>
      )}

      {/* Staff Cards Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-4">
        {users.map((usr: User) => (
          <div
            key={usr.id}
            className="p-5 bg-white rounded-2xl border border-jaman-border shadow-2xs space-y-3 hover:shadow-xs transition-all"
          >
            <div className="flex items-center justify-between">
              <div className="w-10 h-10 rounded-xl bg-brand/[0.07] text-brand flex items-center justify-center font-bold text-sm border border-brand/30">
                {usr.fullName[0]}
              </div>
              <span className="bg-jaman-cream text-jaman-navy font-bold text-[11px] px-2.5 py-1 rounded-lg uppercase tracking-wider border border-jaman-border">
                {StaffRepository.getRoleName(usr.roleId)}
              </span>
            </div>

            <div>
              <h4 className="font-bold text-sm text-jaman-navy">{usr.fullName}</h4>
              <span className="text-xs text-slate-500 font-medium">
                @{usr.username}{usr.phone ? ` • ${usr.phone}` : ''}
              </span>
            </div>

            <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-xs">
              <span className="inline-flex items-center gap-1.5 text-emerald-800 font-bold text-[11px]">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                ACTIVE
              </span>
              <div className="flex items-center gap-1">
                <button
                  onClick={() => onOpenStaffModal(usr)}
                  className="min-w-11 min-h-11 p-2 text-brand hover:bg-brand/[0.07] rounded-lg transition-colors cursor-pointer"
                  title="Edit Staff"
                >
                  <Edit2 className="w-3.5 h-3.5" />
                </button>
                <button
                  onClick={() => handleDeleteStaff(usr)}
                  className="min-w-11 min-h-11 p-2 text-rose-600 hover:bg-rose-50 rounded-lg transition-colors cursor-pointer"
                  title="Delete Staff"
                  aria-label={`Remove staff ${usr.fullName}`}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>
        ))}
      </div>

      {/* Schedule & Attendance — previously nonexistent: StaffRepository only
          managed login accounts, with no concept of a work roster or whether
          someone actually showed up. */}
      <div className="bg-white rounded-2xl border border-jaman-border overflow-hidden shadow-2xs">
        <div className="p-4 bg-jaman-cream border-b border-jaman-border flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Calendar className="w-4 h-4 text-slate-500" />
            <span className="font-bold text-sm text-jaman-navy">Schedule & Attendance</span>
          </div>
          <div className="flex items-center gap-2">
            <input
              type="date"
              aria-label="Schedule date"
              value={selectedDate}
              onChange={(e) => setSelectedDate(e.target.value)}
              className="min-h-9 bg-white border border-jaman-border rounded-xl px-3 py-1.5 text-xs font-bold text-jaman-navy focus:outline-none focus:border-brand"
            />
            <button
              onClick={() => { setShiftToEdit(null); setIsShiftModalOpen(true); }}
              className="min-h-9 px-3 py-1.5 rounded-xl bg-brand hover:bg-brand-hover active:bg-brand-press text-white text-xs font-bold flex items-center gap-1.5 shadow-xs cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Schedule Shift</span>
            </button>
          </div>
        </div>

        <div className="p-4 grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Shifts scheduled for the selected day */}
          <div className="space-y-2">
            <h4 className="text-[11px] font-bold uppercase text-slate-500 tracking-wider">
              Shifts on {new Date(selectedDate).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' })}
            </h4>
            {schedulesForDay.length === 0 ? (
              <div className="p-4 bg-jaman-cream rounded-xl text-center text-xs text-slate-500">
                No shifts scheduled for this day.
              </div>
            ) : (
              <div className="space-y-1.5">
                {schedulesForDay.map((shift) => (
                  <div key={shift.id} className="p-2.5 bg-jaman-cream border border-jaman-border rounded-xl flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <Clock className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                      <div className="min-w-0">
                        <div className="font-bold text-xs text-jaman-navy truncate">{shift.userName}</div>
                        <div className="text-[11px] text-slate-500 font-mono">
                          {shift.startTime}–{shift.endTime}{shift.roleLabel ? ` · ${shift.roleLabel}` : ''}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        onClick={() => { setShiftToEdit(shift); setIsShiftModalOpen(true); }}
                        className="min-w-11 min-h-11 p-2 hover:bg-white rounded-lg text-slate-500 hover:text-brand cursor-pointer"
                      >
                        <Edit2 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        onClick={() => handleDeleteShift(shift)}
                        className="min-w-11 min-h-11 p-2 hover:bg-rose-50 rounded-lg text-slate-500 hover:text-rose-600 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Attendance for the selected day */}
          <div className="space-y-2">
            <h4 className="text-[11px] font-bold uppercase text-slate-500 tracking-wider">Attendance</h4>
            <div className="space-y-1.5">
              {users.map((usr) => {
                const status = attendanceStatusFor(usr.id);
                const attRecord = attendanceForDay.find((a) => a.userId === usr.id);
                return (
                  <div key={usr.id} className="p-2.5 bg-jaman-cream border border-jaman-border rounded-xl flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-bold text-xs text-jaman-navy truncate">{usr.fullName}</div>
                      <div className="text-[11px] text-slate-500">
                        {attRecord?.clockInAt
                          ? `In ${new Date(attRecord.clockInAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}${attRecord.clockOutAt ? ` · Out ${new Date(attRecord.clockOutAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}` : ''}`
                          : 'Not clocked in'}
                      </div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      {selectedDate === todayKey && (
                        <>
                          <button
                            onClick={() => handleClockIn(usr)}
                            title="Clock In"
                            className="min-w-11 min-h-11 p-2 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 cursor-pointer"
                          >
                            <LogIn className="w-3.5 h-3.5" />
                          </button>
                          <button
                            onClick={() => handleClockOut(usr)}
                            title="Clock Out"
                            className="min-w-11 min-h-11 p-2 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-600 border border-slate-200 cursor-pointer"
                          >
                            <LogOut className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                      <select
                        value={status || ''}
                        onChange={(e) => handleMarkAttendance(usr, e.target.value as AttendanceStatus)}
                        aria-label={`Mark attendance for ${usr.fullName}`} className="min-h-9 bg-white border border-jaman-border rounded-lg px-2 py-1 text-xs font-bold cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
                      >
                        <option value="" disabled>Mark…</option>
                        <option value="PRESENT">Present</option>
                        <option value="LATE">Late</option>
                        <option value="ABSENT">Absent</option>
                        <option value="ON_LEAVE">On Leave</option>
                      </select>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* Delivery Riders — previously a DELIVERY order had an orderType and
          nothing else: no roster, no assignment, no dispatch tracking. */}
      <div className="bg-white rounded-2xl border border-jaman-border overflow-hidden shadow-2xs">
        <div className="p-4 bg-jaman-cream border-b border-jaman-border flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Bike className="w-4 h-4 text-slate-500" />
            <span className="font-bold text-sm text-jaman-navy">Delivery Riders ({riders.length})</span>
          </div>
          <button
            onClick={() => { setRiderToEdit(null); setIsRiderModalOpen(true); }}
            className="min-h-9 px-3 py-1.5 rounded-xl bg-brand hover:bg-brand-hover active:bg-brand-press text-white text-xs font-bold flex items-center gap-1.5 shadow-xs cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add Rider</span>
          </button>
        </div>
        {riders.length === 0 ? (
          <div className="py-10 text-center px-4">
            <p className="text-xs text-slate-500">No riders on the roster yet. Add one to assign deliveries to a real person instead of leaving delivery orders untracked.</p>
          </div>
        ) : (
          <div className="p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {riders.map((rider) => (
              <div key={rider.id} className="p-3 bg-jaman-cream border border-jaman-border rounded-xl flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-bold text-xs text-jaman-navy truncate">{rider.name}</div>
                  <div className="text-[11px] text-slate-500">{rider.phone} · {rider.vehicleType.replace('_', ' ')}{rider.vehicleNumber ? ` · ${rider.vehicleNumber}` : ''}</div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    onClick={() => toggleRiderActive(rider)}
                    className={`px-2 py-1 rounded-lg text-[11px] font-bold cursor-pointer ${rider.isActive ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-slate-100 text-slate-500 border border-slate-200'}`}
                  >
                    {rider.isActive ? 'Active' : 'Inactive'}
                  </button>
                  <button type="button" aria-label={`Edit rider ${rider.name}`} onClick={() => { setRiderToEdit(rider); setIsRiderModalOpen(true); }} className="min-w-11 min-h-11 p-2 hover:bg-white rounded-lg text-slate-500 hover:text-brand cursor-pointer">
                    <Edit2 className="w-3.5 h-3.5" />
                  </button>
                  <button type="button" aria-label={`Remove rider ${rider.name}`} onClick={() => handleDeleteRider(rider)} className="min-w-11 min-h-11 p-2 hover:bg-rose-50 rounded-lg text-slate-500 hover:text-rose-600 cursor-pointer">
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <ScheduleShiftModal
        isOpen={isShiftModalOpen}
        onClose={() => setIsShiftModalOpen(false)}
        users={users}
        shiftToEdit={shiftToEdit}
        defaultDate={selectedDate}
        onSaved={() => { refresh(); showToast(shiftToEdit ? 'Shift updated' : 'Shift scheduled'); }}
      />

      <RiderModal
        isOpen={isRiderModalOpen}
        onClose={() => setIsRiderModalOpen(false)}
        riderToEdit={riderToEdit}
        onSaved={() => { refresh(); showToast(riderToEdit ? 'Rider updated' : 'Rider added'); }}
      />
    </div>
    {confirmDialog}
    </>
  );
};
