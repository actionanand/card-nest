import { TestBed } from '@angular/core/testing';
import { webcrypto } from 'node:crypto';
import { SqliteDatabase } from '../data/sqlite-database';
import { ApplicationPinService } from './application-pin.service';

describe('Application PIN credential revision', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('advances after saved changes and removal, including when hasPin stays true', async () => {
    vi.stubGlobal('crypto', webcrypto);
    const run = vi.fn().mockResolvedValue(1);
    TestBed.configureTestingModule({
      providers: [{ provide: SqliteDatabase, useValue: { ready: () => true, run } }],
    });
    const pin = TestBed.inject(ApplicationPinService);
    const original = pin.credentialRevision();
    expect(await pin.changePin('', '1234')).toBe(true);
    expect(pin.credentialRevision()).toBe(original + 1);
    expect(await pin.changePin('0000', '5678')).toBe(false);
    run.mockRejectedValueOnce(new Error('Synthetic PIN write failure'));
    await expect(pin.changePin('1234', '5678')).rejects.toThrow('PIN write failure');
    expect(pin.credentialRevision()).toBe(original + 1);
    expect(await pin.changePin('1234', '5678')).toBe(true);
    expect(pin.hasPin()).toBe(true);
    expect(pin.credentialRevision()).toBe(original + 2);
    expect(await pin.disablePin('5678')).toBe(true);
    expect(pin.hasPin()).toBe(false);
    expect(pin.credentialRevision()).toBe(original + 3);
  });
});
