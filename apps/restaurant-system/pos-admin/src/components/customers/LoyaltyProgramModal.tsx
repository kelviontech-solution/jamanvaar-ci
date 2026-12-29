import React, { useState, useEffect } from 'react';
import { LoyaltyTier, LoyaltyReward } from '@jamanvaar/types';
import { Modal, Button, useConfirm } from '@jamanvaar/ui';
import { syncLoyaltyProgramSettings, syncLoyaltyRewards, syncLoyaltyTiers } from '@jamanvaar/sync';
import { db, CustomerRepository } from '@jamanvaar/database';
import { Plus, Trash2, Edit2 } from 'lucide-react';

interface LoyaltyProgramModalProps {
  isOpen: boolean;
  onClose: () => void;
  showToast: (msg: string) => void;
}

/**
 * Manages loyalty tiers and the rewards catalog — the previous system was a
 * single flat loyaltyPoints number with no tiers and nothing specific to
 * redeem points against (just an implicit "1 pt = ₹1" assumption).
 */
export const LoyaltyProgramModal: React.FC<LoyaltyProgramModalProps> = ({ isOpen, onClose, showToast }) => {
  const { confirm, confirmDialog } = useConfirm();
  const [tiers, setTiers] = useState<LoyaltyTier[]>(() => CustomerRepository.getTiers());
  const [rewards, setRewards] = useState<LoyaltyReward[]>(() => CustomerRepository.getRewards());
  const [rate, setRate] = useState(() => CustomerRepository.getProgramSettings());
  const [rateDraft, setRateDraft] = useState({ earnPoints: String(rate.earnPoints), perRupeesSpent: String(rate.perRupeesSpent) });
  const ruleText = (n: number | undefined) => (n ? String(n) : '');
  const [rulesDraft, setRulesDraft] = useState({
    pointsExpiryMonths: ruleText(rate.pointsExpiryMonths), minBillToEarn: ruleText(rate.minBillToEarn), minBillToRedeem: ruleText(rate.minBillToRedeem),
    maxRedeemPercentOfBill: ruleText(rate.maxRedeemPercentOfBill), redemptionApprovalAbovePoints: ruleText(rate.redemptionApprovalAbovePoints)
  });
  const [referralDraft, setReferralDraft] = useState({ referrerBonusPoints: String(rate.referrerBonusPoints ?? 100), refereeBonusPoints: String(rate.refereeBonusPoints ?? 50) });
  const [editingTierId, setEditingTierId] = useState<string | null>(null);
  const [tierDraft, setTierDraft] = useState<{ name: string; minLifetimeSpend: string; pointsMultiplier: string; perks: string }>({
    name: '', minLifetimeSpend: '0', pointsMultiplier: '1', perks: ''
  });
  const emptyReward = { name: '', description: '', pointsCost: '100', discountKind: 'FIXED' as 'FIXED' | 'ITEM', discountAmount: '100', categoryId: '' };
  const [editingRewardId, setEditingRewardId] = useState<string | null>(null);
  const [newReward, setNewReward] = useState(emptyReward);

  const refresh = () => {
    setTiers(CustomerRepository.getTiers());
    setRewards(CustomerRepository.getRewards());
    setRate(CustomerRepository.getProgramSettings());
  };

  useEffect(() => db.subscribe(refresh), []);
  const syncProgram = () => { void Promise.all([syncLoyaltyProgramSettings({ push: true }), syncLoyaltyRewards({ push: true }), syncLoyaltyTiers({ push: true })]); };

  const startEditTier = (tier: LoyaltyTier) => {
    setEditingTierId(tier.id);
    setTierDraft({
      name: tier.name,
      minLifetimeSpend: String(tier.minLifetimeSpend),
      pointsMultiplier: String(tier.pointsMultiplier),
      perks: tier.perks.join(', ')
    });
  };

  const saveTier = () => {
    if (!editingTierId || !tierDraft.name.trim()) return;
    CustomerRepository.updateTier(editingTierId, {
      name: tierDraft.name.trim(),
      minLifetimeSpend: Number(tierDraft.minLifetimeSpend) || 0,
      pointsMultiplier: Number(tierDraft.pointsMultiplier) || 1,
      perks: tierDraft.perks.split(',').map((p) => p.trim()).filter(Boolean)
    });
    setEditingTierId(null);
    refresh();
    showToast('Tier updated');
  };

  const removeTier = async (tier: LoyaltyTier) => {
    if (!(await confirm({ title: 'Delete tier?', message: `Tier "${tier.name}" will be deleted. Customers at this tier will fall back to the next one below.`, confirmLabel: 'Delete tier', tone: 'danger' }))) return;
    CustomerRepository.deleteTier(tier.id);
    refresh();
    showToast(`Deleted tier: ${tier.name}`);
  };

  const addReward = () => {
    const pointsCost = Number(newReward.pointsCost);
    const discountAmount = Number(newReward.discountAmount);
    if (!newReward.name.trim() || !Number.isSafeInteger(pointsCost) || pointsCost <= 0 || !Number.isFinite(discountAmount) || discountAmount <= 0) {
      showToast('Enter a reward name, positive whole points cost and rupee value'); return;
    }
    const reward = { name: newReward.name.trim(), description: newReward.description.trim(), pointsCost, discountAmount, discountKind: newReward.discountKind, categoryId: newReward.categoryId || undefined };
    if (editingRewardId) CustomerRepository.updateReward(editingRewardId, reward);
    else CustomerRepository.createReward({ ...reward, isActive: true });
    setNewReward(emptyReward);
    setEditingRewardId(null);
    refresh(); syncProgram();
    showToast('Reward saved');
  };

  const toggleReward = (reward: LoyaltyReward) => {
    CustomerRepository.updateReward(reward.id, { isActive: !reward.isActive });
    refresh(); syncProgram();
  };

  const removeReward = async (reward: LoyaltyReward) => {
    if (!(await confirm({ title: 'Remove reward?', message: `"${reward.name}" will be removed from the rewards catalog.`, confirmLabel: 'Remove reward', tone: 'danger' }))) return;
    CustomerRepository.deleteReward(reward.id);
    refresh();
    showToast(`Removed reward: ${reward.name}`);
  };

  const saveRules = () => {
    const parsed: Record<string, number> = {};
    for (const [key, text] of Object.entries(rulesDraft)) {
      const n = text.trim() === '' ? 0 : Number(text);
      if (!Number.isFinite(n) || n < 0) { showToast('Rules must be blank, zero or a positive number'); return; }
      parsed[key] = n;
    }
    try {
      const saved = CustomerRepository.updateProgramSettings({ ...CustomerRepository.getProgramSettings(), ...parsed });
      setRate(saved);
      syncProgram();
      showToast('Saved loyalty rules');
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Could not save the loyalty rules');
    }
  };

  const saveRate = () => {
    const earnPoints = Number(rateDraft.earnPoints);
    const perRupeesSpent = Number(rateDraft.perRupeesSpent);
    if (!Number.isFinite(earnPoints) || earnPoints <= 0 || !Number.isFinite(perRupeesSpent) || perRupeesSpent <= 0) {
      showToast('Enter a positive number for both fields');
      return;
    }
    const saved = CustomerRepository.updateProgramSettings({ earnPoints, perRupeesSpent });
    setRate(saved);
    syncProgram();
    showToast(`Saved: ${earnPoints} point(s) per ₹${perRupeesSpent} spent`);
  };

  const toggleReferral = () => {
    const saved = CustomerRepository.updateProgramSettings({ ...rate, referralEnabled: rate.referralEnabled === false });
    setRate(saved);
    syncProgram();
  };

  const saveReferralBonuses = () => {
    const referrerBonusPoints = Number(referralDraft.referrerBonusPoints);
    const refereeBonusPoints = Number(referralDraft.refereeBonusPoints);
    if (!Number.isFinite(referrerBonusPoints) || referrerBonusPoints < 0 || !Number.isFinite(refereeBonusPoints) || refereeBonusPoints < 0) {
      showToast('Enter zero or a positive number for both referral bonuses');
      return;
    }
    const saved = CustomerRepository.updateProgramSettings({ ...rate, referrerBonusPoints, refereeBonusPoints });
    setRate(saved);
    syncProgram();
    showToast(`Saved: ${referrerBonusPoints} pt(s) to the referrer, ${refereeBonusPoints} pt(s) to the new customer`);
  };

  return (
    <>
    <Modal isOpen={isOpen} onClose={onClose} title="Loyalty Program Settings" maxWidth="lg">
      <div className="space-y-6 py-1">
        <button type="button" onClick={() => { CustomerRepository.updateProgramSettings({ ...CustomerRepository.getProgramSettings(), enabled: rate.enabled === false }); refresh(); syncProgram(); }} className="w-full rounded-xl border border-emerald-200 bg-emerald-50 p-3 font-bold text-emerald-800">
          Loyalty program: {rate.enabled === false ? 'Paused' : 'Active'} - click to {rate.enabled === false ? 'enable' : 'pause'}
        </button>
        {/* Base earn rate — this is the direct answer to "how many points do I give". Every tier below
            multiplies this rate; it does not replace it. */}
        <div className="space-y-2">
          <h4 className="font-bold text-xs text-jaman-navy uppercase tracking-wide">Earn Rate</h4>
          <div className="p-3 bg-jaman-cream border border-jaman-border rounded-xl flex flex-wrap items-center gap-2 text-sm">
            <span className="font-semibold text-jaman-navy">Earn</span>
            <input
              type="number" min={1} step={1}
              value={rateDraft.earnPoints}
              onChange={(e) => setRateDraft((d) => ({ ...d, earnPoints: e.target.value }))}
              className="w-16 px-2 py-1.5 border border-jaman-border rounded-lg text-center font-mono"
              aria-label="Points earned"
            />
            <span className="font-semibold text-jaman-navy">point(s) per ₹</span>
            <input
              type="number" min={1} step={1}
              value={rateDraft.perRupeesSpent}
              onChange={(e) => setRateDraft((d) => ({ ...d, perRupeesSpent: e.target.value }))}
              className="w-20 px-2 py-1.5 border border-jaman-border rounded-lg text-center font-mono"
              aria-label="Rupees spent per point"
            />
            <span className="font-semibold text-jaman-navy">spent</span>
            <Button variant="accent" onClick={saveRate}>Save</Button>
          </div>
          <p className="text-[11px] text-slate-500">
            Applies to every dine-in and takeaway sale, on top of which each tier below multiplies the result. Currently: {rate.earnPoints} point(s) per ₹{rate.perRupeesSpent} spent.
          </p>
        </div>

        {/* C-01/C-02 program rules -- every one is optional; blank means "no rule". */}
        <div className="space-y-2" data-testid="loyalty-rules">
          <h4 className="font-bold text-xs text-jaman-navy uppercase tracking-wide">Rules</h4>
          <div className="p-3 bg-jaman-cream border border-jaman-border rounded-xl space-y-2 text-sm">
            <label className="flex items-center justify-between gap-2"><span className="text-jaman-navy font-semibold">Points expire after</span><span className="flex items-center gap-1"><input type="number" min={0} step={1} value={rulesDraft.pointsExpiryMonths} onChange={(e) => setRulesDraft((d) => ({ ...d, pointsExpiryMonths: e.target.value }))} className="w-24 px-2 py-1.5 border border-jaman-border rounded-lg text-center font-mono" aria-label="Points expire after months" placeholder="off" /><span className="text-xs text-slate-500 w-14">months</span></span></label>
            <label className="flex items-center justify-between gap-2"><span className="text-jaman-navy font-semibold">Minimum bill to earn points</span><span className="flex items-center gap-1"><input type="number" min={0} step={1} value={rulesDraft.minBillToEarn} onChange={(e) => setRulesDraft((d) => ({ ...d, minBillToEarn: e.target.value }))} className="w-24 px-2 py-1.5 border border-jaman-border rounded-lg text-center font-mono" aria-label="Minimum bill to earn" placeholder="off" /><span className="text-xs text-slate-500 w-14">₹</span></span></label>
            <label className="flex items-center justify-between gap-2"><span className="text-jaman-navy font-semibold">Minimum bill to use a reward</span><span className="flex items-center gap-1"><input type="number" min={0} step={1} value={rulesDraft.minBillToRedeem} onChange={(e) => setRulesDraft((d) => ({ ...d, minBillToRedeem: e.target.value }))} className="w-24 px-2 py-1.5 border border-jaman-border rounded-lg text-center font-mono" aria-label="Minimum bill to redeem" placeholder="off" /><span className="text-xs text-slate-500 w-14">₹</span></span></label>
            <label className="flex items-center justify-between gap-2"><span className="text-jaman-navy font-semibold">A reward can cover at most</span><span className="flex items-center gap-1"><input type="number" min={0} step={1} value={rulesDraft.maxRedeemPercentOfBill} onChange={(e) => setRulesDraft((d) => ({ ...d, maxRedeemPercentOfBill: e.target.value }))} className="w-24 px-2 py-1.5 border border-jaman-border rounded-lg text-center font-mono" aria-label="Maximum percent of bill" placeholder="off" /><span className="text-xs text-slate-500 w-14">% of bill</span></span></label>
            <label className="flex items-center justify-between gap-2"><span className="text-jaman-navy font-semibold">Manager approval for rewards above</span><span className="flex items-center gap-1"><input type="number" min={0} step={1} value={rulesDraft.redemptionApprovalAbovePoints} onChange={(e) => setRulesDraft((d) => ({ ...d, redemptionApprovalAbovePoints: e.target.value }))} className="w-24 px-2 py-1.5 border border-jaman-border rounded-lg text-center font-mono" aria-label="Approval above points" placeholder="off" /><span className="text-xs text-slate-500 w-14">points</span></span></label>
            <div className="flex justify-end"><Button variant="accent" onClick={saveRules}>Save rules</Button></div>
          </div>
          <p className="text-[11px] text-slate-500">Leave a rule blank to switch it off. Expired points are taken from the oldest points first, once a day, and show in the loyalty report.</p>
        </div>

        {/* Referral Program — a one-time bonus paid to both sides on a referred customer's first
            completed order, built on the same loyalty ledger as everything else here. */}
        <div className="space-y-2">
          <h4 className="font-bold text-xs text-jaman-navy uppercase tracking-wide">Referral Program</h4>
          <button type="button" onClick={toggleReferral} className="w-full rounded-xl border border-violet-200 bg-violet-50 p-3 font-bold text-violet-800 text-left">
            Referral bonuses: {rate.referralEnabled === false ? 'Off' : 'On'} - click to {rate.referralEnabled === false ? 'enable' : 'turn off'}
          </button>
          <div className="p-3 bg-jaman-cream border border-jaman-border rounded-xl flex flex-wrap items-center gap-2 text-sm">
            <span className="font-semibold text-jaman-navy">Give the referrer</span>
            <input
              type="number" min={0} step={1}
              value={referralDraft.referrerBonusPoints}
              onChange={(e) => setReferralDraft((d) => ({ ...d, referrerBonusPoints: e.target.value }))}
              className="w-20 px-2 py-1.5 border border-jaman-border rounded-lg text-center font-mono"
              aria-label="Referrer bonus points"
            />
            <span className="font-semibold text-jaman-navy">pts, and the new customer</span>
            <input
              type="number" min={0} step={1}
              value={referralDraft.refereeBonusPoints}
              onChange={(e) => setReferralDraft((d) => ({ ...d, refereeBonusPoints: e.target.value }))}
              className="w-20 px-2 py-1.5 border border-jaman-border rounded-lg text-center font-mono"
              aria-label="New customer bonus points"
            />
            <span className="font-semibold text-jaman-navy">pts</span>
            <Button variant="accent" onClick={saveReferralBonuses}>Save</Button>
          </div>
          <p className="text-[11px] text-slate-500">
            Paid once, automatically, the first time a referred customer completes a paid order — never on signup, and never twice for the same customer.
          </p>
        </div>

        {/* Tiers */}
        <div className="space-y-2">
          <h4 className="font-bold text-xs text-jaman-navy uppercase tracking-wide">Spend Tiers</h4>
          <div className="space-y-1.5">
            {tiers.map((tier) => (
              <div key={tier.id} className="p-3 bg-jaman-cream border border-jaman-border rounded-xl">
                {editingTierId === tier.id ? (
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      value={tierDraft.name}
                      onChange={(e) => setTierDraft((d) => ({ ...d, name: e.target.value }))}
                      placeholder="Tier name"
                      className="bg-white border border-jaman-border rounded-lg px-2 py-1.5 text-xs font-bold"
                    />
                    <input
                      type="number"
                      value={tierDraft.minLifetimeSpend}
                      onChange={(e) => setTierDraft((d) => ({ ...d, minLifetimeSpend: e.target.value }))}
                      placeholder="Min lifetime spend (₹)"
                      className="bg-white border border-jaman-border rounded-lg px-2 py-1.5 text-xs font-mono"
                    />
                    <input
                      type="number"
                      step="0.1"
                      value={tierDraft.pointsMultiplier}
                      onChange={(e) => setTierDraft((d) => ({ ...d, pointsMultiplier: e.target.value }))}
                      placeholder="Points multiplier"
                      className="bg-white border border-jaman-border rounded-lg px-2 py-1.5 text-xs font-mono"
                    />
                    <input
                      value={tierDraft.perks}
                      onChange={(e) => setTierDraft((d) => ({ ...d, perks: e.target.value }))}
                      placeholder="Perks, comma separated"
                      className="bg-white border border-jaman-border rounded-lg px-2 py-1.5 text-xs"
                    />
                    <div className="col-span-2 flex justify-end gap-2">
                      <Button variant="ghost" size="sm" onClick={() => setEditingTierId(null)}>Cancel</Button>
                      <Button variant="primary" size="sm" onClick={saveTier}>Save</Button>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className="font-bold px-2 py-0.5 rounded-lg text-[11px] border shrink-0"
                        style={{ color: tier.colorHex, borderColor: tier.colorHex, background: `${tier.colorHex}14` }}
                      >
                        {tier.name}
                      </span>
                      <span className="text-[11px] text-slate-500 truncate">
                        ₹{tier.minLifetimeSpend.toLocaleString('en-IN')}+ · {tier.pointsMultiplier}x points · {tier.perks.join(', ')}
                      </span>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button onClick={() => startEditTier(tier)} className="min-w-11 min-h-11 flex items-center justify-center hover:bg-white rounded-lg text-slate-500 hover:text-brand cursor-pointer">
                        <Edit2 className="w-3.5 h-3.5" />
                      </button>
                      <button onClick={() => removeTier(tier)} className="min-w-11 min-h-11 flex items-center justify-center hover:bg-rose-50 rounded-lg text-slate-500 hover:text-rose-600 cursor-pointer">
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>

        {/* Rewards Catalog */}
        <div className="space-y-2">
          <h4 className="font-bold text-xs text-jaman-navy uppercase tracking-wide">Rewards Catalog</h4>
          <div className="space-y-1.5">
            {rewards.map((reward) => (
              <div key={reward.id} className="p-3 bg-jaman-cream border border-jaman-border rounded-xl flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-bold text-xs text-jaman-navy truncate">{reward.name} — {reward.pointsCost} pts</div>
                  <div className="text-[11px] text-slate-500 truncate">{reward.description}</div>
                  <div className="text-[11px] text-emerald-700">{reward.discountAmount || reward.id === 'reward-100off' ? `\u20b9${reward.discountAmount ?? 100} ${reward.discountKind === 'ITEM' ? 'maximum for one item' : 'off bill'}` : 'Set a rupee value before POS redemption'}</div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    onClick={() => toggleReward(reward)}
                    className={`px-2 py-1 rounded-lg text-[11px] font-bold cursor-pointer ${
                      reward.isActive ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-slate-100 text-slate-500 border border-slate-200'
                    }`}
                  >
                    {reward.isActive ? 'Active' : 'Paused'}
                  </button>
                  <button aria-label={`Edit reward ${reward.name}`} onClick={() => { setEditingRewardId(reward.id); setNewReward({ name: reward.name, description: reward.description, pointsCost: String(reward.pointsCost), discountKind: reward.discountKind ?? 'FIXED', discountAmount: String(reward.discountAmount ?? (reward.id === 'reward-100off' ? 100 : '')), categoryId: reward.categoryId ?? '' }); }} className="min-w-11 min-h-11 flex items-center justify-center hover:bg-white rounded-lg text-slate-500"><Edit2 className="w-3.5 h-3.5" /></button>
                  <button onClick={() => removeReward(reward)} aria-label={`Remove reward ${reward.name}`} className="min-w-11 min-h-11 flex items-center justify-center hover:bg-rose-50 rounded-lg text-slate-500 hover:text-rose-600 cursor-pointer">
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>

          <div className="p-3 bg-white border border-dashed border-jaman-border rounded-xl grid grid-cols-1 sm:grid-cols-4 gap-2">
            <input
              value={newReward.name}
              onChange={(e) => setNewReward((d) => ({ ...d, name: e.target.value }))}
              placeholder="Reward name"
              className="bg-jaman-ivory border border-jaman-border rounded-lg px-2 py-1.5 text-xs font-bold sm:col-span-1"
            />
            <input
              value={newReward.description}
              onChange={(e) => setNewReward((d) => ({ ...d, description: e.target.value }))}
              placeholder="Description"
              className="bg-jaman-ivory border border-jaman-border rounded-lg px-2 py-1.5 text-xs sm:col-span-2"
            />
            <input
              type="number"
              value={newReward.pointsCost}
              onChange={(e) => setNewReward((d) => ({ ...d, pointsCost: e.target.value }))}
              placeholder="Points"
              className="bg-jaman-ivory border border-jaman-border rounded-lg px-2 py-1.5 text-xs font-mono"
            />
            <label className="text-xs font-semibold">Reward type
              <select aria-label="Reward type" value={newReward.discountKind} onChange={e => setNewReward(d => ({ ...d, discountKind: e.target.value as 'FIXED' | 'ITEM' }))} className="w-full border rounded-lg p-2"><option value="FIXED">Bill discount</option><option value="ITEM">One free item (value cap)</option></select>
            </label>
            <label className="text-xs font-semibold">Value / maximum (INR)
              <input aria-label="Reward rupee value" type="number" min="0.01" step="0.01" value={newReward.discountAmount} onChange={e => setNewReward(d => ({ ...d, discountAmount: e.target.value }))} className="w-full border rounded-lg p-2" />
            </label>
            {newReward.discountKind === 'ITEM' && <label className="text-xs font-semibold sm:col-span-2">Eligible category
              <select aria-label="Reward category" value={newReward.categoryId} onChange={e => setNewReward(d => ({ ...d, categoryId: e.target.value }))} className="w-full border rounded-lg p-2"><option value="">Any category</option>{db.categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
            </label>}
                        <button
              onClick={addReward}
              className="sm:col-span-4 flex items-center justify-center gap-1.5 px-3 py-1.5 bg-jaman-navy hover:bg-jaman-darkBorder text-white text-xs font-bold rounded-lg cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" /> {editingRewardId ? 'Save Reward' : 'Add Reward'}
            </button>
          </div>
        </div>
      </div>
    </Modal>
    {confirmDialog}
    </>
  );
};
