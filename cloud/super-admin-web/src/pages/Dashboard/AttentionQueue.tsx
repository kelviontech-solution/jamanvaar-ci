import '../Restaurants/restaurants.css';
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError } from '../../api/client';
import { useAuth } from '../../auth/AuthContext';
import type { Device, PlatformTeamUser, RestaurantHealthBoard, StalePendingPayment, SupportTicket } from '../../api/types';
import { Button } from '../../components/ui';

/**
 * Super Admin feature request: the home screen should be led by what needs attention right
 * now -- locked terminals, overdue tickets, stuck payments -- not platform metrics. This
 * already covered support tickets and restaurant health; added locked terminals and stuck
 * payments (merging the two distinct "stuck" signals: paid-but-unfulfilled from the existing
 * /payments/attention, and never-resolved-at-all from the new /payments/stale-pending), plus a
 * bulk action (reassign several tickets at once, reusing the bulk-assign endpoint) instead of
 * only one row at a time.
 */
export function AttentionQueue() {
  const { can }=useAuth();
  const reports=can('reports','read'), support=can('support','read'), devicesArea=can('devices','read'), billing=can('billing','read');
  const canAssign=can('support','write'), canUnlock=can('devices','write');
  const [health,setHealth]=useState<RestaurantHealthBoard>(), [tickets,setTickets]=useState<SupportTicket[]>(),
    [locked,setLocked]=useState<Device[]>(), [stalePayments,setStalePayments]=useState<StalePendingPayment[]>(),
    [unfulfilled,setUnfulfilled]=useState<{id:string;restaurant:{id:string;name:string};amount:number;minutesWaiting:number}[]>(),
    [team,setTeam]=useState<PlatformTeamUser[]>([]),
    [errors,setErrors]=useState<string[]>([]),[busy,setBusy]=useState(false);
  const [selected,setSelected]=useState<Set<string>>(new Set()), [bulkAssignee,setBulkAssignee]=useState(''), [bulkPending,setBulkPending]=useState(false);
  const [unlockingId,setUnlockingId]=useState<string|null>(null);
  const [toast,setToast]=useState<string|null>(null);

  const load=useCallback(async()=>{
    setBusy(true);setErrors([]);setHealth(undefined);setTickets(undefined);setLocked(undefined);setStalePayments(undefined);setUnfulfilled(undefined);
    const results=await Promise.allSettled([
      reports?api.get<RestaurantHealthBoard>('/api/v1/platform/dashboard/restaurant-health'):Promise.resolve(undefined),
      support?api.get<SupportTicket[]>('/api/v1/support-tickets?view=all&limit=50&page=1'):Promise.resolve(undefined),
      devicesArea?api.get<{rows:Device[]}>('/api/v1/devices?locked=true&limit=50&page=1'):Promise.resolve(undefined),
      billing?api.get<{rows:StalePendingPayment[]}>('/api/v1/payments/stale-pending'):Promise.resolve(undefined),
      billing?api.get<{rows:{id:string;restaurant:{id:string;name:string};amount:number;minutesWaiting:number}[]}>('/api/v1/payments/attention'):Promise.resolve(undefined),
      canAssign?api.get<PlatformTeamUser[]>('/api/v1/platform-users'):Promise.resolve(undefined)
    ]);
    const failures:string[]=[];
    if(results[0].status==='fulfilled')setHealth(results[0].value);else failures.push('Restaurant health is unavailable.');
    if(results[1].status==='fulfilled')setTickets(results[1].value);else failures.push('Support tasks are unavailable.');
    if(results[2].status==='fulfilled')setLocked(results[2].value?.rows);else failures.push('Locked terminals are unavailable.');
    if(results[3].status==='fulfilled')setStalePayments(results[3].value?.rows);else failures.push('Stuck payments are unavailable.');
    if(results[4].status==='fulfilled')setUnfulfilled(results[4].value?.rows);else failures.push('Unfulfilled payments are unavailable.');
    if(results[5].status==='fulfilled')setTeam(results[5].value??[]);
    setErrors(failures);setBusy(false);
  },[reports,support,devicesArea,billing,canAssign]);
  useEffect(()=>{void load();},[load]);

  const showToast=(msg:string)=>{setToast(msg);setTimeout(()=>setToast(null),3500);};
  const open=(tickets??[]).filter(t=>!['RESOLVED','CLOSED'].includes(t.status)).sort((a,b)=>{
    const late=(t:SupportTicket)=>Date.parse(t.slaDueAt)<Date.now()?0:1;
    return late(a)-late(b)||Date.parse(a.slaDueAt)-Date.parse(b.slaDueAt);
  });
  const unhealthy=(health?.restaurants??[]).filter(r=>r.tone!=='healthy').sort((a,b)=>a.score-b.score);
  const lockedRows=locked??[];
  const stuck=[...(stalePayments??[]).map(p=>({id:p.id,restaurant:p.restaurant,amount:p.amount,age:`${p.hoursWaiting}h, never resolved`})),
    ...(unfulfilled??[]).map(p=>({id:p.id,restaurant:p.restaurant,amount:p.amount,age:`${p.minutesWaiting}m, paid but no token issued`}))];

  function toggleSelected(id:string){setSelected(prev=>{const next=new Set(prev);if(next.has(id))next.delete(id);else next.add(id);return next;});}
  async function handleBulkAssign(){
    if(selected.size===0||!bulkAssignee)return;
    setBulkPending(true);
    try{
      const res=await api.post<{updated:number;failed:Array<{id:string;error:string}>}>('/api/v1/support-tickets/bulk-assign',{ticketIds:[...selected],assignedToId:bulkAssignee});
      showToast(res.failed.length===0?`Reassigned ${res.updated} ticket${res.updated===1?'':'s'}`:`Reassigned ${res.updated}, failed for ${res.failed.length}`);
      setSelected(new Set());setBulkAssignee('');
      void load();
    }catch(err){showToast(err instanceof ApiError?err.message:'Bulk assign failed');}
    finally{setBulkPending(false);}
  }
  async function handleUnlock(id:string){
    setUnlockingId(id);
    try{await api.post(`/api/v1/devices/${id}/unlock`,{});showToast('Terminal unlocked');void load();}
    catch(err){showToast(err instanceof ApiError?err.message:'Unlock failed');}
    finally{setUnlockingId(null);}
  }

  return <section className="attention-workspace" aria-label="What needs attention">
    <div className="workflow-actions"><div><h2>What needs attention</h2><p>Resolve service problems and finish customer setup before reviewing platform metrics.</p></div><Button variant="ghost" disabled={busy} onClick={()=>void load()}>Refresh attention</Button></div>
    {toast&&<p role="status">{toast}</p>}
    {busy&&<p role="status">Checking restaurant health, support work, locked terminals and payments…</p>}
    {errors.map(message=><p role="alert" key={message}>{message} Use Refresh attention to retry.</p>)}

    {lockedRows.length>0&&<><h3>Locked terminals ({lockedRows.length})</h3><div style={{overflowX:'auto'}}><table className="data-table"><thead><tr><th>Restaurant</th><th>Terminal</th><th>Reason</th><th>Action</th></tr></thead><tbody>{lockedRows.slice(0,6).map(d=><tr key={d.id}><td>{d.restaurant?.name||'Unknown'}</td><td>{d.name||d.type}</td><td>{d.lockReason||'—'}</td><td><Button size="sm" variant="ghost" disabled={unlockingId===d.id||!canUnlock} title={canUnlock?undefined:"You don't have permission to unlock terminals"} onClick={()=>void handleUnlock(d.id)}>{unlockingId===d.id?'Unlocking…':'Unlock'}</Button></td></tr>)}</tbody></table></div></>}

    {stuck.length>0&&<><h3>Stuck payments ({stuck.length})</h3><div style={{overflowX:'auto'}}><table className="data-table"><thead><tr><th>Restaurant</th><th>Amount</th><th>Stuck for</th><th>Action</th></tr></thead><tbody>{stuck.slice(0,6).map(p=><tr key={p.id}><td>{p.restaurant.name}</td><td>₹{(p.amount/100).toLocaleString('en-IN')}</td><td>{p.age}</td><td><Link className="btn btn-ghost" to="/platform-payments">Review</Link></td></tr>)}</tbody></table></div></>}

    {open.length>0&&<><h3>Support work</h3>
      {canAssign&&selected.size>0&&<div className="workflow-actions"><strong>{selected.size} selected</strong>
        <select value={bulkAssignee} onChange={e=>setBulkAssignee(e.target.value)} aria-label="Assign selected tickets to">
          <option value="">Assign to…</option>
          {team.filter(u=>u.status==='ACTIVE').map(u=><option key={u.id} value={u.id}>{u.fullName}</option>)}
        </select>
        <Button size="sm" variant="accent" disabled={bulkPending||!bulkAssignee} onClick={()=>void handleBulkAssign()}>{bulkPending?'Assigning…':`Assign ${selected.size}`}</Button>
        <Button size="sm" variant="ghost" onClick={()=>setSelected(new Set())}>Clear selection</Button>
      </div>}
      <div style={{overflowX:'auto'}}><table className="data-table"><thead><tr>{canAssign&&<th style={{width:28}}><input type="checkbox" aria-label="Select all" checked={open.slice(0,6).every(t=>selected.has(t.id))} onChange={()=>setSelected(prev=>{const pageIds=open.slice(0,6).map(t=>t.id);const all=pageIds.every(id=>prev.has(id));return all?new Set([...prev].filter(id=>!pageIds.includes(id))):new Set([...prev,...pageIds]);})} /></th>}<th>Restaurant</th><th>Problem</th><th>Responsible person</th><th>Next action</th></tr></thead><tbody>{open.slice(0,6).map(t=><tr key={t.id}>{canAssign&&<td><input type="checkbox" aria-label={`Select ${t.subject}`} checked={selected.has(t.id)} onChange={()=>toggleSelected(t.id)} /></td>}<td>{t.restaurant?.name||'Platform'}</td><td>{t.subject}<div>{t.priority} · {Date.parse(t.slaDueAt)<Date.now()?'Overdue':'Due '+new Date(t.slaDueAt).toLocaleString('en-IN')}</div></td><td>{t.assignedTo?.fullName||'Unassigned'}</td><td><Link className="btn btn-ghost" to={`/tickets?open=${t.id}`}>Open task & assign</Link></td></tr>)}</tbody></table></div></>}
    {unhealthy.length>0&&<><h3>Restaurants to review</h3><div className="workflow-task-grid">{unhealthy.slice(0,6).map(r=><article key={r.restaurantId}><strong>{r.name}</strong><p>{r.reasons.join(' · ')}</p><Link className="btn btn-ghost" to={`/restaurants/${r.restaurantId}`}>Review restaurant & next setup task</Link></article>)}</div></>}
    {!busy&&!errors.length&&health&&(!support||tickets)&&!open.length&&!unhealthy.length&&!lockedRows.length&&!stuck.length&&<p>No issues in the current health, terminal, payment or loaded support results.</p>}
    <div className="workflow-actions">{reports&&<Link className="btn btn-ghost" to="/restaurant-health">All restaurant health results</Link>}{support&&<Link className="btn btn-ghost" to="/tickets">All support tasks</Link>}{devicesArea&&<Link className="btn btn-ghost" to="/devices">All devices</Link>}{billing&&<Link className="btn btn-ghost" to="/platform-payments">All payments</Link>}<Link className="btn btn-ghost" to="/restaurants">Continue restaurant setup</Link></div>
    <p className="muted">Support preview uses the first 50 returned tickets, showing up to six unresolved tasks; terminals and payments each show up to six. Open the "All" links for the complete queues. Health signals and ticket ownership remain separate.</p>
  </section>;
}
