import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(__dirname, '..');
const localesDir = path.join(root, 'public/_locales');

describe('Store listing', () => {
  it('has a name, short description and full text for every language, within the store limits', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
    expect(manifest.name).toBe('__MSG_extName__');
    expect(manifest.description).toBe('__MSG_extDescription__');
    const locales = fs.readdirSync(localesDir).sort();
    expect(locales).toContain(manifest.default_locale);
    const texts = fs.readdirSync(path.join(root, 'store/locales')).sort();
    expect(texts).toEqual(locales.map((locale) => `${locale}.txt`).sort());
    for (const locale of locales) {
      const messages = JSON.parse(
        fs.readFileSync(path.join(localesDir, locale, 'messages.json'), 'utf8')
      );
      const name = messages.extName.message;
      const description = messages.extDescription.message;
      const text = fs.readFileSync(path.join(root, 'store/locales', `${locale}.txt`), 'utf8');
      expect(name.length, locale).toBeLessThanOrEqual(75);
      expect(name, locale).toContain('Second');
      expect(messages.extNameShort.message.length, locale).toBeLessThanOrEqual(45);
      expect(description.length, locale).toBeLessThanOrEqual(132);
      // Edge Add-ons policy 1.1.2 does not allow the names of other browsers
      expect(`${name} ${description} ${text}`, locale).not.toMatch(/Chrome|Firefox|Edge/);
    }
  });
});
