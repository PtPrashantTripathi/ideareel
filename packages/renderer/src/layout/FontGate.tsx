import '@fontsource/fredoka/latin-600.css';
import '@fontsource/fredoka/latin-700.css';
import '@fontsource/inter/latin-400.css';
import '@fontsource/inter/latin-600.css';
import '@fontsource/inter/latin-700.css';
import { useEffect, useState, type ReactNode } from 'react';
import { continueRender, delayRender } from 'remotion';

// Text fitting measures real glyphs, so nothing may render until every font is loaded. delayRender holds the frame capture;
// children mount only after document.fonts reports the faces as loaded. (Frame purity: this is load-time, not per-frame, state.)
const FACES = ['600 64px Fredoka', '700 64px Fredoka', '400 32px Inter', '600 32px Inter', '700 32px Inter'];

export const FontGate = ({ children }: { children: ReactNode }) => {
  const [handle] = useState(() => delayRender('load fonts (Fredoka, Inter)', { timeoutInMilliseconds: 60_000 }));
  const [ready, setReady] = useState(false);
  useEffect(() => {
    Promise.all(FACES.map((face) => document.fonts.load(face)))
      .then(() => {
        setReady(true);
        continueRender(handle);
      })
      .catch((e: unknown) => {
        console.error('font loading failed', e);
        continueRender(handle);
      });
  }, [handle]);
  return ready ? <>{children}</> : null;
};
