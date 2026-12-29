import { persistProof, restoreProof } from './staff_vault';

// Persist and verify the replacement before retiring any pre-upgrade copy.
export class KioskVault {
  private value: string | null = null;
  private marker = '';
  private change = 0;

  constructor(private readonly legacy: string) {}

  async open(restaurant: string, device: string) {
    this.marker = 'jamanvaar:kiosk:v1:' + [restaurant, device, this.legacy].map(encodeURIComponent).join(':');
    const old = localStorage.getItem(this.legacy);
    const slot = localStorage.getItem(this.marker);
    const restored = slot ? await restoreProof(this.marker + ':' + slot) : undefined;
    if (restored) {
      this.value = restored;
      localStorage.removeItem(this.legacy);
    } else if (old) await this.set(old);
    else if (localStorage.getItem(this.marker)) throw new Error('Kiosk storage unavailable');
    else this.value = null;
  }

  get() { return this.value; }

  async set(value: string) {
    if (!this.marker || !value) throw new Error('Activate this kiosk before saving.');
    const version = ++this.change;
    // A crash during encryption must leave the previous committed record readable.
    const marker = this.marker;
    const prior = localStorage.getItem(marker);
    const next = crypto.randomUUID();
    const key = marker + ':' + next;
    await persistProof(key, value);
    if (await restoreProof(key) !== value || version !== this.change || marker !== this.marker ||
        prior !== localStorage.getItem(marker)) {
      void persistProof(key, undefined).catch(() => undefined);
      throw new Error('Could not verify the saved kiosk record.');
    }
    localStorage.setItem(marker, next);
    if (prior) void persistProof(marker + ':' + prior, undefined).catch(() => undefined);
    this.value = value;
    localStorage.removeItem(this.legacy);
  }

  clear() {
    ++this.change;
    this.value = null;
    if (this.marker) {
      const slot = localStorage.getItem(this.marker);
      localStorage.removeItem(this.marker);
      if (slot) void persistProof(this.marker + ':' + slot, undefined).catch(() => undefined);
    }
    localStorage.removeItem(this.legacy);
  }
}

export async function checkKioskStorage() {
  const key = 'jamanvaar:kiosk:storage-check:' + crypto.randomUUID();
  try {
    await persistProof(key, 'ready');
    if (await restoreProof(key) !== 'ready') throw new Error('Storage unavailable');
  } finally {
    await persistProof(key, undefined);
  }
}
