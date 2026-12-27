import type { WelcomeScreenPresentation, WelcomeScreenSettings } from '@jamanvaar/types';

const base = '/assets/branding/kiosk-welcome-v1';
export const KIOSK_WELCOME_BACKGROUNDS = [
  ['royal-indian-dining', 'Royal Indian Dining', 'Indian Heritage'],
  ['modern-indian-dining', 'Modern Indian Dining', 'Contemporary'],
  ['gujarati-thali', 'Gujarati Thali', 'Regional Cuisine'],
  ['north-indian-cuisine', 'North Indian Cuisine', 'Regional Cuisine'],
  ['south-indian-cuisine', 'South Indian Cuisine', 'Regional Cuisine'],
  ['indian-street-food', 'Indian Street Food', 'Casual Dining'],
  ['premium-biryani', 'Premium Biryani', 'Signature Cuisine'],
  ['vegetarian-garden', 'Vegetarian Garden', 'Fresh & Vegetarian'],
  ['cafe-casual-dining', 'Café & Casual Dining', 'Café'],
  ['heritage-desserts', 'Heritage Sweets', 'Desserts'],
  ['midnight-spice', 'Midnight Spice', 'Dark & Dramatic'],
  ['terracotta-table', 'Terracotta Table', 'Rustic & Earthy'],
  ['teal-pop-kitchen', 'Teal Pop Kitchen', 'Modern & Playful'],
  ['botanical-bistro', 'Botanical Bistro', 'Botanical & Fresh'],
  ['pastel-patisserie', 'Pastel Patisserie', 'Café & Pastel'],
  ['urban-street-kitchen', 'Urban Street Kitchen', 'Bold & Urban']
].map(([id, name, category]) => ({ id, name, category, imageUrl: `${base}/${id}.webp`, landscapeImageUrl: `${base}/${id}-landscape.webp`, thumbnailUrl: `${base}/${id}-landscape-thumb.webp` }));
export const DEFAULT_KIOSK_WELCOME_BACKGROUND = KIOSK_WELCOME_BACKGROUNDS[0];
export const DEFAULT_WELCOME_PRESENTATION: WelcomeScreenPresentation = {
  backgroundId: DEFAULT_KIOSK_WELCOME_BACKGROUND.id, backgroundFit: 'cover',
  backgroundPositionX: 50, backgroundPositionY: 50, backgroundZoom: 1,
  overlayOpacity: 0.2, showHeritageArtwork: false, showPromoBanner: false
};
export function welcomePresentation(settings: WelcomeScreenSettings, deviceId?: string): WelcomeScreenPresentation {
  const { customBackgrounds: _custom, deviceOverrides, ...branch } = settings;
  const override = deviceId ? deviceOverrides?.[deviceId] : undefined;
  const presentation = { ...DEFAULT_WELCOME_PRESENTATION, ...branch, ...override };
  if (override?.backgroundId && override.backgroundId !== branch.backgroundId) {
    presentation.backgroundImageUrl = override.backgroundImageUrl;
    presentation.backgroundLandscapeImageUrl = override.backgroundLandscapeImageUrl;
  }
  if ((override?.backgroundImageUrl && !override.backgroundId) || (!override?.backgroundId && branch.backgroundImageUrl && !branch.backgroundId)) presentation.backgroundId = undefined;
  return presentation;
}
export function welcomeBackgroundUrl(settings: WelcomeScreenPresentation, custom: WelcomeScreenSettings['customBackgrounds'] = []): string {
  if (settings.backgroundId) {
    return custom?.find(b => b.id === settings.backgroundId)?.imageUrl
      || KIOSK_WELCOME_BACKGROUNDS.find(b => b.id === settings.backgroundId)?.imageUrl
      || settings.backgroundImageUrl
      || DEFAULT_KIOSK_WELCOME_BACKGROUND.imageUrl;
  }
  return settings.backgroundImageUrl || DEFAULT_KIOSK_WELCOME_BACKGROUND.imageUrl;
}
/** The active video, if the selected background is one -- undefined for every image background,
 *  so a caller can tell "no video" apart from "video not loaded yet" at a glance. */
export function welcomeBackgroundVideoUrl(settings: WelcomeScreenPresentation, custom: WelcomeScreenSettings['customBackgrounds'] = []): string | undefined {
  if (settings.backgroundMediaType !== 'VIDEO') return undefined;
  if (settings.backgroundId) {
    // A restaurant's own upload is looked up live in `custom`; a platform-curated video design
    // instead has its canonical URL copied into backgroundVideoUrl once, at selection time (see
    // WelcomeDesignsService.validateSelection) -- exactly the same two-tier fallback
    // welcomeBackgroundUrl already uses for images, so a kiosk never needs a live catalog lookup.
    return custom?.find(b => b.id === settings.backgroundId)?.videoUrl || settings.backgroundVideoUrl;
  }
  return settings.backgroundVideoUrl;
}
/** Resolve after per-terminal welcome inheritance, so “same” always follows that terminal. */
export function languageScreenPresentation(settings: WelcomeScreenPresentation): WelcomeScreenPresentation {
  if(settings.languageBackgroundMode==='WELCOME')return {...settings,showHeritageArtwork:false,showPromoBanner:false};
  const original:WelcomeScreenPresentation={backgroundId:'modern-indian-dining',backgroundFit:'cover',backgroundPositionX:50,backgroundPositionY:100,backgroundZoom:1,overlayOpacity:.5,showHeritageArtwork:false,showPromoBanner:false};
  return settings.languageBackgroundMode==='CUSTOM'?{...original,...settings.languageBackground,backgroundId:settings.languageBackground?.backgroundId||(settings.languageBackground?.backgroundImageUrl?undefined:original.backgroundId)}:original;
}
export function kioskScreenBackgroundSources(settings:WelcomeScreenPresentation,custom:WelcomeScreenSettings['customBackgrounds']=[]) {
  const language=languageScreenPresentation(settings),welcome=welcomeBackgroundUrl(settings,custom),second=welcomeBackgroundUrl(language,custom);
  return [...new Set([welcome,welcomeLandscapeUrl(welcome,settings.backgroundLandscapeImageUrl),second,welcomeLandscapeUrl(second,language.backgroundLandscapeImageUrl)])];
}
/** The video equivalent of kioskScreenBackgroundSources -- what WelcomeVideoCache.retain() should
 *  keep, so switching away from a video background evicts it instead of holding it forever. */
export function kioskScreenBackgroundVideoSources(settings:WelcomeScreenPresentation,custom:WelcomeScreenSettings['customBackgrounds']=[]) {
  const language=languageScreenPresentation(settings);
  return [...new Set([welcomeBackgroundVideoUrl(settings,custom),welcomeBackgroundVideoUrl(language,custom)].filter((v):v is string=>!!v))];
}
/** Built-in scenes have a wide companion; custom photos retain the owner's chosen fit and focal point. */
export function welcomeLandscapeUrl(portraitUrl: string, configuredLandscape?: string): string {
  return configuredLandscape || KIOSK_WELCOME_BACKGROUNDS.find(background => background.imageUrl === portraitUrl)?.landscapeImageUrl || portraitUrl;
}
/** Reject executable/external-app schemes before assigning any image source. */
export function isWelcomeImageUrl(value: string): boolean {
  return !value || /^https?:\/\//i.test(value) || /^\/(?!\/)/.test(value) || /^data:image\/(png|jpeg|webp);base64,/i.test(value);
}
export const CUSTOM_WELCOME_MAX_BYTES = 450 * 1024;
export const CUSTOM_WELCOME_MAX_COUNT = 3;
/** Decode before re-encoding: a forged MIME type never becomes a stored image. Originals are not stored. */
export async function optimizeWelcomeUpload(file: File): Promise<{ imageUrl: string; width: number; height: number; warning?: string }> {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) throw Error('Choose a PNG, JPEG or WebP image.');
  if (file.size > 12 * 1024 * 1024) throw Error('Choose an image under 12 MB.');
  const bitmap = await createImageBitmap(file).catch(() => { throw Error('This file could not be decoded as an image.'); });
  try {
    if (bitmap.width < 640 || bitmap.height < 640 || bitmap.width > 12000 || bitmap.height > 12000) throw Error('Use an image at least 640 × 640 and no more than 12000 pixels on either side.');
    const ratio = bitmap.width / bitmap.height;
    if (ratio < 0.3 || ratio > 3) throw Error('Use a portrait or landscape photo rather than a very narrow strip.');
    const factor = Math.min(1, 1920 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * factor); canvas.height = Math.round(bitmap.height * factor);
    const context = canvas.getContext('2d'); if (!context) throw Error('Image optimization is unavailable in this browser.');
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    let imageUrl = '';
    for (const quality of [0.82, 0.72, 0.6, 0.45]) {
      imageUrl = canvas.toDataURL('image/webp', quality);
      if (!imageUrl.startsWith('data:image/webp;')) throw Error('Your browser cannot optimize WebP images. Use a current browser.');
      if (Math.ceil(imageUrl.split(',')[1].length * 3 / 4) <= CUSTOM_WELCOME_MAX_BYTES) break;
    }
    if (Math.ceil(imageUrl.split(',')[1].length * 3 / 4) > CUSTOM_WELCOME_MAX_BYTES) throw Error('This image is too detailed to optimize. Choose a simpler background.');
    return { imageUrl, width: canvas.width, height: canvas.height, warning: bitmap.width < 1080 || bitmap.height < 1080 ? 'A higher-resolution image will look sharper. Recommended master: 1080 × 1920 portrait.' : undefined };
  } finally { bitmap.close(); }
}

/** Real HTTPS kiosk-media URLs only -- never a data: URL. A video is never small enough to inline
 *  into the kiosk config sync channel the way a compressed photo is (see backgroundVideoUrl). */
export function isWelcomeVideoUrl(value: string | undefined): boolean {
  return !value || /^https:\/\//i.test(value);
}
// Loops, so it doesn't need to be long; a kiosk-grade tablet also has to decode it continuously
// for hours on end, which still argues for a cap, just a generous one rather than "small and simple."
export const CUSTOM_WELCOME_VIDEO_MAX_BYTES = 40 * 1024 * 1024;
export const CUSTOM_WELCOME_VIDEO_MAX_SECONDS = 30;
export const CUSTOM_WELCOME_VIDEO_MIN_SECONDS = 2;
export const CUSTOM_WELCOME_VIDEO_TYPES = ['video/mp4', 'video/webm'];

/**
 * Pure, local validation + metadata read -- no upload. The upload itself is a plain HTTP call
 * the caller makes afterward (see pos-admin's cloudClient), since this package has no business
 * knowing the cloud API's base URL or auth. Mirrors optimizeWelcomeUpload's role for images, but
 * cannot re-encode a video client-side the way canvas re-encodes a photo, so out-of-range files
 * are rejected outright rather than silently compressed -- the owner is told what to trim instead.
 */
export async function readWelcomeVideoFile(file: File): Promise<{ width: number; height: number; durationSeconds: number }> {
  if (!CUSTOM_WELCOME_VIDEO_TYPES.includes(file.type)) throw Error('Choose an MP4 or WebM video.');
  if (file.size > CUSTOM_WELCOME_VIDEO_MAX_BYTES) throw Error(`Choose a video under ${CUSTOM_WELCOME_VIDEO_MAX_BYTES / (1024 * 1024)} MB.`);
  const url = URL.createObjectURL(file);
  try {
    const meta = await new Promise<{ width: number; height: number; durationSeconds: number }>((resolve, reject) => {
      const video = document.createElement('video');
      video.preload = 'metadata';
      video.onloadedmetadata = () => resolve({ width: video.videoWidth, height: video.videoHeight, durationSeconds: video.duration });
      video.onerror = () => reject(Error('This file could not be read as a video.'));
      video.src = url;
    });
    if (!meta.width || !meta.height) throw Error('This file could not be read as a video.');
    if (meta.durationSeconds > CUSTOM_WELCOME_VIDEO_MAX_SECONDS) throw Error(`It loops, so keep it under ${CUSTOM_WELCOME_VIDEO_MAX_SECONDS} seconds -- this one is ${Math.round(meta.durationSeconds)}s.`);
    if (meta.durationSeconds < CUSTOM_WELCOME_VIDEO_MIN_SECONDS) throw Error(`Choose a clip of at least ${CUSTOM_WELCOME_VIDEO_MIN_SECONDS} seconds.`);
    return meta;
  } finally { URL.revokeObjectURL(url); }
}

/**
 * A frame grabbed from the video itself, optimized the same way a plain photo background is.
 * This becomes the background's ordinary imageUrl -- shown immediately (by both the admin
 * preview and the real kiosk) while the much larger video downloads and caches, and again
 * afterward if the video ever fails to play. A video background is never without an image layer.
 */
export async function captureWelcomeVideoPoster(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const video = document.createElement('video');
    video.muted = true; video.playsInline = true; video.preload = 'auto'; video.src = url;
    await new Promise<void>((resolve, reject) => {
      video.onloadeddata = () => resolve();
      video.onerror = () => reject(Error('Could not read a preview frame from this video.'));
    });
    await new Promise<void>((resolve) => {
      video.onseeked = () => resolve();
      video.currentTime = Math.min(0.3, (video.duration || 1) / 4);
    });
    // Capped the same way optimizeWelcomeUpload caps a photo (1920 max side, CUSTOM_WELCOME_MAX_BYTES
    // budget, retried at falling quality) -- a captured video frame is otherwise an arbitrary
    // resolution the server's own schema would just as happily reject.
    const factor = Math.min(1, 1920 / Math.max(video.videoWidth, video.videoHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(video.videoWidth * factor); canvas.height = Math.round(video.videoHeight * factor);
    const context = canvas.getContext('2d');
    if (!context) throw Error('Image optimization is unavailable in this browser.');
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    let poster = '';
    for (const quality of [0.75, 0.6, 0.45, 0.3]) {
      poster = canvas.toDataURL('image/webp', quality);
      if (Math.ceil(poster.split(',')[1].length * 3 / 4) <= CUSTOM_WELCOME_MAX_BYTES) break;
    }
    return poster;
  } finally { URL.revokeObjectURL(url); }
}

/** Reads a File as a data: URL -- the one piece the upload call needs that readWelcomeVideoFile
 *  (pure validation, no I/O) deliberately doesn't do. */
export function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(Error('Could not read this file.'));
    reader.readAsDataURL(file);
  });
}
