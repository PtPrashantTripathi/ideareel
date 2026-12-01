import { ICONS } from '@ideareel/catalog/browser';

// Lucide icons are 24x24 stroke icons; the catalog bakes their inner markup into generated/browser.ts. The markup is vendored,
// build-time data (never user input), so injecting it is safe.
export const Icon = ({ id, size, color, strokeWidth = 2 }: { id: string; size: number; color: string; strokeWidth?: number }) => {
  const inner = ICONS[id];
  if (inner === undefined) throw new Error(`unknown icon "${id}" (run pnpm catalog:build?)`);
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      dangerouslySetInnerHTML={{ __html: inner }}
    />
  );
};
