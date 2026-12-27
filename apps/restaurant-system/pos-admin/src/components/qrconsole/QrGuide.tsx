import { requestQrLeave } from './useQrUnsavedChanges';
import { useState, useEffect, type ReactNode } from 'react';
import { ArrowRight, Globe, Utensils, BookOpen, ShoppingBag } from 'lucide-react';
import { QR_PAGES, type QrTab } from './qrNavigation';
import './qr-guide.css';
import { qrApi } from '../../cloud/cloudClient';
import { QrAdminApi } from '../../cloud/qrAdminClient';
import { useQrScope } from './QrScope';

export const taskGroups: QrTab[][] = [
  ['TABLES','DESIGN','PRINTPACK'],
  ['RESTAURANT_PAGE','WEBSITE_QR'],
  ['MENU','ONBOARDING','BRAND'],
  ['PAYMENTS','ACCEPTANCE','RECONCILIATION','RECEIPTS'],
  ['ANALYTICS','PERFORMANCE'],
  ['SETTINGS','RULES','PICKUP'],
  ['ORDERS','CALENDAR','RESERVATIONS','OPERATIONS'],
];
type Props = { navigate: (tab: QrTab) => void };
export function RelatedTasks({tab,navigate}: Props & {tab:QrTab}) {
  const group = taskGroups.find(items => items.includes(tab)) ?? [];
  return <nav className="qg-links" aria-label="Related tasks">
    <button onClick={() => navigate('SETUP')}>Setup guide</button>
    {group.map(id => <button key={id} aria-current={id === tab ? 'page' : undefined}
      onClick={() => navigate(id)}>{QR_PAGES.find(item => item.id === id)?.label}</button>)}
  </nav>;
}
type Path = {title:string; hint:string; icon:typeof Globe; steps:[QrTab,string,string][]};
const menu: Path['steps'][number] = ['MENU','Check the guest menu','Review existing dishes, prices and availability. Publish any changes guests should see.'];
const payment: Path['steps'][number] = ['PAYMENTS','Choose how guests pay','Allow cash or connect online payments. Check the method before taking orders.'];
const paths: Path[] = [
  {title:'Table ordering',hint:'One code per dining table',icon:Utensils,steps:[
    menu, payment,
    ['RULES','Set service hours','Check when guests can order and how long preparation takes.'],
    ['TABLES','Connect tables','Use existing tables or add missing ones. Select the tables that need codes and generate them.'],
    ['DESIGN','Style the cards','Check the restaurant name and table number on the card.'],
    ['TABLES','Scan before printing','Open View QR and scan with a phone. Check the table and prices. Orders submitted here are real.'],
    ['PRINTPACK','Print the cards','Place each printed card on its matching table.'],
  ]},
  {title:'Menu QR',hint:'A shared code without a table',icon:BookOpen,steps:[
    menu,['BRAND','Preview the menu','Choose the colours and logo guests see.'],
    ['TABLES','Create a menu QR','Choose Create menu QR for your branch. This code has no fixed table. Ordering depends on your branch settings.'],
  ]},
  {title:'Website',hint:'Entrance signs and social media',icon:Globe,steps:[
    ['RESTAURANT_PAGE','Review restaurant details','Choose a branch, check its name, address and hours, then add photos and contact details. Preview the website on mobile before publishing.'],
    ['WEBSITE_QR','Share the published page','Check the branch and open the guest website. Save your poster design and download the QR.'],
    ['RESERVATIONS','Review table requests','If you offer reservations, check here for requests from your website.'],
  ]},
  {title:'Pickup',hint:'Orders collected at the counter',icon:ShoppingBag,steps:[
    menu, payment,['RULES','Review takeaway service','Confirm your branch offers takeaway and check opening hours.'],
    ['PICKUP','Set collection times','Choose when guests can collect orders and how many you can prepare.'],
    ['CALENDAR','Manage pickups','Review the pickup calendar and confirm handovers.'],
  ]},
];
type Menu = Awaited<ReturnType<typeof QrAdminApi.menuPreview>>;
type Settings = Awaited<ReturnType<typeof QrAdminApi.settings>>;
type Access = {capabilities:{code:string;enabled:boolean}[]};

export function PracticeOrder({menu,branch,settings}:{menu:Menu;branch:string;settings?:Settings}) {
  const [cart,setCart] = useState<Record<string,number>>({});
  const [stage,setStage] = useState<'menu'|'review'|'counter'|'kitchen'|'ready'|'done'>('menu');
  const [search,setSearch] = useState('');
  const selected = menu.items.filter(item=>cart[item.id]>0);
  const count = selected.reduce((n,item)=>n+cart[item.id],0);
  const shown = stage==='menu' ? menu.items.filter(item=>item.name.toLowerCase().includes(search.trim().toLowerCase())) : selected;
  return <div className="qg-practice">
    <strong>Practice order &middot; {branch}</strong>
    <p>Try the menu without charging a customer, changing stock or sending a ticket to staff. Prices, taxes and payments are checked only in live checkout.</p>
    {['counter','kitchen','ready'].includes(stage) ? <section className="qg-ticket" aria-live="polite">
      <small>TRAINING ONLY &middot; SAMPLE #01</small>
      <h3>{stage==='counter'?'Counter review':stage==='kitchen'?'Kitchen ticket':'Ready for collection'}</h3>
      {selected.map(item=><div key={item.id}>{cart[item.id]} &times; {item.name}</div>)}
      {stage==='counter' && <p>{settings?.autoAccept?'This branch sends accepted orders straight to the kitchen.':'Compare the guest order with the counter ticket before accepting.'}</p>}
      {stage==='kitchen' && <p>Check each dish and quantity on the kitchen screen. Mark the order ready after preparation.</p>}
      {stage==='ready' && <p>Confirm the table or pickup number before handing over the food. Completing service does not settle a bill.</p>}
      <button className="qg-primary" onClick={()=>setStage(stage==='counter'?'kitchen':stage==='kitchen'?'ready':'done')}>
        {stage==='counter'?'Simulate kitchen handoff':stage==='kitchen'?'Mark practice ticket ready':'Complete practice service'}
      </button>
      <button onClick={()=>setStage('review')}>Review cart</button>
    </section> : stage==='done' ? <div role="status">
      <h3>Practice complete</h3><p>{count} items reviewed. No order was placed. POS delivery and kitchen printing still need a separate check.</p>
      <button onClick={()=>{setCart({});setSearch('');setStage('menu');}}>Start again</button>
    </div> : <>
      {stage==='menu' && <input type="search" placeholder="Find a dish" aria-label="Find a practice dish" value={search} onChange={e=>setSearch(e.target.value)}/>}
      <div className="qg-dishes">
        {!shown.length && <p>No matching dishes. Try a different name.</p>}
        {shown.map(item=><div key={item.id}>
          <span>{item.name}</span>
          <button disabled={!cart[item.id]} aria-label={'Remove '+item.name} onClick={()=>setCart(v=>({...v,[item.id]:Math.max(0,(v[item.id]||0)-1)}))}>-</button>
          <b>{cart[item.id]||0}</b>
          <button aria-label={'Add '+item.name} onClick={()=>setCart(v=>({...v,[item.id]:(v[item.id]||0)+1}))}>+</button>
        </div>)}
      </div>
      {stage==='review' && <button onClick={()=>setStage('menu')}>Edit cart</button>}
      <button className="qg-primary" disabled={!count} onClick={()=>setStage(stage==='menu'?'review':'counter')}>
        {stage==='menu'?'Review practice cart':'Confirm practice order'} ({count})
      </button>
    </>}
  </div>;
}

type OpenTask = (tab:QrTab,scope?:string)=>void;
type WizardProps = Props & {renderTask?:(tab:QrTab,open:OpenTask)=>ReactNode};
export function QrGuide({navigate,renderTask}: WizardProps) {
  const [current,setCurrent]=useState(-1);
  const [extra,setExtra]=useState<QrTab>();
  const [revision,refresh]=useState(0);
  const [previewOpen,togglePreview]=useState(false);

  const scope=useQrScope();
  const [chosen,setChosen]=useState<number[]>(()=>{
    const value=new URLSearchParams(location.search).get('guide');
    return value===null ? [0] : paths.map((_,i)=>i).filter(i=>value.split(',').includes(String(i)));
  });
  const [preview,setPreview]=useState<Menu>();
  const [settings,setSettings]=useState<Settings>();
  const [access,setAccess]=useState<Access>();
  const [retry,setRetry]=useState(0);
  const [busy,setBusy]=useState(true);
  const [failed,setFailed]=useState(false);
  useEffect(()=>{
    let current=true;
    setBusy(true);
    const branch=scope.branchId||undefined;
    Promise.allSettled([QrAdminApi.menuPreview(branch),QrAdminApi.settings(branch),qrApi<Access>('/api/v1/restaurant/qr/advanced')]).then(([m,s,a])=>{
      if(!current)return;
      setPreview(m.status==='fulfilled'?m.value:undefined);
      setSettings(s.status==='fulfilled'?s.value:undefined);
      setAccess(a.status==='fulfilled'?a.value:undefined);
      setFailed([m,s,a].some(r=>r.status==='rejected'));
      setBusy(false);
    });
    return ()=>{current=false;};
  },[scope.branchId,retry]);
  useEffect(()=>{
    if(!revision)return;
    let live=true;
    const id=scope.branchId||undefined;
    QrAdminApi.menuPreview(id).then(m=>{if(live)setPreview(m);}).catch(()=>{if(live)setPreview(undefined);});
    QrAdminApi.settings(id).then(v=>{if(live)setSettings(v);}).catch(()=>{if(live)setSettings(undefined);});
    return ()=>{live=false;};
  },[revision,scope.branchId]);
  const allowed=(i:number)=>{
    const code=['','','QR_RESTAURANT_PAGE','QR_SCHEDULED_PICKUP'][i];
    return !code || !access || access.capabilities.some(c=>c.code===code && c.enabled);
  };
  const active=chosen.filter(allowed);
  const selected=paths.filter((_,i)=>active.includes(i));
  const ordered = selected.flatMap(path=>path.steps);
  const steps=ordered.filter((step,i)=>ordered.findIndex(other=>other[1]===step[1])===i);
  if(active.includes(2)) {
    const setup=steps.findIndex(([tab])=>tab==='RESTAURANT_PAGE');
    if(setup>0)steps.unshift(...steps.splice(setup,1));
  }
  const needsMenu=active.some(i=>i!==2);
  if(needsMenu)steps.push(['SETTINGS','Test and review ordering','Practise with the menu first. Saving the live switches below changes what guests can do.']);
  const step=steps[current];
  const task=extra??step?.[0];
  const move=async(index:number,other?:QrTab,branch?:string)=>{
    if(index===current && other===extra && !branch){
      document.querySelector('details.qg-jump')?.removeAttribute('open');
      return;
    }
    if(!(await requestQrLeave()))return;
    const url=new URL(location.href);
    if(branch)url.searchParams.set('setupBranch',branch);
    if((other??steps[index]?.[0])!=='RESTAURANT_PAGE')url.searchParams.delete('websiteStep');
    url.searchParams.delete('paymentSection');
    history.replaceState(history.state,'',url);
    setCurrent(index);
    setExtra(other);
    togglePreview(false);
    refresh(n=>n+1);
    requestAnimationFrame(()=>{
      const panel=document.querySelector('.qg');
      panel?.querySelector('details.qg-jump')?.removeAttribute('open');
      panel?.scrollIntoView({block:'start'});
    });
  };
  const open:OpenTask=(tab,branch)=>{
    const index=steps.findIndex(([id])=>id===tab);
    if(index>=0)void move(index,undefined,branch);
    else if(['WEBSITE_QR','RESTAURANT_PAGE','DESIGN','BRAND','SETTINGS'].includes(tab))void move(current,tab,branch);
    else navigate(tab);
  };
  if(step && renderTask){
    const last=current===steps.length-1;
    const next=()=>void move(last?-1:current+1);
    return <section className="qg qg-wizard" aria-label="Guided setup">
      <div className="qg-panel">
        <div className="qg-links">
          <button onClick={()=>void move(-1)}>All steps</button>
          <button onClick={()=>void move(extra?current:current-1)}>Back</button>
          {needsMenu && task!=='SETTINGS' && <button aria-expanded={previewOpen} onClick={()=>togglePreview(!previewOpen)}>Guest preview</button>}
          <button className="qg-primary" onClick={next}>{last?'Return to checklist':'Next step'}</button>
        </div>
        <progress max={steps.length} value={current+1} aria-label="Current setup step"/>
        <small>Step {current+1} of {steps.length} &middot; {scope.name}</small>
        <h2>{extra ? QR_PAGES.find(p=>p.id===extra)?.label : step[1]}</h2>
        <p>{extra?'Save your changes, then choose Back to resume setup.':step[2]}</p>
        <details className="qg-jump"><summary>Jump to a step</summary><div className="qg-links">{steps.map(([,title],i)=><button key={title} aria-current={i===current?'step':undefined} onClick={()=>void move(i)}>{i+1}. {title}</button>)}</div></details>
      </div>
      {(previewOpen||task==='SETTINGS') && needsMenu && <aside className="qg-mobile-preview">
        {preview?.items.length ? <PracticeOrder key={revision} menu={preview} branch={scope.name} settings={settings}/> :
          <p>No menu preview available. Save the menu and check your branch.</p>}
        <button className="qr-btn secondary" onClick={()=>refresh(n=>n+1)}>Reload saved menu</button>
      </aside>}
      <div key={current+'-'+task} className="qg-editor">{renderTask(task,open)}</div>
      <div className="qg-links"><button onClick={()=>void move(-1)}>All steps</button>
        <button className="qg-primary" onClick={next}>{last?'Return to checklist':'Next step'}</button>
      </div>
    </section>;
  }
  return <section className="qg" aria-label="Setup paths">
    <h2 className="text-lg font-bold">What would you like to offer?</h2>
    <p className="mb-3 text-sm">Select all that apply. This only changes your checklist.</p>
    <div className="qg-options">{paths.map(({title,hint,icon:Icon},i) =>
      <button key={title} aria-pressed={active.includes(i)} onClick={()=>{
        if(!allowed(i)){navigate('ADVANCED');return;}
        const next=chosen.includes(i)?chosen.filter(id=>id!==i):[...chosen,i];
        setChosen(next);
        const url=new URL(location.href);
        url.searchParams.set('guide',next.join(','));
        history.replaceState(history.state,'',url);
      }}><Icon size={21}/><strong>{title}</strong><small>{allowed(i)?hint:'Review plan access'}</small></button>)}</div>
    {busy && <p role="status">Checking your current settings...</p>}
    {failed && <p role="alert">Some setup details could not be checked. <button className="underline" onClick={()=>setRetry(n=>n+1)}>Retry checks</button></p>}
    {!steps.length ? <p className="mt-4">Select an option above to see your setup steps.</p> :
    <div className="qg-panel">
      <h2>{selected.length===1?selected[0].title:'Your restaurant'} setup</h2>
      <p>{scope.name} &middot; Save your changes in each step. You can revisit any step before going live.</p>
      {renderTask && <button className="qr-btn mt-3" disabled={busy} onClick={()=>void move(0)}>Start guided setup <ArrowRight size={16}/></button>}
      <ol>{steps.map(([tab,title,help],i) => <li key={title}>
        <span>{i+1}</span><div><strong>{title}</strong><p>{help}</p>
          {tab==='MENU' && preview && <p className="qg-fact">{preview.categories.length} {preview.categories.length===1?'category':'categories'} &middot; {preview.items.length} {preview.items.length===1?'dish':'dishes'} in preview &middot; {preview.hidden?.length??0} hidden</p>}
          {tab==='PAYMENTS' && settings && <p className="qg-fact">Selected methods &middot; {[settings.allowCash?'Pay at counter':'',settings.allowOnlinePayment?'Online':''].filter(Boolean).join(' and ')||'None selected'}. Check payment readiness before launch.</p>}
          {title==='Connect tables' && settings && !settings.tableOrderingEnabled && <button className="underline" onClick={()=>renderTask?open('SETTINGS'):navigate('SETTINGS')}>Table ordering is off. Review QR settings</button>}
          {title==='Create a menu QR' && settings && !settings.menuOnlyEnabled && <button className="underline" onClick={()=>renderTask?open('SETTINGS'):navigate('SETTINGS')}>Menu codes are off. Review QR settings</button>}
        </div>
        <button className="qr-btn secondary" disabled={busy} onClick={()=>renderTask?void move(i):navigate(tab)}>{QR_PAGES.find(item=>item.id===tab)?.label}<ArrowRight size={15}/></button>
      </li>)}</ol>
      {needsMenu && !!preview?.items.length && <PracticeOrder key={scope.branchId} menu={preview} branch={scope.name} settings={settings}/>}
      {needsMenu && <div className="qg-links"><button onClick={()=>renderTask?open('SETTINGS'):navigate('SETTINGS')}>Review live ordering</button><button onClick={()=>navigate('ORDERS')}>Check incoming orders</button></div>}
    </div>}
  </section>;
}
