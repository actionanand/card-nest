import { EnvironmentInjector, inject, runInInjectionContext } from '@angular/core';
import { CanDeactivateFn, CanMatchFn, Router, Routes } from '@angular/router';
import { Capacitor } from '@capacitor/core';
import { platformRoutes } from './platform-routes';

interface DirtyTransactionEditor {
  canDeactivate(): boolean | Promise<boolean>;
}

const confirmTransactionDraft: CanDeactivateFn<DirtyTransactionEditor> = (component) =>
  component.canDeactivate();

const canUseBackupSuite: CanMatchFn = () =>
  Capacitor.getPlatform() !== 'android' ||
  Capacitor.isPluginAvailable('NgArManualBackup') ||
  inject(Router).createUrlTree(['/settings']);

function loadBackupRoutes() {
  const injector = inject(EnvironmentInjector);
  return import('./features/backup/backup.routes').then(({ backupRoutes }) =>
    runInInjectionContext(injector, backupRoutes),
  );
}

export const routes: Routes = [
  ...platformRoutes,
  {
    path: '',
    pathMatch: 'full',
    loadComponent: () =>
      import('./features/dashboard/dashboard').then((item) => item.DashboardPage),
  },
  {
    path: 'cards',
    loadComponent: () => import('./features/cards/cards').then((item) => item.CardsPage),
  },
  {
    path: 'transactions',
    canDeactivate: [confirmTransactionDraft],
    loadComponent: () =>
      import('./features/transactions/transactions').then((item) => item.TransactionsPage),
  },
  {
    path: 'categories',
    loadComponent: () =>
      import('./features/categories/categories').then((item) => item.CategoriesPage),
  },
  {
    path: 'reminders',
    loadComponent: () =>
      import('./features/reminders/reminders').then((item) => item.RemindersPage),
  },
  {
    path: 'reports',
    loadComponent: () => import('./features/reports/reports').then((item) => item.ReportsPage),
  },
  {
    path: 'category-spending',
    loadComponent: () =>
      import('./features/category-spending/category-spending').then(
        (item) => item.CategorySpendingPage,
      ),
  },
  {
    path: 'card-benefits',
    loadComponent: () =>
      import('./features/card-benefits/card-benefits').then((item) => item.CardBenefitsPage),
  },
  {
    path: 'card-usage',
    loadComponent: () =>
      import('./features/card-usage/card-usage').then((item) => item.CardUsagePage),
  },
  {
    path: 'settings',
    loadComponent: () => import('./features/settings/settings').then((item) => item.SettingsPage),
  },
  {
    path: 'help',
    loadComponent: () => import('./features/help/help').then((item) => item.HelpPage),
  },
  {
    path: 'sources',
    loadComponent: () => import('./features/sources/sources').then((item) => item.SourcesPage),
  },
  {
    path: 'wallets',
    loadComponent: () => import('./features/wallets/wallets').then((item) => item.WalletsPage),
  },
  {
    path: 'utilities',
    loadComponent: () =>
      import('./features/utilities/utilities').then((item) => item.UtilitiesPage),
  },
  {
    path: 'parking-memo',
    loadComponent: () =>
      import('./features/utilities/parking-memo/parking-memo').then((item) => item.ParkingMemo),
  },
  {
    path: 'bank-activity',
    loadComponent: () =>
      import('./features/bank-activity/bank-activity').then((item) => item.BankActivityPage),
  },
  {
    path: 'loans',
    loadComponent: () => import('./features/loans/loans').then((item) => item.LoansPage),
  },
  {
    path: 'payables',
    loadComponent: () => import('./features/payables/payables').then((item) => item.PayablesPage),
  },
  { path: 'settings/backup', canMatch: [canUseBackupSuite], loadChildren: loadBackupRoutes },
  { path: 'dropbox', canMatch: [canUseBackupSuite], loadChildren: loadBackupRoutes },
  { path: '**', redirectTo: '' },
];
