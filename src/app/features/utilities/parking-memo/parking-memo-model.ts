export type ParkingVehicleType = 'TWO_WHEELER' | 'FOUR_WHEELER' | 'BUS' | 'TRUCK' | 'CYCLE';
export type ParkingOwnership = 'SELF' | 'RELATIVE' | 'RENTED';
export type ParkingArchiveDuration =
  '1_DAY' | '3_DAYS' | '1_WEEK' | '2_WEEKS' | '30_DAYS' | 'KEEP_ACTIVE';
export type ParkingChargeStatus = 'UNASSIGNED' | 'ASSIGNED' | 'FREE' | 'UNAVAILABLE';

export interface ParkingVehicle {
  readonly id: string;
  readonly fastagSourceId?: string;
  readonly ownerName: string;
  readonly vehicleType: ParkingVehicleType | '';
  readonly registrationNumber?: string;
  readonly normalizedRegistration?: string;
  readonly displayName?: string;
  readonly make?: string;
  readonly model?: string;
  readonly colour?: string;
  readonly ownership: ParkingOwnership;
  readonly archiveDuration: ParkingArchiveDuration;
  readonly archiveDeadline?: string;
  readonly archived: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ParkingSessionSnapshot {
  readonly vehicleId?: string;
  readonly ownerName: string;
  readonly vehicleType: ParkingVehicleType | '';
  readonly registrationNumber?: string;
  readonly displayName?: string;
  readonly make?: string;
  readonly model?: string;
  readonly colour?: string;
  readonly fastagSourceId?: string;
}

export interface ParkingSession {
  readonly id: string;
  readonly vehicleId?: string;
  readonly active: boolean;
  readonly snapshot: ParkingSessionSnapshot;
  readonly placeName: string;
  readonly parkingLocation?: string;
  readonly note?: string;
  readonly startTimestamp: string;
  readonly closingTimestamp?: string;
  readonly chargeStatus: ParkingChargeStatus;
  readonly chargeSourceType?: 'CARD_TRANSACTION' | 'CONSUMER_WALLET_EVENT';
  readonly chargeSourceId?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ParkingVehicleInput {
  ownerName: string;
  vehicleType: ParkingVehicleType | '';
  registrationNumber?: string;
  displayName?: string;
  make?: string;
  model?: string;
  colour?: string;
  ownership: ParkingOwnership;
  archiveDuration: ParkingArchiveDuration;
}

export interface ParkingSessionInput {
  vehicleId: string;
  placeName: string;
  parkingLocation?: string;
  note?: string;
  startTimestamp: string;
}
