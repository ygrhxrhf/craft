import { describe, expect, it } from 'vitest';
import { serializeDocument } from './index';

const doc = (block: unknown) => ({ type: 'doc', content: [block] });

describe('media block export (G40)', () => {
  it('keeps audio as a markdown link and an HTML audio element', () => {
    const content = doc({ type: 'audioBlock', attrs: { src: 'https://x/a.mp3' } });
    expect(serializeDocument(content, 'markdown')).toBe('[音频](https://x/a.mp3)');
    expect(serializeDocument(content, 'html')).toContain('<audio controls src="https://x/a.mp3">');
  });

  it('keeps an image block as markdown image syntax instead of dropping it', () => {
    const content = doc({
      type: 'imageBlock',
      attrs: { src: 'https://x/cat.png', alt: '猫', uploaded: true, url: 'https://x/cat.png' },
    });
    expect(serializeDocument(content, 'markdown')).toBe('![猫](https://x/cat.png)');
  });

  it('keeps an image block between paragraphs, with empty alt when none was set', () => {
    const content = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: '前' }] },
        { type: 'imageBlock', attrs: { src: 'https://x/a.png', alt: null } },
        { type: 'paragraph', content: [{ type: 'text', text: '后' }] },
      ],
    };
    expect(serializeDocument(content, 'markdown')).toBe('前\n\n![](https://x/a.png)\n\n后');
  });

  it('falls back to the url attribute when src is missing, like the HTML export', () => {
    const content = doc({ type: 'imageBlock', attrs: { src: null, url: 'https://x/b.png', alt: 'b' } });
    expect(serializeDocument(content, 'markdown')).toBe('![b](https://x/b.png)');
  });

  it('carries the caption under the image instead of dropping it', () => {
    const content = doc({
      type: 'imageBlock',
      attrs: { src: 'https://x/c.png', alt: 'c', caption: '海边日落' },
    });
    expect(serializeDocument(content, 'markdown')).toBe('![c](https://x/c.png)\n\n*海边日落*');
  });

  it('keeps the legacy image node the HTML export already tolerates', () => {
    const content = doc({ type: 'image', attrs: { src: 'https://x/old.png', alt: '旧图' } });
    expect(serializeDocument(content, 'markdown')).toBe('![旧图](https://x/old.png)');
  });

  it('escapes brackets and backslashes in alt text', () => {
    const content = doc({
      type: 'imageBlock',
      attrs: { src: 'https://x/a.png', alt: '图 [1] \\ 说明' },
    });
    expect(serializeDocument(content, 'markdown')).toBe('![图 \\[1\\] \\\\ 说明](https://x/a.png)');
  });

  it('wraps a src containing spaces or parentheses in angle brackets', () => {
    const spaced = doc({ type: 'imageBlock', attrs: { src: 'https://x/my cat (1).png', alt: '猫' } });
    expect(serializeDocument(spaced, 'markdown')).toBe('![猫](<https://x/my cat (1).png>)');
    const plain = doc({ type: 'imageBlock', attrs: { src: 'https://x/a(1).png', alt: '' } });
    expect(serializeDocument(plain, 'markdown')).toBe('![](<https://x/a(1).png>)');
  });

  it('escapes asterisks in the caption and flattens its newlines', () => {
    const content = doc({
      type: 'imageBlock',
      attrs: { src: 'https://x/c.png', alt: 'c', caption: '海边 *日落*\n第二行' },
    });
    expect(serializeDocument(content, 'markdown')).toBe('![c](https://x/c.png)\n\n*海边 \\*日落\\* 第二行*');
  });

  it('never emits an empty image target: alt text survives, bare blocks vanish', () => {
    const withAlt = doc({ type: 'imageBlock', attrs: { src: null, url: '', alt: '丢失的图' } });
    expect(serializeDocument(withAlt, 'markdown')).toBe('丢失的图');
    const bare = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: '前' }] },
        { type: 'imageBlock', attrs: { src: null, url: null, alt: null } },
        { type: 'paragraph', content: [{ type: 'text', text: '后' }] },
      ],
    };
    expect(serializeDocument(bare, 'markdown')).toBe('前\n\n后');
  });

  it('keeps an inline image inside a paragraph instead of swallowing it', () => {
    const content = doc({
      type: 'paragraph',
      content: [
        { type: 'text', text: '看' },
        { type: 'image', attrs: { src: 'https://x/inline.png', alt: '内联图' } },
        { type: 'text', text: '这里' },
      ],
    });
    expect(serializeDocument(content, 'markdown')).toBe('看![内联图](https://x/inline.png)这里');
  });

  it('applies the same escaping to gallery images and skips empty ones', () => {
    const content = doc({
      type: 'imageGallery',
      attrs: {
        images: [
          { url: 'https://x/a b.png', alt: '[a]' },
          { url: '', src: null, alt: '' },
          { src: 'https://x/c.png', alt: 'c' },
        ],
      },
    });
    expect(serializeDocument(content, 'markdown')).toBe('![\\[a\\]](<https://x/a b.png>)\n\n![c](https://x/c.png)');
  });

  it('exports HTML blocks as a fenced source and a sandboxed iframe', () => {
    const content = doc({ type: 'htmlBlock', attrs: { html: '<b>hi</b>' } });
    expect(serializeDocument(content, 'markdown')).toContain('```html');
    expect(serializeDocument(content, 'html')).toContain('sandbox');
    expect(serializeDocument(content, 'html')).toContain('&lt;b&gt;hi&lt;/b&gt;');
  });
});
