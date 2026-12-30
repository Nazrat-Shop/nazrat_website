import { describe, expect, it } from 'vitest';
import { getAnnouncementText } from './announcement';

describe('getAnnouncementText', () => {
  it('hides the removed 7-layer packaging promotions', () => {
    expect(getAnnouncementText('The 7-Layer Luxury Unboxing')).toBe('');
    expect(getAnnouncementText('Complimentary Premium 7-Layer Box Packaging')).toBe('');
  });

  it('keeps unrelated announcements and safely handles empty values', () => {
    expect(getAnnouncementText('  New collection is here  ')).toBe('New collection is here');
    expect(getAnnouncementText(null)).toBe('');
  });
});
