import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DestroyRef, Injector, inject, signal } from '@angular/core';
import {
  NavigationCancel,
  NavigationError,
  NavigationSkipped,
  NavigationStart,
} from '@angular/router';
import { Subject } from 'rxjs';
import { TestBed } from '@angular/core/testing';
import { LoadingService } from './loading.service';
import { AppLoader } from '../../shared/app-loader';

function deferred() {
  let resolve!: () => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<void>((succeed, fail) => {
    resolve = succeed;
    reject = fail;
  });
  return { promise, resolve, reject };
}

describe('Foreground loading ownership', () => {
  it('keeps startup and overlapping operations active independently', async () => {
    const loader = TestBed.inject(LoadingService);
    const startup = deferred();
    const save = deferred();
    loader.initialise(() => startup.promise);
    const saving = loader.run('Saving transaction…', () => save.promise);
    expect(loader.starting()).toBe(true);
    expect(loader.message()).toBe('Saving transaction…');
    startup.resolve();
    await loader.ready;
    expect(loader.starting()).toBe(false);
    expect(loader.active()).toBe(true);
    save.resolve();
    await saving;
    expect(loader.active()).toBe(false);
  });

  it('prevents repeated submissions and releases ownership even if the write fails', async () => {
    const loader = TestBed.inject(LoadingService);
    const owner = {};
    const request = deferred();
    const save = vi.fn(() => request.promise);
    const run = loader.submit(owner, 'save', 'Saving…', save);
    await loader.submit(owner, 'save', 'Saving…', save);
    expect(save).toHaveBeenCalledOnce();
    const navigation = loader.begin('Loading…', false);
    request.reject(new Error('Synthetic write failure'));
    await expect(run).rejects.toThrow('Synthetic write failure');
    expect(loader.blocksBack()).toBe(false);
    expect(loader.active()).toBe(true);
    navigation();
    navigation();
    expect(loader.active()).toBe(false);
  });
  it('releases only the router operation that was skipped, superseded or failed', () => {
    const loader = TestBed.inject(LoadingService);
    const events = new Subject<
      NavigationStart | NavigationCancel | NavigationError | NavigationSkipped
    >();
    TestBed.runInInjectionContext(() =>
      loader.connectRouter({ events }, inject(DestroyRef), inject(Injector)),
    );
    const finishWrite = loader.begin('Saving…');
    events.next(new NavigationStart(1, '/transactions'));
    events.next(new NavigationStart(2, '/reports'));
    events.next(new NavigationCancel(1, '/transactions', 'superseded'));
    expect(loader.message()).toBe('Loading reports…');
    events.next(new NavigationSkipped(3, '/reports', 'duplicate'));
    expect(loader.message()).toBe('Loading reports…');
    events.next(new NavigationError(2, '/reports', new Error('synthetic navigation failure')));
    expect(loader.message()).toBe('Saving…');
    finishWrite();
    expect(loader.active()).toBe(false);
  });
  it('keeps the draft confirmation accessible while navigation is awaiting a decision', async () => {
    const loader = TestBed.inject(LoadingService);
    const end = loader.begin('Loading reports…', false, 1);
    let answer!: (allowed: boolean) => void;
    const decision = new Promise<boolean>((resolve) => {
      answer = resolve;
    });
    const guard = loader.waitForNavigationDecision(1, decision);
    expect(loader.active()).toBe(false);
    answer(true);
    expect(await guard).toBe(true);
    expect(loader.message()).toBe('Loading reports…');
    end();
    expect(loader.active()).toBe(false);
  });

  it('announces slow work without retiring the write or enabling a duplicate', async () => {
    vi.useFakeTimers();
    try {
      const loader = TestBed.inject(LoadingService);
      const owner = {};
      const commit = deferred();
      const write = vi.fn(() => commit.promise);
      const pending = loader.submit(owner, 'write', 'Saving transaction…', write);
      expect(loader.takingLonger()).toBe(false);
      await vi.advanceTimersByTimeAsync(10000);
      expect(loader.takingLonger()).toBe(true);
      expect(loader.message()).toBe('Saving transaction…');
      expect(loader.canCancelNavigation()).toBe(false);
      loader.showRecovery();
      expect(loader.recoveryOpen()).toBe(true);
      expect(loader.blocksBack()).toBe(true);
      loader.keepWaiting();
      expect(loader.recoveryOpen()).toBe(false);
      expect(loader.active()).toBe(true);
      await loader.submit(owner, 'write', 'Saving transaction…', write);
      expect(write).toHaveBeenCalledOnce();
      commit.resolve();
      await pending;
      expect(loader.takingLonger()).toBe(false);
      expect(loader.active()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps recovery available for a never-settling write without opening the submission fence', async () => {
    vi.useFakeTimers();
    try {
      const loader = TestBed.inject(LoadingService);
      const owner = {};
      const write = vi.fn(
        () =>
          new Promise<void>(() => {
            /* Simulate an unresolved bridge call. */
          }),
      );
      void loader.submit(owner, 'write', 'Duplicating transaction…', write);
      await vi.advanceTimersByTimeAsync(60_000);
      loader.showRecovery();
      expect(loader.recoveryOpen()).toBe(true);
      expect(loader.active()).toBe(true);
      expect(loader.blocksBack()).toBe(true);
      await loader.submit(owner, 'write', 'Duplicating transaction…', write);
      expect(write).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('offers recovery only when foreground access is available and retains the write while hidden', async () => {
    const fixture = TestBed.createComponent(AppLoader);
    const element = fixture.nativeElement as HTMLElement;
    const loader = TestBed.inject(LoadingService);
    vi.useFakeTimers();
    try {
      const finish = loader.begin('Approving SMS…');
      fixture.detectChanges();
      await vi.advanceTimersByTimeAsync(10_000);
      fixture.detectChanges();
      const dialog = element.querySelector('dialog')!;
      const recovery = element.querySelector<HTMLButtonElement>(
        '[aria-controls="loader-recovery"]',
      )!;
      expect(dialog.open).toBe(true);
      expect(recovery.textContent).toContain('Recovery options');
      recovery.click();
      fixture.detectChanges();
      expect(element.querySelector<HTMLElement>('#loader-recovery')?.hidden).toBe(false);
      expect(element.textContent).toContain('before entering it again');
      fixture.componentRef.setInput('available', false);
      fixture.detectChanges();
      expect(dialog.open).toBe(false);
      expect(loader.blocksBack()).toBe(true);
      fixture.componentRef.setInput('available', true);
      fixture.detectChanges();
      await vi.advanceTimersByTimeAsync(75);
      fixture.detectChanges();
      expect(dialog.open).toBe(true);
      finish();
      fixture.detectChanges();
      expect(dialog.open).toBe(false);
    } finally {
      fixture.destroy();
      vi.useRealTimers();
    }
  });

  it('a late completion leaves a newer operation and its recovery state alone', async () => {
    vi.useFakeTimers();
    try {
      const loader = TestBed.inject(LoadingService);
      const first = deferred();
      const pending = loader.run('Saving transaction…', () => first.promise);
      await vi.advanceTimersByTimeAsync(10_000);
      loader.showRecovery();
      const endSecond = loader.begin('Saving a decision…');
      await vi.advanceTimersByTimeAsync(10_000);
      expect(loader.recoveryOpen()).toBe(false);
      loader.showRecovery();
      first.resolve();
      await pending;
      expect(loader.recoveryOpen()).toBe(true);
      expect(loader.message()).toBe('Saving a decision…');
      expect(loader.blocksBack()).toBe(true);
      endSecond();
      expect(loader.recoveryOpen()).toBe(false);
      expect(loader.active()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('cancels only the current navigation and waits for the router to settle it', () => {
    const loader = TestBed.inject(LoadingService);
    const events = new Subject<NavigationStart | NavigationCancel>();
    const abort = vi.fn(() =>
      events.next(new NavigationCancel(1, '/reports', 'cancelled by user')),
    );
    TestBed.runInInjectionContext(() =>
      loader.connectRouter(
        {
          events,
          currentNavigation: signal({ id: 1, abort }),
        },
        inject(DestroyRef),
        inject(Injector),
      ),
    );
    events.next(new NavigationStart(1, '/reports'));
    const endWrite = loader.begin('Saving…');
    loader.cancelNavigation();
    expect(abort).not.toHaveBeenCalled();
    endWrite();
    loader.cancelNavigation();
    expect(abort).toHaveBeenCalledOnce();
    expect(loader.active()).toBe(false);
  });
  it('keeps the essential spinner rotating even when decorative motion is disabled', () => {
    const styles = readFileSync(join(process.cwd(), 'src/app/shared/app-loader.scss'), 'utf8');
    expect(styles).toMatch(/animation:\s*loader-rotation 1s linear infinite/);
    expect(styles).toMatch(/animation-direction:\s*reverse/);
    expect(styles).not.toMatch(/animation(?:-name)?:\s*none\b/);
    expect(styles).not.toMatch(/animation-play-state:\s*paused\b/);
    // Other components retain their motion safeguards. This exception is scoped to the loader.
    expect(readFileSync(join(process.cwd(), 'src/app/app.scss'), 'utf8')).toContain(
      '@media (prefers-reduced-motion: reduce)',
    );
  });
});
