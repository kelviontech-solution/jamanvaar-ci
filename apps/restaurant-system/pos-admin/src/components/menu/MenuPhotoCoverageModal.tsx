import { useState } from 'react';
import { Modal, CachedImg } from '@jamanvaar/ui';
import { MenuItem } from '@jamanvaar/types';
import { MenuRepository, AuditRepository } from '@jamanvaar/database';
import { API_BASE } from '../../cloud/cloudClient';
import { getCurrentAdminName } from '../../currentAdminIdentity';
import { Upload, Check } from 'lucide-react';

/** Resizes a device photo to a small JPEG data URL, the same way ItemModal's single-dish upload does. */
function resizeToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read the file.'));
    reader.onload = (ev) => {
      const img = new Image();
      img.onerror = () => reject(new Error('Could not read that image.'));
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const maxW = 600, maxH = 600;
        let w = img.width, h = img.height;
        if (w > h) { if (w > maxW) { h = Math.round((h * maxW) / w); w = maxW; } }
        else { if (h > maxH) { w = Math.round((w * maxH) / h); h = maxH; } }
        canvas.width = w; canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) { reject(new Error('Could not process that image.')); return; }
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/jpeg', 0.85));
      };
      img.src = ev.target?.result as string;
    };
    reader.readAsDataURL(file);
  });
}

function DishPhotoRow({ item, onDone }: { item: MenuItem; onDone: (name: string) => void }) {
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const handleFile = async (file: File) => {
    setError('');
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 2 * 1024 * 1024) {
      setError('Choose a PNG, JPEG or WebP under 2MB.');
      return;
    }
    try {
      const dataUrl = await resizeToDataUrl(file);
      MenuRepository.updateMenuItem(item.id, { imageUrl: dataUrl });
      AuditRepository.log({ action: 'MENU_ITEM_UPDATED', category: 'MENU', details: `Added a photo for "${item.name}" from the bulk photo tool`, username: getCurrentAdminName() });
      setSaved(true);
      onDone(item.name);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <div className="flex items-center gap-3 p-2.5 rounded-xl border border-jaman-border bg-white">
      <CachedImg src={item.imageUrl || '/assets/menu/common/fallback-dish.svg'} apiBase={API_BASE} alt={item.name} className="w-12 h-12 rounded-lg object-cover border border-slate-200 shrink-0 bg-slate-100" />
      <div className="flex-1 min-w-0">
        <p className="font-bold text-xs text-jaman-navy truncate">{item.name}</p>
        {error && <p className="text-[11px] text-rose-600 font-bold mt-0.5">{error}</p>}
      </div>
      {saved ? (
        <span className="flex items-center gap-1 text-emerald-700 text-[11px] font-bold px-2 py-1.5 shrink-0"><Check className="w-3.5 h-3.5" /> Added</span>
      ) : (
        <label className="shrink-0 cursor-pointer min-h-9 px-3 py-1.5 rounded-lg bg-jaman-navy hover:bg-jaman-darkBorder text-white text-[11px] font-bold flex items-center gap-1.5">
          <Upload className="w-3.5 h-3.5" />
          <span>Upload</span>
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="hidden"
            onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void handleFile(f); }}
          />
        </label>
      )}
    </div>
  );
}

/** Lets an operator quickly add photos to every dish that's missing one, one file picker at a time, without opening each dish's own edit modal. */
export function MenuPhotoCoverageModal({ dishes, onClose, showToast }: { dishes: MenuItem[]; onClose: () => void; showToast: (msg: string) => void }) {
  // Snapshot the list the modal opened with: the parent recomputes its own "missing photo" list live as
  // each upload saves, and binding straight to that prop would shrink `dishes` out from under this count.
  const [list] = useState(dishes);
  const [addedCount, setAddedCount] = useState(0);
  const remaining = list.length - addedCount;
  return (
    <Modal isOpen={true} onClose={onClose} title="Add Missing Dish Photos" maxWidth="2xl">
      <div className="space-y-3">
        <p className="text-xs text-slate-500">
          {list.length} dish{list.length === 1 ? '' : 'es'} {list.length === 1 ? 'has' : 'have'} no photo yet. Guests are more likely to order a dish that shows a picture — upload one for each below, or close this and come back later.
        </p>
        {remaining === 0 ? (
          <div className="text-center py-8 space-y-2">
            <div className="w-12 h-12 bg-emerald-50 text-emerald-700 rounded-2xl flex items-center justify-center mx-auto"><Check className="w-6 h-6" /></div>
            <p className="font-bold text-sm text-jaman-navy">All done — every dish here has a photo now.</p>
          </div>
        ) : (
          <div className="max-h-96 overflow-y-auto space-y-2 pr-1">
            {list.map((item) => (
              <DishPhotoRow key={item.id} item={item} onDone={(name) => { setAddedCount((n) => n + 1); showToast(`Photo added for ${name}`); }} />
            ))}
          </div>
        )}
        <div className="flex justify-end pt-2 border-t border-slate-100">
          <button onClick={onClose} className="min-h-11 px-4 py-2 rounded-xl bg-jaman-navy text-white text-xs font-bold">
            {remaining === 0 ? 'Done' : `Close (${remaining} still missing)`}
          </button>
        </div>
      </div>
    </Modal>
  );
}
