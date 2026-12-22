import React from 'react';

export interface ScreenshotCallout {
  /** Where the marker sits, in percent of the image's own width/height — tracks correctly at any size. */
  xPercent: number;
  yPercent: number;
  label: string;
}

/**
 * A real screenshot of this exact app, with numbered red markers pointing at the real buttons
 * named below it — not an icon standing in for the idea of a button. Percent-based positions mean
 * the markers stay on the right spot however large the image renders.
 */
export const AnnotatedScreenshot: React.FC<{ src: string; alt: string; callouts: ScreenshotCallout[] }> = ({ src, alt, callouts }) => {
  return (
    <div>
      <div className="relative w-full rounded-2xl overflow-hidden border border-jaman-border shadow-2xs bg-white">
        <img src={src} alt={alt} className="w-full h-auto block" />
        {callouts.map((c, i) => (
          <React.Fragment key={i}>
            <span
              className="absolute w-9 h-9 rounded-full border-[6px] border-rose-500/50 animate-ping"
              style={{ left: `${c.xPercent}%`, top: `${c.yPercent}%`, transform: 'translate(-50%, -50%)' }}
              aria-hidden="true"
            />
            <span
              className="absolute w-7 h-7 rounded-full bg-rose-600 text-white text-xs font-black flex items-center justify-center shadow-lg border-2 border-white"
              style={{ left: `${c.xPercent}%`, top: `${c.yPercent}%`, transform: 'translate(-50%, -50%)' }}
            >
              {i + 1}
            </span>
          </React.Fragment>
        ))}
      </div>
      <ol className="mt-2 space-y-1">
        {callouts.map((c, i) => (
          <li key={i} className="flex items-center gap-2 text-xs font-bold text-jaman-navy">
            <span className="w-5 h-5 rounded-full bg-rose-600 text-white flex items-center justify-center shrink-0 text-[10px]">{i + 1}</span>
            <span>{c.label}</span>
          </li>
        ))}
      </ol>
    </div>
  );
};

export default AnnotatedScreenshot;
