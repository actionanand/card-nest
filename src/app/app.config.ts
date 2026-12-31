import { LoadingService } from './core/services/loading.service';
import {
  ApplicationConfig,
  inject,
  provideAppInitializer,
  provideBrowserGlobalErrorListeners,
} from '@angular/core';
import { provideRouter } from '@angular/router';
import { SqliteDatabase } from './core/data/sqlite-database';
import { CardNestStore } from './core/services/card-nest-store';
import { NotificationService } from './core/services/notification.service';
import { ThemeService } from './core/services/theme.service';
import { ApplicationPinService } from './core/services/application-pin.service';
import { AppLockService } from './core/services/app-lock.service';
import { SensitiveCardDataService } from './core/services/sensitive-card-data.service';
import { DateFormatService } from './core/services/date-format.service';
import { CardExpiryService } from './core/services/card-expiry.service';
import { routes } from './app.routes';
import { UtilitiesService } from './features/utilities/utilities.service';
import { BankActivityService } from './features/bank-activity/bank-activity.service';
import { ConsumerWalletService } from './core/services/consumer-wallet.service';
import { ParkingMemoService } from './features/utilities/parking-memo/parking-memo.service';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideRouter(routes),
    provideAppInitializer(() => {
      const database = inject(SqliteDatabase);
      const store = inject(CardNestStore);
      const notifications = inject(NotificationService);
      const themes = inject(ThemeService);
      const pin = inject(ApplicationPinService);
      const appLock = inject(AppLockService);
      const cardSecrets = inject(SensitiveCardDataService);
      const dateFormats = inject(DateFormatService);
      const cardExpiry = inject(CardExpiryService);
      const utilities = inject(UtilitiesService);
      const bankActivity = inject(BankActivityService);
      const consumerWallets = inject(ConsumerWalletService);
      const parking = inject(ParkingMemoService);
      const initialiseStorage = database
        .initialise()
        .then(() =>
          Promise.allSettled([
            themes.initialise(),
            pin.initialise(),
            cardSecrets.initialise(),
            dateFormats.initialise(),
            cardExpiry.initialise(),
            store.initialisePreferences(),
            utilities.initialise(),
            bankActivity.initialise(),
          ]),
        )
        .then(() => appLock.initialise());
      inject(LoadingService).initialise(() =>
        initialiseStorage
          .then(() => consumerWallets.initialise().catch(() => undefined))
          .then(() => parking.initialise())
          .then(() => {
            notifications.setUtilityReminders(utilities.reminderTargets());
            return notifications.initialise(store.cards(), (cardId, reference) =>
              store.cardBillingDue(cardId, reference),
            );
          })
          .catch(() => undefined),
      );
    }),
  ],
};
