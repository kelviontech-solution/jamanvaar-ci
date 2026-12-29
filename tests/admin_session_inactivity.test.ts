// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ADMIN_SESSION_IDLE_MS, SessionPersistence } from '../packages/business/src/session_persistence';
const user={userId:'synthetic-owner',fullName:'Owner',roleId:'role-admin',restaurantId:'synthetic-restaurant'};
describe('Restaurant Admin seven-day inactivity without changing staff terminal rules',()=>{
  beforeEach(()=>{localStorage.clear();vi.useFakeTimers();vi.setSystemTime(new Date('2026-12-28T10:00:00Z'));});
  afterEach(()=>vi.useRealTimers());
  it('restores Admin after the old 24-hour limit when used within seven days',()=>{SessionPersistence.save('admin',user);vi.advanceTimersByTime(2*86400000);expect(SessionPersistence.load('admin')?.userId).toBe(user.userId);});
  it('expires exactly after seven days without activity',()=>{SessionPersistence.save('admin',user);vi.advanceTimersByTime(ADMIN_SESSION_IDLE_MS);expect(SessionPersistence.load('admin')).toBeNull();});
  it('real activity extends Admin inactivity beyond the original seven days',()=>{SessionPersistence.save('admin',user);vi.advanceTimersByTime(6*86400000);SessionPersistence.touch('admin');vi.advanceTimersByTime(6*86400000);expect(SessionPersistence.load('admin')).not.toBeNull();});
  it('touching an expired Admin session cannot resurrect it',()=>{SessionPersistence.save('admin',user);vi.advanceTimersByTime(ADMIN_SESSION_IDLE_MS);SessionPersistence.touch('admin');expect(SessionPersistence.load('admin')).toBeNull();});
  it('reading from background polling does not extend Admin inactivity',()=>{SessionPersistence.save('admin',user);for(let day=0;day<7;day++){SessionPersistence.load('admin');vi.advanceTimersByTime(86400000);}expect(SessionPersistence.load('admin')).toBeNull();});
  it('keeps the existing two-hour POS staff idle lock',()=>{SessionPersistence.save('pos',user);vi.advanceTimersByTime(2*3600000+1);expect(SessionPersistence.load('pos')).toBeNull();});
  it('keeps an actively used KDS staff session rather than applying Admin policy',()=>{SessionPersistence.save('kds',user);for(let hour=0;hour<30;hour++){vi.advanceTimersByTime(3600000);SessionPersistence.touch('kds');}expect(SessionPersistence.load('kds')).not.toBeNull();});
});
