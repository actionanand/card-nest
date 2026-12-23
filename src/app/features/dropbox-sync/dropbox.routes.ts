import type { CanDeactivateFn, Routes } from '@angular/router';
import { CardNestDropboxPage } from './dropbox-sync';
import { provideCardNestDropboxSession } from './dropbox-session';

const dismissDialog: CanDeactivateFn<CardNestDropboxPage> = (page) => {
  page.dismissDialog();
  return true;
};

export const dropboxRoutes: Routes = [
  {
    path: '',
    providers: provideCardNestDropboxSession(),
    children: [
      {
        path: '',
        pathMatch: 'full',
        component: CardNestDropboxPage,
        canDeactivate: [dismissDialog],
      },
      { path: 'callback', component: CardNestDropboxPage, canDeactivate: [dismissDialog] },
    ],
  },
];
