import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * G393: new media columns are stored under the official type name `media`;
 * only legacy columns still say `file`. The gallery cover rule must accept
 * both — it shares the embed gallery's rule (`galleryCoverOf`) so the two
 * surfaces cannot drift apart again.
 */
describe('gallery cover type name', () => {
  it('uses the shared cover rule instead of checking the legacy file type alone', () => {
    const view = readFileSync(
      join(process.cwd(), 'src/app/(app)/collections/[id]/GalleryView.tsx'),
      'utf8',
    );
    expect(view).toContain('galleryCoverOf');
    expect(view).not.toContain("property.type === 'file'");
  });
});
