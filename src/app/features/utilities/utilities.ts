import { LoadingService, loadingOperation } from '../../core/services/loading.service';
import { AppDatePicker } from '../../shared/app-date-picker';
import { ProfileModal } from '../../shared/profile-modal';
import { ConfirmationDialog } from '../../shared/confirmation-dialog';
import { IndianPhoneInput } from '../../shared/indian-phone-input';
import { afterNextRender, Component, computed, inject, Injector, signal } from '@angular/core';
import { NgOptimizedImage } from '@angular/common';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { toSignal } from '@angular/core/rxjs-interop';
import { lpgEventChoices, lpgLifecycle } from './lpg-lifecycle';
import { AppSelectOption, AppSelectPicker } from '../../shared/app-select-picker';
import { AppIcon } from '../../shared/app-icon';
import { parseMoneyToMinor, formatMoney } from '../../core/services/money';
import { IndiaTodayClock } from '../../core/services/india-date';
import { AppDatePipe, DateFormatService } from '../../core/services/date-format.service';
import { SnackbarService } from '../../core/services/snackbar.service';
import { WhatsAppAppChooser } from '../../shared/whatsapp-app-chooser';
import { WhatsAppPackage, WhatsAppService } from './whatsapp.service';
import { CYLINDER_OPTIONS } from './data/cylinder-options';
import { GAS_SERVICE_TYPES, GasServiceType } from './data/lpg-providers';
import { MOBILE_PLAN_TYPES } from './data/mobile-plan-types';
import {
  normalizeIndianMobileNumber,
  normalizeInternationalPhoneNumber,
  UtilitiesService,
} from './utilities.service';
import {
  LpgEvent,
  LpgEventType,
  LpgProfile,
  MobileProfile,
  MobileRecharge,
  TvProfile,
  TvProvider,
  TvRecharge,
} from './utilities-model';
import {
  addCalendarDays,
  calendarDaysBetween,
  latestRechargeToClone,
  utilityOverview,
  validCalendarDate,
} from './utilities-calculations';

type UtilitySection = 'MOBILE' | 'GAS' | 'ELECTRICITY' | 'BROADBAND' | 'TV';

@Component({
  selector: 'app-utilities-page',
  imports: [
    AppDatePicker,
    ProfileModal,
    ConfirmationDialog,
    IndianPhoneInput,
    ReactiveFormsModule,
    NgOptimizedImage,
    AppIcon,
    AppSelectPicker,
    WhatsAppAppChooser,
    AppDatePipe,
  ],
  templateUrl: './utilities.html',
  styleUrl: './utilities.scss',
})
export class UtilitiesPage {
  readonly foregroundWork = inject(LoadingService);
  private readonly dates = inject(DateFormatService);
  readonly utilities = inject(UtilitiesService);
  private readonly whatsApp = inject(WhatsAppService);
  private readonly snackbar = inject(SnackbarService);
  private readonly dateClock = inject(IndiaTodayClock);
  private readonly injector = inject(Injector);
  private historyTrigger: HTMLElement | null = null;
  private historyRecordId: string | null = null;
  private lpgHistoryTrigger: HTMLElement | null = null;
  private lpgHistoryRecordId: string | null = null;
  readonly section = signal<UtilitySection>('MOBILE');
  readonly broadbandTvChoicesOpen = signal(false);
  readonly broadbandComingSoonOpen = signal(false);
  readonly tvProfileFormOpen = signal(false);
  readonly editingTvProfileId = signal<string | null>(null);
  readonly tvRechargeProfileId = signal<string | null>(null);
  readonly editingTvRechargeId = signal<string | null>(null);
  readonly tvValidityMode = signal<'DAYS' | 'END_DATE'>('DAYS');
  readonly gasType = signal<GasServiceType>('LPG');
  readonly mobileFormOpen = signal(false);
  readonly lpgFormOpen = signal(false);
  readonly editingMobileId = signal<string | null>(null);
  readonly editingLpgId = signal<string | null>(null);
  readonly rechargeProfileId = signal<string | null>(null);
  readonly editingRechargeId = signal<string | null>(null);
  readonly rechargeHistoryProfileId = signal<string | null>(null);
  readonly rechargeHistoryProfile = computed(() =>
    this.utilities
      .mobileProfiles()
      .find((profile) => profile.id === this.rechargeHistoryProfileId()),
  );
  readonly lpgEventProfileId = signal<string | null>(null);
  readonly editingLpgEventId = signal<string | null>(null);
  readonly lpgHistoryProfileId = signal<string | null>(null);
  readonly lpgHistoryProfile = computed(() =>
    this.utilities.lpgProfiles().find((profile) => profile.id === this.lpgHistoryProfileId()),
  );
  readonly lpgEventProfile = computed(() =>
    this.utilities.lpgProfiles().find((profile) => profile.id === this.lpgEventProfileId()),
  );
  readonly validityMode = signal<'DAYS' | 'END_DATE'>('DAYS');
  readonly cloneDuplicateWarning = signal(false);
  readonly error = signal<string | null>(null);
  readonly saving = signal(false);
  readonly deletion = signal<{
    id: string;
    kind:
      | 'RECHARGE'
      | 'LPG'
      | 'MOBILE_PROFILE'
      | 'LPG_PROFILE'
      | 'TV_PROFILE'
      | 'TV_RECHARGE'
      | 'TV_ARCHIVE'
      | 'TV_RESTORE'
      | 'MOBILE_ARCHIVE'
      | 'MOBILE_RESTORE'
      | 'LPG_ARCHIVE'
      | 'LPG_RESTORE';
    title: string;
    message: string;
    confirmLabel?: string;
  } | null>(null);
  readonly whatsappPackages = signal<readonly WhatsAppPackage[]>([]);
  readonly whatsappNumber = signal('');
  readonly whatsappMessage = signal('');
  readonly whatsappFallbackNumber = signal('');
  readonly overview = computed(() =>
    utilityOverview(
      this.utilities.mobileProfiles().map((profile) => ({
        profile,
        plans: this.utilities.rechargesFor(profile.id),
      })),
      this.utilities.lpgProfiles().map((profile) => ({
        profile,
        events: this.utilities.eventsFor(profile.id),
        estimatedUsageDays: profile.estimatedUsageDays,
      })),
      this.today,
    ),
  );
  readonly mobileProfiles = computed(() =>
    this.utilities.mobileProfiles().filter((item) => !item.archived),
  );
  readonly lpgProfiles = computed(() =>
    this.utilities.lpgProfiles().filter((item) => !item.archived),
  );
  readonly tvProfiles = computed(() =>
    this.utilities.tvProfiles().filter((item) => !item.archived),
  );
  readonly archivedTvProfiles = computed(() =>
    this.utilities.tvProfiles().filter((item) => item.archived),
  );
  readonly archivedMobileProfiles = computed(() =>
    this.utilities.mobileProfiles().filter((item) => item.archived),
  );
  readonly archivedLpgProfiles = computed(() =>
    this.utilities.lpgProfiles().filter((item) => item.archived),
  );
  readonly mobileOptions = this.utilities.operatorOptions;
  readonly subscriptionOptions = this.utilities.subscriptionOptions;
  readonly planOptions = this.utilities.mobilePlanOptions;
  readonly providerOptions = this.utilities.lpgProviderOptions;
  readonly tvProviderOptions = this.utilities.tvProviderOptions;
  readonly gasServiceOptions: readonly AppSelectOption[] = GAS_SERVICE_TYPES.map(
    ({ value, label }) => ({ value, label }),
  );
  readonly cylinderOptions = this.utilities.cylinderOptions;
  readonly lpgEventOptions = computed<readonly AppSelectOption[]>(() => {
    this.lpgEventChanges();
    const allowed = lpgEventChoices(
      this.utilities.eventsFor(this.lpgEventProfileId() ?? ''),
      this.lpgEventForm.controls.eventDate.value,
      this.editingLpgEventId() ?? undefined,
    );
    return this.utilities.lpgEventOptions.map((option) => ({
      ...option,
      disabled: !allowed.includes(option.value as LpgEventType),
    }));
  });
  readonly validityModeOptions: readonly AppSelectOption[] = [
    { value: 'DAYS', label: 'Validity in days' },
    { value: 'END_DATE', label: 'Last active date' },
  ];
  readonly mobileForm = new FormGroup({
    personName: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.maxLength(80)],
    }),
    subscriptionType: new FormControl<'PREPAID' | 'POSTPAID'>('PREPAID', { nonNullable: true }),
    operator: new FormControl<MobileProfile['operator']>('JIO', { nonNullable: true }),
    mobileNumber: new FormControl('', {
      nonNullable: true,
      validators: [Validators.pattern(/^(?:|[6-9]\d{9}|\+91[ -]?[6-9]\d{9})$/)],
    }),
  });
  readonly rechargeForm = new FormGroup({
    planType: new FormControl<MobileRecharge['planType']>('VOICE_DATA', { nonNullable: true }),
    amount: new FormControl('', { nonNullable: true }),
    startDate: new FormControl(this.today, { nonNullable: true, validators: Validators.required }),
    validityDays: new FormControl('30', { nonNullable: true }),
    endDate: new FormControl('', { nonNullable: true }),
    comment: new FormControl('', { nonNullable: true, validators: Validators.maxLength(300) }),
  });
  readonly lpgForm = new FormGroup({
    connectionName: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.maxLength(80)],
    }),
    provider: new FormControl<LpgProfile['provider']>('INDANE', { nonNullable: true }),
    commercial: new FormControl(false, { nonNullable: true }),
    mobileNumber: new FormControl('', {
      nonNullable: true,
      validators: [Validators.maxLength(10), Validators.pattern(/^(?:|[6-9]\d{9})$/)],
    }),
    connectionId: new FormControl('', { nonNullable: true, validators: Validators.maxLength(80) }),
    distributorId: new FormControl('', { nonNullable: true, validators: Validators.maxLength(80) }),
    distributorName: new FormControl('', {
      nonNullable: true,
      validators: Validators.maxLength(80),
    }),
    distributorContact: new FormControl('', {
      nonNullable: true,
      validators: [Validators.maxLength(80), Validators.pattern(/^(?:|\+?[0-9\s()-]+)$/)],
    }),
    distributorWhatsApp: new FormControl('', {
      nonNullable: true,
      validators: [Validators.maxLength(80), Validators.pattern(/^(?:|\+?[0-9\s()-]+)$/)],
    }),
    cylinderSize: new FormControl<LpgProfile['cylinderSize']>('NORMAL', { nonNullable: true }),
    estimatedUsageDays: new FormControl('25', {
      nonNullable: true,
      validators: [Validators.required, Validators.pattern(/^\d+$/)],
    }),
    notes: new FormControl('', { nonNullable: true, validators: Validators.maxLength(300) }),
  });
  readonly lpgEventForm = new FormGroup({
    eventType: new FormControl<LpgEventType>('STARTED', { nonNullable: true }),
    eventDate: new FormControl(this.today, { nonNullable: true, validators: Validators.required }),
    amount: new FormControl('', { nonNullable: true }),
    comment: new FormControl('', { nonNullable: true, validators: Validators.maxLength(300) }),
  });
  readonly tvForm = new FormGroup({
    displayName: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.maxLength(80)],
    }),
    provider: new FormControl<TvProvider>('SUN', { nonNullable: true }),
    otherProviderName: new FormControl('', {
      nonNullable: true,
      validators: [Validators.maxLength(80)],
    }),
    customerId: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(80)] }),
    mobileNumber: new FormControl('', {
      nonNullable: true,
      validators: [Validators.pattern(/^(?:|[6-9]\d{9}|\+91[ -]?[6-9]\d{9})$/)],
    }),
  });
  readonly tvRechargeForm = new FormGroup({
    amount: new FormControl('', { nonNullable: true }),
    startDate: new FormControl(this.today, {
      nonNullable: true,
      validators: [Validators.required],
    }),
    validityDays: new FormControl('30', { nonNullable: true }),
    endDate: new FormControl('', { nonNullable: true }),
    notes: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(300)] }),
  });
  private readonly lpgEventChanges = toSignal(this.lpgEventForm.valueChanges);

  get today(): string {
    return this.dateClock.today();
  }

  money(amountMinor: number): string {
    return formatMoney(amountMinor, 'INR');
  }
  value(event: Event): string {
    return (event.target as HTMLInputElement).value;
  }

  hasWhatsAppNumber(value?: string): boolean {
    if (!value) return false;
    return !!normalizeInternationalPhoneNumber(value);
  }

  startAddMobile(): void {
    this.error.set(null);
    this.editingMobileId.set(null);
    this.mobileForm.reset({
      personName: '',
      subscriptionType: 'PREPAID',
      operator: 'JIO',
      mobileNumber: '',
    });
    this.mobileFormOpen.set(true);
  }

  editMobile(profile: MobileProfile): void {
    this.error.set(null);
    this.editingMobileId.set(profile.id);
    let mobileNumber = profile.mobileNumber ?? '';
    try {
      mobileNumber = normalizeIndianMobileNumber(mobileNumber)?.slice(4) ?? '';
    } catch {
      /* Preserve malformed legacy data for explicit correction. */
    }
    this.mobileForm.reset({
      personName: profile.personName,
      subscriptionType: profile.subscriptionType,
      operator: profile.operator,
      mobileNumber,
    });
    this.mobileFormOpen.set(true);
  }

  @loadingOperation('Saving mobile profile…')
  async saveMobile(event: Event): Promise<void> {
    event.preventDefault();
    this.mobileForm.markAllAsTouched();
    if (this.mobileForm.invalid || this.saving()) return;
    this.saving.set(true);
    this.error.set(null);
    try {
      await this.utilities.saveMobileProfile({
        ...this.mobileForm.getRawValue(),
        id: this.editingMobileId() ?? undefined,
      });
      this.mobileFormOpen.set(false);
      this.snackbar.show('Mobile profile saved.', 'SUCCESS');
    } catch (error: unknown) {
      this.error.set(error instanceof Error ? error.message : 'Mobile profile could not be saved.');
    } finally {
      this.saving.set(false);
    }
  }

  archiveMobile(profile: MobileProfile): void {
    this.requestMobileArchive(profile, true);
  }

  requestMobileArchive(profile: MobileProfile, archived: boolean): void {
    if (this.saving()) return;
    this.error.set(null);
    this.deletion.set({
      id: profile.id,
      kind: archived ? 'MOBILE_ARCHIVE' : 'MOBILE_RESTORE',
      title: archived ? 'Archive mobile profile?' : 'Restore mobile profile?',
      message: archived
        ? `Archive ${profile.personName}? The profile becomes inactive; its recharge history is preserved.`
        : `Restore ${profile.personName}? The profile and saved recharge history will become active again.`,
      confirmLabel: archived ? 'Archive profile' : 'Restore profile',
    });
  }

  openRechargeHistory(profile: MobileProfile): void {
    if (this.saving()) return;
    this.historyRecordId = null;
    this.historyTrigger =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.error.set(null);
    this.rechargeHistoryProfileId.set(profile.id);
  }

  closeRechargeHistory(): void {
    if (this.saving()) return;
    this.rechargeHistoryProfileId.set(null);
    afterNextRender(
      () => {
        if (this.historyTrigger?.isConnected) this.historyTrigger.focus();
      },
      { injector: this.injector },
    );
  }

  requestMobileDeletion(profile: MobileProfile): void {
    if (this.saving()) return;
    this.error.set(null);
    const count = this.utilities.rechargesFor(profile.id).length;
    this.deletion.set({
      id: profile.id,
      kind: 'MOBILE_PROFILE',
      title: 'Permanently delete mobile profile?',
      message: `Delete ${profile.personName} (${profile.operator}) and all ${count} saved recharge records? The complete recharge history will be permanently deleted. This cannot be undone. Other profiles and financial records are not affected.`,
    });
  }

  startRecharge(profile: MobileProfile): void {
    if (this.saving()) return;
    this.error.set(null);
    this.cloneDuplicateWarning.set(false);
    this.editingRechargeId.set(null);
    this.rechargeProfileId.set(profile.id);
    this.validityMode.set('DAYS');
    this.rechargeForm.reset({
      planType: 'VOICE_DATA',
      amount: '',
      startDate: this.utilities.suggestedRechargeStart(profile.id),
      validityDays: '30',
      endDate: '',
      comment: '',
    });
  }

  cloneRechargeSource(profile: MobileProfile): MobileRecharge | null {
    if (profile.archived) return null;
    return latestRechargeToClone(this.utilities.rechargesFor(profile.id), this.today);
  }

  cloneRecharge(profile: MobileProfile): void {
    if (this.saving()) return;
    const source = this.cloneRechargeSource(profile);
    if (!source) return;
    const startDate = this.today;
    const validityDays = calendarDaysBetween(source.startDate, source.endDate) + 1;
    if (!Number.isSafeInteger(validityDays) || validityDays <= 0) return;
    this.startRecharge(profile);
    this.rechargeForm.reset({
      planType: source.planType,
      amount: source.amountMinor === undefined ? '' : String(source.amountMinor / 100),
      startDate,
      validityDays: String(validityDays),
      endDate: '',
      comment: source.comment ?? '',
    });
    this.validityMode.set('DAYS');
    this.cloneDuplicateWarning.set(
      this.utilities
        .rechargesFor(profile.id)
        .some(
          (recharge) => recharge.startDate === startDate && recharge.planType === source.planType,
        ),
    );
  }

  closeRecharge(): void {
    if (this.saving()) return;
    this.rechargeProfileId.set(null);
    this.error.set(null);
    this.cloneDuplicateWarning.set(false);
    this.restoreHistoryFocus();
  }

  editRecharge(recharge: MobileRecharge): void {
    if (this.saving()) return;
    this.historyRecordId = recharge.id;
    this.error.set(null);
    this.editingRechargeId.set(recharge.id);
    this.rechargeProfileId.set(recharge.profileId);
    this.validityMode.set('END_DATE');
    this.rechargeForm.reset({
      planType: recharge.planType,
      amount: recharge.amountMinor === undefined ? '' : String(recharge.amountMinor / 100),
      startDate: recharge.startDate,
      validityDays: String(calendarDaysBetween(recharge.startDate, recharge.endDate) + 1),
      endDate: recharge.endDate,
      comment: recharge.comment ?? '',
    });
  }

  @loadingOperation('Saving recharge…')
  async saveRecharge(event: Event): Promise<void> {
    event.preventDefault();
    if (this.saving()) return;
    this.rechargeForm.markAllAsTouched();
    if (this.rechargeForm.invalid) {
      this.error.set('Check the recharge dates and comment.');
      return;
    }
    const value = this.rechargeForm.getRawValue();
    const amountMinor = value.amount.trim() ? parseMoneyToMinor(value.amount) : undefined;
    if (
      value.amount.trim() &&
      (amountMinor === null || amountMinor === undefined || amountMinor < 0)
    ) {
      this.error.set('Enter a valid INR recharge amount.');
      return;
    }
    this.saving.set(true);
    this.error.set(null);
    try {
      await this.utilities.saveRecharge({
        id: this.editingRechargeId() ?? undefined,
        profileId: this.rechargeProfileId()!,
        planType: value.planType,
        amountMinor: amountMinor ?? undefined,
        startDate: value.startDate,
        validityDays: this.validityMode() === 'DAYS' ? Number(value.validityDays) : undefined,
        endDate: this.validityMode() === 'END_DATE' ? value.endDate : undefined,
        comment: value.comment,
      });
      this.rechargeProfileId.set(null);
      this.restoreHistoryFocus();
    } catch (error: unknown) {
      this.error.set(error instanceof Error ? error.message : 'Recharge could not be saved.');
    } finally {
      this.saving.set(false);
    }
  }

  async deleteRecharge(recharge: MobileRecharge): Promise<void> {
    if (this.saving()) return;
    this.historyRecordId = recharge.id;
    this.error.set(null);
    this.deletion.set({
      id: recharge.id,
      kind: 'RECHARGE',
      title: 'Delete recharge record?',
      message: `Remove the recharge starting ${this.dates.format(recharge.startDate)} from saved history?`,
    });
  }

  rechargeEndDatePreview(): string {
    const value = this.rechargeForm.getRawValue();
    if (this.validityMode() !== 'DAYS') return value.endDate;
    const days = Number(value.validityDays);
    return validCalendarDate(value.startDate) && Number.isSafeInteger(days) && days > 0
      ? addCalendarDays(value.startDate, days - 1)
      : 'Enter a positive number of days';
  }

  startAddLpg(): void {
    this.error.set(null);
    this.editingLpgId.set(null);
    this.lpgForm.reset({
      connectionName: '',
      provider: 'INDANE',
      commercial: false,
      mobileNumber: '',
      connectionId: '',
      distributorId: '',
      distributorName: '',
      distributorContact: '',
      distributorWhatsApp: '',
      cylinderSize: 'NORMAL',
      estimatedUsageDays: '25',
      notes: '',
    });
    this.lpgFormOpen.set(true);
  }

  editLpg(profile: LpgProfile): void {
    this.error.set(null);
    this.editingLpgId.set(profile.id);
    this.lpgForm.reset({
      connectionName: profile.connectionName,
      provider: profile.provider,
      commercial: profile.commercial,
      mobileNumber: profile.mobileNumber?.replace(/^\+91-?/, '') ?? '',
      connectionId: profile.connectionId ?? '',
      distributorId: profile.distributorId ?? '',
      distributorName: profile.distributorName ?? '',
      distributorContact: profile.distributorContact ?? '',
      distributorWhatsApp: profile.distributorWhatsApp ?? '',
      cylinderSize: profile.cylinderSize,
      estimatedUsageDays: String(profile.estimatedUsageDays),
      notes: profile.notes ?? '',
    });
    this.lpgFormOpen.set(true);
  }

  @loadingOperation('Saving LPG connection…')
  async saveLpg(event: Event): Promise<void> {
    event.preventDefault();
    this.lpgForm.markAllAsTouched();
    if (this.lpgForm.invalid || this.saving()) return;
    const value = this.lpgForm.getRawValue();
    this.saving.set(true);
    this.error.set(null);
    try {
      await this.utilities.saveLpgProfile({
        ...value,
        id: this.editingLpgId() ?? undefined,
        estimatedUsageDays: Number(value.estimatedUsageDays),
      });
      this.lpgFormOpen.set(false);
      this.snackbar.show('LPG connection saved.', 'SUCCESS');
    } catch (error: unknown) {
      this.error.set(error instanceof Error ? error.message : 'LPG connection could not be saved.');
    } finally {
      this.saving.set(false);
    }
  }

  archiveLpg(profile: LpgProfile): void {
    this.requestLpgArchive(profile, true);
  }

  requestLpgArchive(profile: LpgProfile, archived: boolean): void {
    if (this.saving()) return;
    this.error.set(null);
    this.deletion.set({
      id: profile.id,
      kind: archived ? 'LPG_ARCHIVE' : 'LPG_RESTORE',
      title: archived ? 'Archive LPG connection?' : 'Restore LPG connection?',
      message: archived
        ? `Archive ${profile.connectionName}? Its cylinder events will remain saved.`
        : `Restore ${profile.connectionName}? The connection and its cylinder history will become active again.`,
      confirmLabel: archived ? 'Archive connection' : 'Restore connection',
    });
  }

  startLpgEvent(profile: LpgProfile, eventType: LpgEventType = 'STARTED'): void {
    if (this.saving() || !this.canRecordLpgEvent(profile, eventType)) return;
    this.error.set(null);
    this.editingLpgEventId.set(null);
    this.lpgEventProfileId.set(profile.id);
    this.lpgEventForm.reset({
      eventType,
      eventDate: this.today,
      amount: '',
      comment: '',
    });
  }

  editLpgEvent(event: LpgEvent): void {
    if (this.saving()) return;
    this.lpgHistoryRecordId = event.id;
    this.error.set(null);
    this.editingLpgEventId.set(event.id);
    this.lpgEventProfileId.set(event.profileId);
    this.lpgEventForm.reset({
      eventType: event.eventType,
      eventDate: event.eventDate,
      amount: event.amountMinor === undefined ? '' : String(event.amountMinor / 100),
      comment: event.comment ?? '',
    });
  }

  @loadingOperation('Saving LPG activity…')
  async saveLpgEvent(event: Event): Promise<void> {
    event.preventDefault();
    if (this.saving()) return;
    this.lpgEventForm.markAllAsTouched();
    if (this.lpgEventForm.invalid) {
      this.error.set('Check the event date and comment.');
      return;
    }
    const value = this.lpgEventForm.getRawValue();
    if (
      !lpgEventChoices(
        this.utilities.eventsFor(this.lpgEventProfileId() ?? ''),
        value.eventDate,
        this.editingLpgEventId() ?? undefined,
      ).includes(value.eventType)
    ) {
      this.error.set(
        'This event conflicts with the cylinder history. Choose a valid event/date or correct the affected history first.',
      );
      return;
    }
    const amountMinor = value.amount.trim() ? parseMoneyToMinor(value.amount) : undefined;
    if (
      value.amount.trim() &&
      (amountMinor === null || amountMinor === undefined || amountMinor < 0)
    ) {
      this.error.set('Enter a valid INR amount.');
      return;
    }
    this.saving.set(true);
    this.error.set(null);
    try {
      await this.utilities.saveLpgEvent({
        id: this.editingLpgEventId() ?? undefined,
        profileId: this.lpgEventProfileId()!,
        eventType: value.eventType,
        eventDate: value.eventDate,
        amountMinor: amountMinor ?? undefined,
        comment: value.comment,
      });
      this.lpgEventProfileId.set(null);
      this.restoreLpgHistoryFocus();
    } catch (error: unknown) {
      this.error.set(error instanceof Error ? error.message : 'Cylinder event could not be saved.');
    } finally {
      this.saving.set(false);
    }
  }

  async deleteLpgEvent(event: LpgEvent): Promise<void> {
    if (this.saving()) return;
    this.lpgHistoryRecordId = event.id;
    this.error.set(null);
    this.deletion.set({
      id: event.id,
      kind: 'LPG',
      title: 'Delete cylinder event?',
      message: `Remove the cylinder event on ${this.dates.format(event.eventDate)} from Utilities history?`,
    });
  }

  canRecordLpgEvent(profile: LpgProfile, type: LpgEventType): boolean {
    return (
      !profile.archived &&
      lpgEventChoices(this.utilities.eventsFor(profile.id), this.today).includes(type)
    );
  }

  closeLpgEvent(): void {
    if (this.saving()) return;
    this.lpgEventProfileId.set(null);
    this.error.set(null);
    this.restoreLpgHistoryFocus();
  }

  openLpgHistory(profile: LpgProfile): void {
    if (this.saving()) return;
    this.error.set(null);
    this.lpgHistoryRecordId = null;
    this.lpgHistoryTrigger =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.lpgHistoryProfileId.set(profile.id);
  }

  closeLpgHistory(): void {
    if (this.saving()) return;
    this.lpgHistoryProfileId.set(null);
    afterNextRender(
      () => {
        if (this.lpgHistoryTrigger?.isConnected) this.lpgHistoryTrigger.focus();
      },
      { injector: this.injector },
    );
  }

  private restoreLpgHistoryFocus(): void {
    if (!this.lpgHistoryProfileId()) return;
    afterNextRender(
      () => {
        const preferred = document.getElementById('lpg-history-edit-' + this.lpgHistoryRecordId);
        const target =
          preferred && !preferred.matches(':disabled')
            ? preferred
            : document.querySelector<HTMLElement>('.lpg-history button:not(:disabled)');
        target?.focus();
      },
      { injector: this.injector },
    );
  }

  requestLpgDeletion(profile: LpgProfile): void {
    if (this.saving()) return;
    this.error.set(null);
    this.deletion.set({
      id: profile.id,
      kind: 'LPG_PROFILE',
      title: 'Permanently delete LPG connection?',
      message: `Delete ${profile.connectionName} (${profile.provider}) and all ${this.utilities.eventsFor(profile.id).length} saved cylinder events? The complete connection history will be permanently deleted. This cannot be undone. Other utility profiles, SMS and financial records are not affected.`,
    });
  }

  lpgStatus(profile: LpgProfile): string {
    const state = lpgLifecycle(
      this.utilities.eventsFor(profile.id).filter((event) => event.eventDate <= this.today),
    ).state;
    return {
      UNSTARTED: 'No cylinder started',
      IN_USE: 'Cylinder in use',
      EMPTY: 'Empty confirmed',
      RECEIVED: 'Refill received · not started',
    }[state];
  }

  lpgHistoryWarning(profile: LpgProfile): string {
    return lpgLifecycle(this.utilities.eventsFor(profile.id)).conflicts.length
      ? 'Legacy history has sequence conflicts. Records are preserved; correct the affected events before adding conflicting changes.'
      : '';
  }

  @loadingOperation('Deleting utility record…')
  async confirmDeletion(): Promise<void> {
    const choice = this.deletion();
    if (!choice || this.saving()) return;
    this.saving.set(true);
    this.error.set(null);
    try {
      if (choice.kind === 'RECHARGE') await this.utilities.deleteRecharge(choice.id);
      else if (choice.kind === 'TV_PROFILE') await this.utilities.deleteTvProfile(choice.id);
      else if (choice.kind === 'TV_RECHARGE') await this.utilities.deleteTvRecharge(choice.id);
      else if (choice.kind === 'TV_ARCHIVE' || choice.kind === 'TV_RESTORE') {
        await this.utilities.setTvArchived(choice.id, choice.kind === 'TV_ARCHIVE');
      } else if (choice.kind === 'MOBILE_ARCHIVE' || choice.kind === 'MOBILE_RESTORE') {
        await this.utilities.setMobileArchived(choice.id, choice.kind === 'MOBILE_ARCHIVE');
      } else if (choice.kind === 'LPG_ARCHIVE' || choice.kind === 'LPG_RESTORE') {
        await this.utilities.setLpgArchived(choice.id, choice.kind === 'LPG_ARCHIVE');
      } else if (choice.kind === 'MOBILE_PROFILE') {
        await this.utilities.deleteMobileProfile(choice.id);
        if (this.rechargeHistoryProfileId() === choice.id) this.rechargeHistoryProfileId.set(null);
        afterNextRender(() => document.getElementById('add-mobile-profile')?.focus(), {
          injector: this.injector,
        });
      } else if (choice.kind === 'LPG_PROFILE') {
        await this.utilities.deleteLpgProfile(choice.id);
        if (this.lpgHistoryProfileId() === choice.id) this.lpgHistoryProfileId.set(null);
        afterNextRender(() => document.getElementById('add-lpg-profile')?.focus(), {
          injector: this.injector,
        });
      } else await this.utilities.deleteLpgEvent(choice.id);
      this.deletion.set(null);
      this.restoreHistoryFocus();
      this.restoreLpgHistoryFocus();
      const successMessage: Record<typeof choice.kind, string> = {
        RECHARGE: 'Recharge removed from history.',
        LPG: 'Cylinder event deleted.',
        MOBILE_PROFILE: 'Mobile profile and recharge history permanently deleted.',
        LPG_PROFILE: 'LPG connection and cylinder history permanently deleted.',
        TV_PROFILE: 'TV profile and tracker history deleted. Financial records were preserved.',
        TV_RECHARGE: 'TV recharge removed from tracker history.',
        TV_ARCHIVE: 'TV profile archived. Recharge history is kept.',
        TV_RESTORE: 'TV profile restored.',
        MOBILE_ARCHIVE: 'Mobile profile archived. Recharge history is kept.',
        MOBILE_RESTORE: 'Mobile profile restored.',
        LPG_ARCHIVE: 'LPG connection archived. Cylinder history is kept.',
        LPG_RESTORE: 'LPG connection restored.',
      };
      const destructive = choice.kind === 'TV_PROFILE' || choice.kind === 'TV_RECHARGE';
      this.snackbar.show(successMessage[choice.kind], destructive ? 'WARNING' : 'INFO');
    } catch (error: unknown) {
      this.error.set(error instanceof Error ? error.message : 'The record could not be deleted.');
    } finally {
      this.saving.set(false);
    }
  }

  cancelDeletion(): void {
    if (this.saving()) return;
    this.deletion.set(null);
    this.restoreHistoryFocus();
    this.restoreLpgHistoryFocus();
  }

  private restoreHistoryFocus(): void {
    if (!this.rechargeHistoryProfileId()) return;
    afterNextRender(
      () => {
        const preferred = document.getElementById('recharge-history-edit-' + this.historyRecordId);
        const target =
          preferred && !preferred.matches(':disabled')
            ? preferred
            : document.querySelector<HTMLElement>('.recharge-history button:not(:disabled)');
        target?.focus();
      },
      { injector: this.injector },
    );
  }

  openWhatsApp(number?: string): void {
    if (!number) return;
    const result = this.whatsApp.open(number);
    if (result.result === 'CHOOSER') {
      this.whatsappNumber.set(number);
      this.whatsappPackages.set(result.packages);
    } else if (result.result === 'BROWSER_FALLBACK') {
      this.whatsappNumber.set(number);
      this.whatsappFallbackNumber.set(number);
    } else if (result.result === 'INVALID') {
      this.snackbar.show('Save a valid +91 mobile number to open WhatsApp.', 'WARNING');
    } else if (result.result === 'BLOCKED') {
      this.snackbar.show('WhatsApp could not be opened on this device.', 'WARNING');
    }
  }

  chooseWhatsApp(packageName: WhatsAppPackage): void {
    if (!this.whatsApp.choose(this.whatsappNumber(), this.whatsappMessage(), packageName))
      this.snackbar.show('WhatsApp could not be opened. Try the browser link.', 'WARNING');
    this.whatsappPackages.set([]);
  }

  mobilePlans(profile: MobileProfile): readonly MobileRecharge[] {
    return this.utilities
      .rechargesFor(profile.id)
      .slice()
      .sort((left, right) => right.startDate.localeCompare(left.startDate));
  }

  activeMobilePlans(profile: MobileProfile): readonly MobileRecharge[] {
    return this.mobilePlans(profile).filter(
      (plan) => plan.startDate <= this.today && plan.endDate >= this.today,
    );
  }

  scheduledMobilePlans(profile: MobileProfile): readonly MobileRecharge[] {
    return this.mobilePlans(profile)
      .filter((plan) => plan.startDate > this.today)
      .sort((left, right) => left.startDate.localeCompare(right.startDate));
  }

  planStatus(recharge: MobileRecharge): string {
    return recharge.startDate > this.today
      ? 'Scheduled'
      : recharge.endDate < this.today
        ? 'Expired'
        : 'Active';
  }

  planPeriodText(recharge: MobileRecharge): string {
    if (recharge.startDate > this.today)
      return `Scheduled · starts in ${calendarDaysBetween(this.today, recharge.startDate)} days`;
    if (recharge.endDate < this.today)
      return `Expired ${calendarDaysBetween(recharge.endDate, this.today)} days ago`;
    const remaining = calendarDaysBetween(this.today, recharge.endDate);
    return remaining === 0 ? 'Last active day today' : `${remaining} days remaining`;
  }

  planTypeLabel(value: MobileRecharge['planType']): string {
    return MOBILE_PLAN_TYPES.find((item) => item.value === value)?.label ?? 'Recharge plan';
  }

  cylinderSizeLabel(
    value: NonNullable<LpgEvent['cylinderSize']> | LpgProfile['cylinderSize'],
  ): string {
    return CYLINDER_OPTIONS.find((item) => item.value === value)?.label ?? 'Cylinder';
  }

  lpgEventLabel(value: LpgEventType): string {
    return (
      this.utilities.lpgEventOptions.find((item) => item.value === value)?.label ?? 'Cylinder event'
    );
  }

  lpgDaysToCheck(profile: LpgProfile): number | null {
    return this.utilities.lpgSummary(profile, this.today).estimatedDaysToCheck;
  }

  lpgCheckLabel(profile: LpgProfile): string {
    const days = this.lpgDaysToCheck(profile);
    return days === null
      ? 'Start a cylinder'
      : days <= 0
        ? 'Check now · estimate'
        : `In ${days} days`;
  }

  lpgCheckDue(profile: LpgProfile): boolean {
    const days = this.lpgDaysToCheck(profile);
    return (
      days !== null &&
      days <= 0 &&
      !this.utilities.lpgSummary(profile, this.today).currentCylinderEmpty
    );
  }

  lpgAverageDuration(profile: LpgProfile): number | null {
    return this.utilities.lpgSummary(profile, this.today).averageCompletedDuration;
  }

  lpgLastCompletedDuration(profile: LpgProfile): number | null {
    return this.utilities.lpgSummary(profile, this.today).completedCylinderDurations.at(-1) ?? null;
  }

  lpgEmptyWait(profile: LpgProfile): number | null {
    return this.utilities.lpgSummary(profile, this.today).emptyToReplacementDays.at(-1) ?? null;
  }

  lpgHistory(profile: LpgProfile): readonly LpgEvent[] {
    return this.utilities
      .eventsFor(profile.id)
      .slice()
      .sort((left, right) => right.eventDate.localeCompare(left.eventDate));
  }

  statusLabel(profile: MobileProfile): string {
    const summary = this.utilities.mobileSummary(profile, this.today);
    if (summary.status === 'ACTIVE' && !summary.callingCoverageActive && summary.dataActive)
      return 'Data active · No recorded calling plan';
    return {
      ACTIVE: 'Active',
      NO_ACTIVE: 'No active subscription',
      SCHEDULED: 'Scheduled',
      UNKNOWN: 'Unknown',
    }[summary.status];
  }

  statusClass(profile: MobileProfile): string {
    const summary = this.utilities.mobileSummary(profile, this.today);
    if (summary.status === 'ACTIVE' && summary.dataActive && !summary.callingCoverageActive)
      return 'attention';
    return summary.status === 'ACTIVE'
      ? 'active'
      : summary.status === 'SCHEDULED'
        ? 'scheduled'
        : summary.status === 'UNKNOWN'
          ? 'unknown'
          : 'attention';
  }

  callingWarning(profile: MobileProfile): string | null {
    if (profile.subscriptionType === 'POSTPAID') return null;
    const summary = this.utilities.mobileSummary(profile, this.today);
    if (
      summary.callingCoverageActive &&
      summary.daysUntilCallingEnd !== null &&
      summary.daysUntilCallingEnd <= 10
    )
      return `Outgoing calling plan expires in ${summary.daysUntilCallingEnd} days`;
    if (!summary.callingCoverageActive && summary.daysWithoutCalling !== null)
      return `No recorded calling plan for ${summary.daysWithoutCalling} days`;
    return null;
  }

  openBroadbandTvChooser(): void {
    this.broadbandTvChoicesOpen.set(true);
  }

  closeBroadbandTvChooser(): void {
    this.broadbandTvChoicesOpen.set(false);
  }

  chooseBroadband(): void {
    this.broadbandTvChoicesOpen.set(false);
    this.broadbandComingSoonOpen.set(true);
  }

  chooseTv(): void {
    this.broadbandTvChoicesOpen.set(false);
    this.section.set('TV');
  }

  tvProviderLabel(profile: TvProfile): string {
    if (profile.provider === 'OTHER') return profile.otherProviderName || 'Other';
    return (
      this.tvProviderOptions.find((item) => item.value === profile.provider)?.label ?? 'TV provider'
    );
  }

  tvProfileRecharges(profile: TvProfile): readonly TvRecharge[] {
    return this.utilities
      .tvRechargesFor(profile.id)
      .slice()
      .sort((a, b) => b.startDate.localeCompare(a.startDate));
  }

  tvRechargeHistory(profile: TvProfile): readonly TvRecharge[] {
    return this.tvProfileRecharges(profile).slice(0, 10);
  }

  canAddTvRecharge(profile: TvProfile): boolean {
    return !this.currentTvRecharge(profile) && !this.scheduledTvRecharge(profile);
  }

  currentTvRecharge(profile: TvProfile): TvRecharge | undefined {
    return this.tvProfileRecharges(profile).find(
      (recharge) => recharge.startDate <= this.today && recharge.endDate >= this.today,
    );
  }

  scheduledTvRecharge(profile: TvProfile): TvRecharge | undefined {
    return this.tvProfileRecharges(profile)
      .filter((recharge) => recharge.startDate > this.today)
      .sort((left, right) => left.startDate.localeCompare(right.startDate))[0];
  }

  private latestExpiredTvRecharge(profile: TvProfile): TvRecharge | undefined {
    return this.tvProfileRecharges(profile).find((recharge) => recharge.endDate < this.today);
  }

  latestTvRecharge(profile: TvProfile): TvRecharge | undefined {
    return (
      this.currentTvRecharge(profile) ??
      this.scheduledTvRecharge(profile) ??
      this.latestExpiredTvRecharge(profile)
    );
  }

  tvProfileStatus(profile: TvProfile): string {
    if (this.currentTvRecharge(profile)) return 'Active';
    if (this.scheduledTvRecharge(profile)) return 'Scheduled';
    return this.latestExpiredTvRecharge(profile) ? 'Expired' : 'Inactive';
  }

  tvRechargePeriod(profile: TvProfile): string {
    const recharge = this.currentTvRecharge(profile);
    if (recharge) return `${calendarDaysBetween(this.today, recharge.endDate)} days remaining`;
    const scheduled = this.scheduledTvRecharge(profile);
    if (scheduled)
      return `Scheduled · starts in ${calendarDaysBetween(this.today, scheduled.startDate)} days`;
    const expired = this.latestExpiredTvRecharge(profile);
    if (!expired) return 'No current recharge';
    return `Expired ${calendarDaysBetween(expired.endDate, this.today)} days ago`;
  }

  startAddTvProfile(): void {
    this.error.set(null);
    this.editingTvProfileId.set(null);
    this.tvForm.reset({
      displayName: '',
      provider: 'SUN',
      otherProviderName: '',
      customerId: '',
      mobileNumber: '',
    });
    this.tvProfileFormOpen.set(true);
  }

  editTvProfile(profile: TvProfile): void {
    this.error.set(null);
    this.editingTvProfileId.set(profile.id);
    let mobileNumber = profile.mobileNumber ?? '';
    try {
      mobileNumber = normalizeIndianMobileNumber(mobileNumber)?.slice(4) ?? '';
    } catch {
      // Keep malformed legacy data visible for correction.
    }
    this.tvForm.reset({
      displayName: profile.displayName,
      provider: profile.provider,
      otherProviderName: profile.otherProviderName ?? '',
      customerId: profile.customerId ?? '',
      mobileNumber,
    });
    this.tvProfileFormOpen.set(true);
  }

  closeTvProfileForm(): void {
    if (this.saving()) return;
    this.tvProfileFormOpen.set(false);
    this.editingTvProfileId.set(null);
    this.error.set(null);
    this.tvForm.reset({
      displayName: '',
      provider: 'SUN',
      otherProviderName: '',
      customerId: '',
      mobileNumber: '',
    });
  }

  @loadingOperation('Saving TV profile…')
  async saveTvProfile(event: Event): Promise<void> {
    event.preventDefault();
    this.tvForm.markAllAsTouched();
    if (this.tvForm.invalid || this.saving()) return;
    const value = this.tvForm.getRawValue();
    if (value.provider === 'OTHER' && !value.otherProviderName.trim()) {
      this.tvForm.controls.otherProviderName.setErrors({ required: true });
      this.error.set('Enter the TV provider name.');
      return;
    }
    this.saving.set(true);
    this.error.set(null);
    try {
      await this.utilities.saveTvProfile({
        id: this.editingTvProfileId() ?? undefined,
        displayName: value.displayName,
        provider: value.provider,
        otherProviderName: value.otherProviderName,
        customerId: value.customerId,
        mobileNumber: value.mobileNumber,
      });
      this.resetTvProfileFormState();
      this.snackbar.show('TV profile saved.');
    } catch (error: unknown) {
      this.error.set(error instanceof Error ? error.message : 'TV profile could not be saved.');
    } finally {
      this.saving.set(false);
    }
  }

  private resetTvProfileFormState(): void {
    this.tvProfileFormOpen.set(false);
    this.editingTvProfileId.set(null);
    this.error.set(null);
    this.tvForm.reset({
      displayName: '',
      provider: 'SUN',
      otherProviderName: '',
      customerId: '',
      mobileNumber: '',
    });
  }

  @loadingOperation('Archiving TV profile…')
  async archiveTvProfile(profile: TvProfile): Promise<void> {
    try {
      await this.utilities.setTvArchived(profile.id, true);
      this.snackbar.show('TV profile archived. Recharge history is kept.');
    } catch (error: unknown) {
      this.snackbar.show(
        error instanceof Error ? error.message : 'TV profile could not be archived.',
        'WARNING',
      );
    }
  }

  @loadingOperation('Restoring TV profile…')
  async restoreTvProfile(profile: TvProfile): Promise<void> {
    try {
      await this.utilities.setTvArchived(profile.id, false);
      this.snackbar.show('TV profile restored.');
    } catch (error: unknown) {
      this.snackbar.show(
        error instanceof Error ? error.message : 'TV profile could not be restored.',
        'WARNING',
      );
    }
  }

  startTvRecharge(profile: TvProfile, recharge?: TvRecharge): void {
    if (this.saving() || profile.archived) return;
    if (recharge && recharge.endDate < this.today) {
      this.error.set('Expired TV recharge history is read-only. Add a new recharge instead.');
      return;
    }
    if (!recharge && !this.canAddTvRecharge(profile)) {
      this.error.set('Edit the active or scheduled recharge before creating another one.');
      return;
    }
    this.error.set(null);
    this.tvRechargeProfileId.set(profile.id);
    this.editingTvRechargeId.set(recharge?.id ?? null);
    this.tvValidityMode.set(recharge ? 'END_DATE' : 'DAYS');
    this.tvRechargeForm.reset({
      amount: recharge?.amountMinor === undefined ? '' : String(recharge.amountMinor / 100),
      startDate: recharge?.startDate ?? this.today,
      validityDays: String(recharge?.durationDays ?? 30),
      endDate: recharge?.endDate ?? '',
      notes: recharge?.notes ?? '',
    });
  }

  requestTvProfileAction(profile: TvProfile, action: 'ARCHIVE' | 'RESTORE' | 'DELETE'): void {
    if (this.saving()) return;
    this.error.set(null);
    this.deletion.set({
      id: profile.id,
      kind: action === 'DELETE' ? 'TV_PROFILE' : action === 'ARCHIVE' ? 'TV_ARCHIVE' : 'TV_RESTORE',
      title:
        action === 'DELETE'
          ? 'Delete TV profile and recharge history?'
          : action === 'ARCHIVE'
            ? 'Archive TV profile?'
            : 'Restore TV profile?',
      message:
        action === 'DELETE'
          ? `Permanently delete ${profile.displayName} and its TV recharge tracker history? Financial transactions and wallet records are not affected.`
          : action === 'ARCHIVE'
            ? `Archive ${profile.displayName}? The profile becomes inactive; its recharge history is preserved.`
            : `Restore ${profile.displayName}? The profile and saved recharge history will become active again.`,
      confirmLabel:
        action === 'DELETE' ? 'Delete TV profile' : action === 'ARCHIVE' ? 'Archive' : 'Restore',
    });
  }

  requestTvRechargeDeletion(profile: TvProfile, recharge: TvRecharge): void {
    if (this.saving() || recharge.endDate < this.today) return;
    this.error.set(null);
    this.deletion.set({
      id: recharge.id,
      kind: 'TV_RECHARGE',
      title: 'Delete TV recharge?',
      message: `Delete the ${this.dates.format(recharge.startDate)} to ${recharge.endDate} recharge from ${profile.displayName}? Only the informational TV tracker record is deleted; no financial transaction is changed.`,
      confirmLabel: 'Delete recharge',
    });
  }

  closeTvRecharge(): void {
    if (this.saving()) return;
    this.tvRechargeProfileId.set(null);
    this.editingTvRechargeId.set(null);
    this.error.set(null);
    this.tvRechargeForm.reset({
      amount: '',
      startDate: this.today,
      validityDays: '30',
      endDate: '',
      notes: '',
    });
    this.tvValidityMode.set('DAYS');
  }

  @loadingOperation('Saving TV recharge…')
  async saveTvRecharge(event: Event): Promise<void> {
    event.preventDefault();
    this.tvRechargeForm.markAllAsTouched();
    if (this.tvRechargeForm.invalid || this.saving()) return;
    const value = this.tvRechargeForm.getRawValue();
    const amountMinor = value.amount.trim() ? parseMoneyToMinor(value.amount) : undefined;
    if (
      value.amount.trim() &&
      (amountMinor === null || amountMinor === undefined || amountMinor <= 0)
    ) {
      this.error.set('Enter a positive recharge amount or leave it empty.');
      return;
    }
    const durationDays = this.tvValidityMode() === 'DAYS' ? Number(value.validityDays) : undefined;
    if (durationDays !== undefined && (!Number.isSafeInteger(durationDays) || durationDays <= 0)) {
      this.error.set('Enter a positive duration in days.');
      return;
    }
    this.saving.set(true);
    this.error.set(null);
    try {
      await this.utilities.saveTvRecharge({
        id: this.editingTvRechargeId() ?? undefined,
        profileId: this.tvRechargeProfileId()!,
        amountMinor: amountMinor ?? undefined,
        startDate: value.startDate,
        endDate: this.tvValidityMode() === 'END_DATE' ? value.endDate : undefined,
        durationDays,
        notes: value.notes,
      });
      this.resetTvRechargeFormState();
      this.snackbar.show('TV recharge record saved.');
    } catch (error: unknown) {
      this.error.set(error instanceof Error ? error.message : 'TV recharge could not be saved.');
    } finally {
      this.saving.set(false);
    }
  }

  private resetTvRechargeFormState(): void {
    this.tvRechargeProfileId.set(null);
    this.editingTvRechargeId.set(null);
    this.error.set(null);
    this.tvRechargeForm.reset({
      amount: '',
      startDate: this.today,
      validityDays: '30',
      endDate: '',
      notes: '',
    });
  }

  setSection(section: UtilitySection): void {
    this.section.set(section);
    if (section === 'GAS') this.gasType.set('LPG');
  }

  setGasType(value: string): void {
    if (value === 'LPG' || value === 'PNG') this.gasType.set(value);
  }

  closeWhatsAppChooser(): void {
    this.whatsappPackages.set([]);
  }
  openWhatsAppFallback(): void {
    if (!this.whatsApp.openFallback(this.whatsappFallbackNumber(), this.whatsappMessage()))
      this.snackbar.show('The browser link could not be opened.', 'WARNING');
    this.whatsappFallbackNumber.set('');
  }
}
