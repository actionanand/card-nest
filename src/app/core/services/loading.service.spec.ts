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
});
